// Notas do servidor como arquivos .md de verdade: /data/notes/<id do servidor>/...
// A hierarquia das notas é a das pastas: a nota "a/b.md" é filha da nota "a" (a.md) quando existe a.md ao lado da pasta "a/".
// Pasta sem .md irmão aparece como pasta (nó virtual). id de nota/pasta = caminho relativo sem ".md" (ex.: "conceitos/ideia").
// Anexos (imagens, vídeos, arquivos) ficam em <servidor>/assets/ e são citados no markdown.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { unzipSync, zipSync } from 'fflate';

const MAX_DEPTH = 8, MAX_DOCS = 3000, MAX_DOC_BYTES = 4 * 1024 * 1024, MAX_ASSET_BYTES = 200 * 1024 * 1024, MAX_NAME = 100;
const ASSETS = 'assets';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INLINE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'mp4', 'webm', 'mov', 'm4v', 'ogv']);

// nome de uma nota/pasta: sem barras, sem caracteres de controle, sem ponto no começo, sem espaços nas pontas
// nome já existente (arquivo/pasta) aceito como está: sem barras nem caracteres de controle, sem espaço nas pontas, sem ponto no começo
export function validName(x) {
  return typeof x === 'string' && x.length > 0 && x.length <= 150 && x === x.trim() && !/[\\/\u0000-\u001f\u007f]/.test(x) && !x.startsWith('.');
}
export function cleanName(v) {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/\.md$/i, '').trim().slice(0, MAX_NAME).trim();
  return s && s !== '.' && s !== '..' ? s : null;
}

export function registerDocs({ app, auth, serverCtx, rateLimit, MIN, express, dataDir, db, UUIDOK = UUID_RE }) {
  const ROOT = path.join(dataDir, 'notes');
  fs.mkdirSync(ROOT, { recursive: true });
  db.exec('CREATE TABLE IF NOT EXISTS doc_locks (server_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (server_id, id))');
  const lockedQ = db.prepare('SELECT 1 FROM doc_locks WHERE server_id = ? AND id = ?');
  const lockedUnder = db.prepare("SELECT id FROM doc_locks WHERE server_id = ? AND (id = ? OR id LIKE ? ESCAPE '\\')");
  const lockQ = db.prepare('INSERT OR IGNORE INTO doc_locks (server_id, id) VALUES (?, ?)');
  const unlockQ = db.prepare('DELETE FROM doc_locks WHERE server_id = ? AND id = ?');
  const likeEsc = (s) => s.replace(/[\\%_]/g, '\\$&');
  const dropLocksUnder = db.prepare("DELETE FROM doc_locks WHERE server_id = ? AND (id = ? OR id LIKE ? ESCAPE '\\')");
  const allLocks = db.prepare('SELECT id FROM doc_locks WHERE server_id = ?');
  const renameLocks = (sid, from, to) => {
    for (const { id } of lockedUnder.all(sid, from, `${likeEsc(from)}/%`)) {
      unlockQ.run(sid, id);
      lockQ.run(sid, to + id.slice(from.length));
    }
  };

  const limit = rateLimit({ windowMs: MIN, max: 400, key: (req) => req.user.id });
  const limitUp = rateLimit({ windowMs: MIN, max: 60, key: (req) => req.user.id });

  const serverDir = (sid) => path.join(ROOT, sid);
  // id (caminho relativo sem .md) -> partes válidas ou null
  function parts(id) {
    if (typeof id !== 'string' || !id || id.length > 900) return null;
    const ps = id.split('/');
    if (ps.length > MAX_DEPTH || ps.some((p) => !validName(p))) return null;
    if (ps[0].toLowerCase() === ASSETS) return null;
    return ps;
  }
  const fileOf = (sid, ps) => path.join(serverDir(sid), ...ps.slice(0, -1), `${ps.at(-1)}.md`);
  const dirOf = (sid, ps) => path.join(serverDir(sid), ...ps);
  const inside = (sid, p) => { const r = path.relative(serverDir(sid), p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
  // sem links simbólicos no caminho (o diretório do servidor só tem o que o backend cria)
  const plain = (p) => { try { return !fs.lstatSync(p).isSymbolicLink(); } catch { return true; } };

  // ---------- árvore ----------
  function walk(sid) {
    const base = serverDir(sid), out = [];
    const rec = (dir, rel, depth, parentId) => {
      if (depth > MAX_DEPTH || out.length > MAX_DOCS) return;
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      const files = new Map(), dirs = new Map();
      for (const e of ents) {
        if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
        if (e.isFile() && e.name.toLowerCase().endsWith('.md')) files.set(e.name.slice(0, -3), e);
        else if (e.isDirectory() && !(depth === 0 && e.name.toLowerCase() === ASSETS)) dirs.set(e.name, e);
      }
      for (const name of [...new Set([...files.keys(), ...dirs.keys()])].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' }))) {
        if (!validName(name)) continue;
        const id = rel ? `${rel}/${name}` : name;
        if (files.has(name)) {
          let st; try { st = fs.statSync(path.join(dir, `${name}.md`)); } catch { continue; }
          out.push({ id, title: name, parent: parentId, folder: false, ts: Math.round(st.mtimeMs) });
        } else out.push({ id, title: name, parent: parentId, folder: true, ts: 0 });
        if (dirs.has(name)) rec(path.join(dir, name), id, depth + 1, id);
      }
    };
    rec(base, '', 0, null);
    return out;
  }

  const emitDocs = (req, extra = {}) => req.ctx.emit({ type: 'docs', from: req.user.login, ...extra });
  const noDoc = (res) => res.status(404).json({ error: 'Nota não encontrada' });
  const readOnly = (res) => res.status(423).json({ error: 'Nota travada (só leitura)' });
  const isLocked = (sid, id) => !!lockedQ.get(sid, id);
  const anyLockedUnder = (sid, id) => lockedUnder.all(sid, id, `${likeEsc(id)}/%`).length > 0;

  app.get('/api/servers/:sid/docs', auth, serverCtx, (req, res) => {
    const sid = req.ctx.server.id;
    const locks = new Set(allLocks.all(sid).map((r) => r.id));
    res.json(walk(sid).map((n) => ({ ...n, locked: locks.has(n.id) })));
  });

  app.get('/api/servers/:sid/docs/file', auth, serverCtx, (req, res) => {
    const sid = req.ctx.server.id, ps = parts(req.query.id);
    if (!ps) return noDoc(res);
    const f = fileOf(sid, ps);
    if (!inside(sid, f) || !plain(f)) return noDoc(res);
    try {
      const st = fs.statSync(f);
      if (!st.isFile()) return noDoc(res);
      res.json({ id: req.query.id, title: ps.at(-1), md: fs.readFileSync(f, 'utf8'), ts: Math.round(st.mtimeMs), locked: isLocked(sid, req.query.id) });
    } catch { noDoc(res); }
  });

  // cria (no pai: null = raiz; senão o id de uma nota ou pasta). Devolve o id final (acrescenta " 2", " 3"... se o nome já existe)
  app.post('/api/servers/:sid/docs', auth, serverCtx, limit, (req, res) => {
    const sid = req.ctx.server.id, parent = req.body?.parent ?? null;
    const pps = parent === null ? [] : parts(parent);
    const base = cleanName(req.body?.title) || 'Sem título';
    if (!pps || (parent !== null && pps.length >= MAX_DEPTH)) return res.status(400).json({ error: 'Pasta inválida' });
    if (pps.length === 0 && base.toLowerCase() === ASSETS) return res.status(400).json({ error: 'Esse nome é reservado' });
    if (walk(sid).length >= MAX_DOCS) return res.status(400).json({ error: `Limite de ${MAX_DOCS} notas por servidor` });
    const dir = dirOf(sid, pps);
    if (!inside(sid, dir) && pps.length) return res.status(400).json({ error: 'Pasta inválida' });
    let name = base;
    for (let n = 2; fs.existsSync(path.join(dir, `${name}.md`)) || fs.existsSync(path.join(dir, name)); n++) name = `${base} ${n}`.slice(0, MAX_NAME + 6);
    const md = typeof req.body?.md === 'string' ? req.body.md.slice(0, MAX_DOC_BYTES) : '';
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${name}.md`), md, { flag: 'wx' });
    } catch { return res.status(500).json({ error: 'Não foi possível criar a nota' }); }
    const id = [...pps, name].join('/');
    emitDocs(req, { id });
    res.json({ id, title: name });
  });

  app.put('/api/servers/:sid/docs/file', auth, serverCtx, limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.body?.id, ps = parts(id), md = req.body?.md;
    if (!ps || typeof md !== 'string' || Buffer.byteLength(md) > MAX_DOC_BYTES) return res.status(400).json({ error: 'Nota inválida (ou grande demais)' });
    const f = fileOf(sid, ps);
    if (!inside(sid, f) || !plain(f) || !fs.existsSync(f)) return noDoc(res);
    if (isLocked(sid, id)) return readOnly(res);
    try {
      const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, md); fs.renameSync(tmp, f); // grava inteiro ou nada
    } catch { return res.status(500).json({ error: 'Não foi possível salvar' }); }
    const ts = Date.now();
    emitDocs(req, { id });
    res.json({ ts });
  });

  // renomear e/ou mover: { id, title?, parent? (null = raiz) }. A pasta irmã (os filhos) vai junto.
  app.patch('/api/servers/:sid/docs', auth, serverCtx, limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.body?.id, ps = parts(id);
    if (!ps) return noDoc(res);
    const newParent = req.body?.parent === undefined ? ps.slice(0, -1) : req.body.parent === null ? [] : parts(req.body.parent);
    const title = req.body?.title === undefined ? ps.at(-1) : cleanName(req.body.title);
    if (!newParent || !title || newParent.length >= MAX_DEPTH) return res.status(400).json({ error: 'Nome ou destino inválido' });
    const to = [...newParent, title], toId = to.join('/');
    if (toId === id) return res.json({ id });
    if (toId.startsWith(`${id}/`)) return res.status(400).json({ error: 'Não dá para colocar uma nota dentro dela mesma' });
    if (to.length === 1 && title.toLowerCase() === ASSETS) return res.status(400).json({ error: 'Esse nome é reservado' });
    const srcF = fileOf(sid, ps), srcD = dirOf(sid, ps), dstF = fileOf(sid, to), dstD = dirOf(sid, to);
    const hasF = fs.existsSync(srcF), hasD = fs.existsSync(srcD);
    if ((!hasF && !hasD) || !plain(srcF) || !plain(srcD)) return noDoc(res);
    if (isLocked(sid, id) || anyLockedUnder(sid, id)) return readOnly(res);
    // a nota vai com a pasta dos filhos (se tiver); o destino não pode ter nada com esse nome
    if ((hasF && fs.existsSync(dstF)) || (hasD && fs.existsSync(dstD))) return res.status(409).json({ error: 'Já existe uma nota com esse nome' });
    try {
      fs.mkdirSync(path.dirname(dstF), { recursive: true });
      let moved = false;
      if (hasF) { fs.renameSync(srcF, dstF); moved = true; }
      if (hasD) {
        try { fs.renameSync(srcD, dstD); } catch (err) { if (moved) fs.renameSync(dstF, srcF); throw err; }
      }
    } catch { return res.status(500).json({ error: 'Não foi possível mover' }); }
    renameLocks(sid, id, toId);
    // limpa pastas vazias que ficaram para trás
    for (let p = path.dirname(srcF); inside(sid, p); p = path.dirname(p)) { try { fs.rmdirSync(p); } catch { break; } }
    emitDocs(req, { id: toId, from_id: id });
    res.json({ id: toId });
  });

  app.delete('/api/servers/:sid/docs', auth, serverCtx, limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.query.id, ps = parts(id);
    if (!ps) return noDoc(res);
    const f = fileOf(sid, ps), d = dirOf(sid, ps);
    if (!fs.existsSync(f) && !fs.existsSync(d)) return noDoc(res);
    if (!plain(f) || !plain(d)) return noDoc(res);
    if (isLocked(sid, id) || anyLockedUnder(sid, id)) return res.status(423).json({ error: 'Esta nota (ou uma dentro dela) está travada; destrave antes de apagar' });
    try {
      fs.rmSync(f, { force: true });
      fs.rmSync(d, { recursive: true, force: true });
      for (let p = path.dirname(f); inside(sid, p); p = path.dirname(p)) { try { fs.rmdirSync(p); } catch { break; } }
    } catch { return res.status(500).json({ error: 'Não foi possível apagar' }); }
    dropLocksUnder.run(sid, id, `${likeEsc(id)}/%`);
    emitDocs(req, { id, deleted: true });
    res.json({});
  });

  app.post('/api/servers/:sid/docs/lock', auth, serverCtx, limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.body?.id, ps = parts(id);
    if (!ps || !fs.existsSync(fileOf(sid, ps))) return noDoc(res);
    const locked = !!req.body?.locked;
    if (locked) lockQ.run(sid, id); else unlockQ.run(sid, id);
    emitDocs(req, { id });
    res.json({ locked });
  });

  // ---------- anexos ----------
  const FILE_RE = /^[^/\\\u0000-\u001f.][^/\\\u0000-\u001f]{0,150}$/;
  const assetDir = (sid) => path.join(serverDir(sid), ASSETS);
  const safeFile = (v) => (typeof v === 'string' && /^[0-9a-f]{12}-[^/\\\u0000-\u001f]{1,120}$/.test(v) ? v : null);

  app.post('/api/servers/:sid/docs/asset', auth, serverCtx, limitUp, (req, res) => {
    const sid = req.ctx.server.id, id = req.query.id, ps = parts(id);
    if (!ps || !fs.existsSync(fileOf(sid, ps))) return noDoc(res);
    if (isLocked(sid, id)) return readOnly(res);
    const len = Number(req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0 || len > MAX_ASSET_BYTES) return res.status(413).json({ error: `Arquivo grande demais (máx. ${MAX_ASSET_BYTES / 1024 / 1024} MB)` });
    // o anexo fica na pasta que tem o mesmo nome da nota (ela vira a pasta dos filhos também)
    const dir = dirOf(sid, ps), orig = String(req.query.name ?? '');
    const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(orig)?.[1] ?? '').toLowerCase();
    const stem = (cleanName(orig.replace(/\.[^.]*$/, '')) || 'arquivo').replace(/[^\p{L}\p{N}_ -]+/gu, '-').replace(/^[-\s]+|[-\s]+$/g, '').slice(0, 80) || 'arquivo';
    let file = `${stem}${ext ? `.${ext}` : ''}`;
    if (ext === 'md') file = `${stem}.txt`; // .md é nota
    for (let n = 2; fs.existsSync(path.join(dir, file)); n++) file = `${stem} (${n})${ext ? `.${ext}` : ''}`;
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, file), ws = fs.createWriteStream(out, { flags: 'wx' });
    let size = 0, failed = false;
    const fail = (code, msg) => { if (failed) return; failed = true; ws.destroy(); fs.rm(out, { force: true }, () => {}); if (!res.headersSent) res.status(code).json({ error: msg }); };
    req.on('data', (c) => { size += c.length; if (size > MAX_ASSET_BYTES) { req.unpipe(ws); fail(413, 'Arquivo grande demais'); } });
    req.on('aborted', () => fail(400, 'Envio interrompido'));
    req.on('error', () => fail(400, 'Envio interrompido'));
    ws.on('error', () => fail(500, 'Não foi possível salvar o arquivo'));
    ws.on('finish', () => { if (!failed) { emitDocs(req, { id }); res.json({ file, url: `${ps.at(-1)}/${file}`, size }); } });
    req.pipe(ws);
  });

  app.get('/api/servers/:sid/docs/asset/:file', auth, serverCtx, (req, res) => {
    const sid = req.ctx.server.id, file = safeFile(req.params.file);
    if (!file) return res.status(404).end();
    const p = path.join(assetDir(sid), file);
    if (!plain(p) || !fs.existsSync(p)) return res.status(404).end();
    const ext = (/\.([A-Za-z0-9]+)$/.exec(file)?.[1] ?? '').toLowerCase();
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "sandbox; default-src 'none'; media-src 'self'; img-src 'self'");
    res.set('Cache-Control', 'private, max-age=3600');
    if (!INLINE_EXT.has(ext)) res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.slice(13))}`);
    res.sendFile(p, { dotfiles: 'deny' });
  });



  // arquivo solto dentro das pastas das notas (?path=pasta/nota/arquivo.png)
  app.get('/api/servers/:sid/docs/media', auth, serverCtx, (req, res) => {
    const sid = req.ctx.server.id, segs = typeof req.query.path === 'string' ? req.query.path.split('/') : [];
    const file = segs.at(-1) ?? '';
    if (segs.length < 2 || segs.length > MAX_DEPTH + 1 || segs[0].toLowerCase() === ASSETS || segs.slice(0, -1).some((x) => !validName(x)) || !FILE_RE.test(file) || /\.md$/i.test(file)) return res.status(404).end();
    const p = path.join(serverDir(sid), ...segs);
    if (!inside(sid, p) || !plain(p) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.status(404).end();
    const ext = (/\.([A-Za-z0-9]+)$/.exec(file)?.[1] ?? '').toLowerCase();
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "sandbox; default-src 'none'; media-src 'self'; img-src 'self'");
    res.set('Cache-Control', 'private, no-cache');
    if (!INLINE_EXT.has(ext)) res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file)}`);
    res.sendFile(p, { dotfiles: 'deny' });
  });

  // ---------- pesquisa no conteúdo e nos títulos (sem acento, sem diferenciar maiúsculas) ----------
  const fold = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  app.get('/api/servers/:sid/docs/search', auth, serverCtx, limit, (req, res) => {
    const sid = req.ctx.server.id, raw = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (raw.length < 2) return res.json([]);
    const terms = fold(raw).split(/\s+/).filter(Boolean), out = [];
    for (const n of walk(sid)) {
      if (n.folder) continue;
      let md = '';
      try { md = fs.readFileSync(fileOf(sid, n.id.split('/')), 'utf8'); } catch { continue; }
      const title = fold(n.title), body = fold(md);
      if (!terms.every((t) => title.includes(t) || body.includes(t))) continue; // todas as palavras, em qualquer lugar da nota
      const snippets = [];
      const lines = md.split('\n'), flines = body.split('\n');
      for (let i = 0; i < lines.length && snippets.length < 3; i++) {
        const at = terms.map((t) => flines[i].indexOf(t)).filter((x) => x >= 0);
        if (!at.length) continue;
        const a = Math.max(0, Math.min(...at) - 40), line = lines[i].replace(/\s+/g, ' ');
        snippets.push((a > 0 ? '…' : '') + line.slice(a, a + 140).trim() + (line.length > a + 140 ? '…' : ''));
      }
      out.push({ id: n.id, title: n.title, parent: n.parent, inTitle: terms.some((t) => title.includes(t)), snippets });
    }
    out.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
    res.json(out.slice(0, 60));
  });

  // ---------- zip: baixar tudo / subir (substitui tudo) ----------
  const MAX_ZIP_BYTES = 300 * 1024 * 1024;
  app.get('/api/servers/:sid/docs/zip', auth, serverCtx, limitUp, (req, res) => {
    const sid = req.ctx.server.id, base = serverDir(sid), files = {};
    let total = 0, count = 0;
    const rec = (dir, rel, depth) => {
      if (depth > MAX_DEPTH + 1) return;
      let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.isSymbolicLink() || e.name.startsWith('.') || e.name.endsWith('.tmp')) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) rec(path.join(dir, e.name), r, depth + 1);
        else if (e.isFile() && (depth > 0 || e.name.toLowerCase().endsWith('.md'))) {
          const st = fs.statSync(path.join(dir, e.name));
          total += st.size; count++;
          if (total > MAX_ZIP_BYTES || count > MAX_DOCS * 4) throw new Error('grande demais');
          files[r] = [fs.readFileSync(path.join(dir, e.name)), { level: /\.(md|txt|svg|json|csv)$/i.test(e.name) ? 6 : 0 }];
        }
      }
    };
    try { rec(base, '', 0); } catch { return res.status(413).json({ error: 'Notas grandes demais para um zip' }); }
    let zip;
    try { zip = Buffer.from(zipSync(files)); } catch { return res.status(500).json({ error: 'Não foi possível montar o zip' }); }
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="notas-${new Date().toISOString().slice(0, 10)}.zip"`, 'Content-Length': zip.length, 'X-Content-Type-Options': 'nosniff' });
    res.end(zip);
  });

  // sobe um zip: apaga TODAS as notas do servidor e recria com a mesma estrutura de pastas (só dono/admins)
  app.post('/api/servers/:sid/docs/zip', auth, serverCtx, (req, res, next) => (req.ctx.canManage ? next() : res.status(403).json({ error: 'Só o dono ou admins podem substituir as notas' })), limitUp, express.raw({ type: () => true, limit: MAX_ZIP_BYTES }), (req, res) => {
    const sid = req.ctx.server.id;
    if (!Buffer.isBuffer(req.body) || req.body.length < 22) return res.status(400).json({ error: 'Zip inválido' });
    let entries;
    try {
      let total = 0;
      entries = unzipSync(new Uint8Array(req.body), {
        filter: (f) => {
          if (f.name.endsWith('/')) return false;
          total += f.originalSize;
          if (total > MAX_ZIP_BYTES * 2 || f.originalSize > MAX_ASSET_BYTES) throw new Error('grande demais');
          return true;
        },
      });
    } catch { return res.status(400).json({ error: 'Zip inválido ou grande demais' }); }
    const plan = [];
    for (const [name, data] of Object.entries(entries)) {
      const segs = name.split('/');
      if (name.includes('\\') || name.startsWith('/') || segs.some((x) => x === '..' || x === '.' || x === '')) return res.status(400).json({ error: `Caminho inválido no zip: ${name.slice(0, 80)}` });
      if (segs.some((x) => x.startsWith('.') || x === '__MACOSX')) continue; // lixo do macOS etc.
      if (segs.length === 2 && segs[0].toLowerCase() === ASSETS) { // anexo
        if (!safeFile(segs[1])) return res.status(400).json({ error: `Anexo com nome inválido: ${name.slice(0, 80)}` });
        plan.push([[ASSETS, segs[1]], data]);
        continue;
      }
      if (!/\.md$/i.test(name)) { // arquivo solto: só dentro de pasta (a pasta de uma nota), com nome seguro
        for (let k = 0; k < segs.length - 1; k++) segs[k] = segs[k].trim(); // mesmas pastas que as notas (sem espaço sobrando)
        if (segs.length < 2 || segs.length > MAX_DEPTH + 1 || segs.slice(0, -1).some((x) => !validName(x)) || !FILE_RE.test(segs.at(-1))) continue;
        if (data.length > MAX_ASSET_BYTES) return res.status(400).json({ error: `Arquivo grande demais: ${name.slice(0, 80)}` });
        plan.push([segs, data, true]);
        continue;
      }
      const ps = [...segs.slice(0, -1), segs.at(-1).replace(/\.md$/i, '')].map((x) => x.trim()); // "nome .md" vira "nome" (sem espaço sobrando)
      if (ps.length > MAX_DEPTH || ps.some((x) => !validName(x)) || ps[0].toLowerCase() === ASSETS) return res.status(400).json({ error: `Nome ou pasta inválida no zip: ${name.slice(0, 80)}` });
      if (data.length > MAX_DOC_BYTES) return res.status(400).json({ error: `Nota grande demais: ${name.slice(0, 80)}` });
      plan.push([ps, data]);
    }
    if (!plan.some(([ps, , raw]) => !raw && ps[0] !== ASSETS)) return res.status(400).json({ error: 'O zip não tem nenhum arquivo .md' });
    if (plan.length > MAX_DOCS * 4) return res.status(400).json({ error: 'Arquivos demais no zip' });
    const base = serverDir(sid), fresh = `${base}.new-${crypto.randomBytes(3).toString('hex')}`, old = `${base}.old-${crypto.randomBytes(3).toString('hex')}`;
    const seen = new Set();
    try {
      for (const [ps, data, raw] of plan) {
        const fixed = raw || ps[0] === ASSETS, rel = fixed ? ps.join('/') : `${ps.join('/')}.md`;
        if (seen.has(rel.toLowerCase())) continue;
        seen.add(rel.toLowerCase());
        const f = path.join(fresh, ...(fixed ? ps : [...ps.slice(0, -1), `${ps.at(-1)}.md`]));
        if (path.relative(fresh, f).startsWith('..')) throw new Error('caminho');
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, data);
      }
      fs.mkdirSync(ROOT, { recursive: true });
      const had = fs.existsSync(base);
      if (had) fs.renameSync(base, old);
      try { fs.renameSync(fresh, base); } catch (err) { if (had) fs.renameSync(old, base); throw err; }
      fs.rmSync(old, { recursive: true, force: true });
    } catch {
      fs.rmSync(fresh, { recursive: true, force: true });
      return res.status(500).json({ error: 'Não foi possível importar o zip (nada foi apagado)' });
    }
    db.prepare('DELETE FROM doc_locks WHERE server_id = ?').run(sid);
    emitDocs(req, { reset: true });
    res.json({ notes: walk(sid).filter((n) => !n.folder).length });
  });

  // apaga os arquivos de um servidor que foi apagado
  return {
    wipe(sid) {
      if (typeof sid !== 'string' || !UUIDOK.test(sid)) return;
      try { fs.rmSync(serverDir(sid), { recursive: true, force: true }); } catch {}
      try { db.prepare('DELETE FROM doc_locks WHERE server_id = ?').run(sid); } catch {}
    },
  };
}
