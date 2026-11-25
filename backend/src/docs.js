// Notas do servidor como arquivos .md de verdade: /data/notes/<id do servidor>/...
// A hierarquia das notas é a das pastas: a nota "a/b.md" é filha da nota "a" (a.md) quando existe a.md ao lado da pasta "a/".
// Pasta sem .md irmão aparece como pasta (nó virtual). id de nota/pasta = caminho relativo sem ".md" (ex.: "conceitos/ideia").
// Anexos (imagens, vídeos, arquivos) ficam em <servidor>/assets/ e são citados no markdown.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { unzipSync, zipSync } from 'fflate';

const MAX_DEPTH = 8, MAX_DOCS = 3000, MAX_DOC_BYTES = 4 * 1024 * 1024, MAX_IMPORT_MD = 64 * 1024 * 1024, MAX_OPEN_BYTES = 8 * 1024 * 1024, MAX_ASSET_BYTES = 200 * 1024 * 1024, MAX_NAME = 100;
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

export function registerDocs({ app, auth, tarsAuth, serverCtx, rateLimit, MIN, express, dataDir, db, isTemp = () => false, UUIDOK = UUID_RE }) {
  // NOTES_DIR (volume próprio, que o container de pesquisa monta só para leitura); sem ele, fica dentro do volume de dados
  const ROOT = process.env.NOTES_DIR || path.join(dataDir, 'notes');
  fs.mkdirSync(ROOT, { recursive: true });
  // migração única: notas que estavam em <dados>/notes passam para a pasta nova (a antiga fica como notes.migrated)
  const OLD = path.join(dataDir, 'notes');
  if (path.resolve(OLD) !== path.resolve(ROOT) && fs.existsSync(OLD) && fs.readdirSync(OLD).length && !fs.readdirSync(ROOT).length) {
    try { fs.cpSync(OLD, ROOT, { recursive: true }); fs.renameSync(OLD, `${OLD}.migrated`); console.log(`notes: migrated from ${OLD} to ${ROOT}`); } catch (err) { console.error('notes: migration failed', err.message); }
  }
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

  // as rotas de notas (texto) valem também em /api/tars/servers/... com o JWT do Tars (que vale para UM servidor) no lugar do cookie
  const both = (method, suffix, ...handlers) => {
    app[method](`/api/servers/:sid/docs${suffix}`, auth, serverCtx, ...handlers);
    if (tarsAuth) app[method](`/api/tars/servers/:sid/docs${suffix}`, tarsAuth, serverCtx, ...handlers);
  };
  // notas temporárias: ficam dentro do sistema de arquivos do container do backend (somem se ele for recriado), em vez do volume
  const TEMP_ROOT = process.env.NOTES_TEMP_DIR || '/tmp/anon-temp-notes';
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  try { spawn('rg', ['--version']).stdout.once('data', (d) => console.log(`notes: ${String(d).split('\n')[0]}; temp folder ${TEMP_ROOT}`)); } catch (e) { console.error('notes: ripgrep not available', e.message); }
  const serverDir = (sid) => path.join(isTemp(sid) ? TEMP_ROOT : ROOT, sid);
  // exportações do Notion: "Nome <32 hex>.md" e pasta "Nome <32 hex>". O hash fica no arquivo, mas não conta para o nome/hierarquia nem aparece na tela.
  const HASH_RE = / [0-9a-f]{32}$/i;
  const keyOf = (n) => n.replace(HASH_RE, '');
  const hashOf = (n) => HASH_RE.exec(n)?.[0] ?? '';
  const collator = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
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

  // nome real da pasta com os filhos de uma nota: a de mesmo nome ou, senão, uma de mesmo nome sem o hash (ou com outro hash)
  function childDirName(sid, ps) {
    const parent = dirOf(sid, ps.slice(0, -1)), name = ps.at(-1);
    try { if (fs.statSync(path.join(parent, name)).isDirectory()) return name; } catch {}
    let ents; try { ents = fs.readdirSync(parent, { withFileTypes: true }); } catch { return null; }
    const k = keyOf(name);
    return ents.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.') && keyOf(e.name) === k && !fs.existsSync(path.join(parent, `${e.name}.md`))).map((e) => e.name).sort(collator)[0] ?? null;
  }
  const childDirSegs = (sid, ps) => [...ps.slice(0, -1), childDirName(sid, ps) ?? ps.at(-1)];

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
      // nota + pasta(s) de filhos; pasta sem nota (nem com o mesmo nome sem o hash) é uma pasta virtual
      const nodes = [], firstOfKey = new Map(), used = new Set();
      for (const name of [...files.keys()].filter(validName)) { const n = { name, note: true, dirs: [] }; nodes.push(n); }
      nodes.sort((x, y) => collator(keyOf(x.name), keyOf(y.name)) || collator(x.name, y.name));
      for (const n of nodes) { const k = keyOf(n.name); if (!firstOfKey.has(k)) firstOfKey.set(k, n); if (dirs.has(n.name)) { n.dirs.push(n.name); used.add(n.name); } }
      for (const d of [...dirs.keys()].filter(validName).sort(collator)) {
        if (used.has(d)) continue;
        const first = firstOfKey.get(keyOf(d));
        if (first) first.dirs.push(d); else nodes.push({ name: d, note: false, dirs: [d] });
      }
      nodes.sort((x, y) => collator(keyOf(x.name), keyOf(y.name)) || collator(x.name, y.name));
      for (const n of nodes) {
        const id = rel ? `${rel}/${n.name}` : n.name;
        if (n.note) {
          let st; try { st = fs.statSync(path.join(dir, `${n.name}.md`)); } catch { continue; }
          out.push({ id, title: keyOf(n.name), parent: parentId, folder: false, ts: Math.round(st.mtimeMs) });
        } else out.push({ id, title: keyOf(n.name), parent: parentId, folder: true, ts: 0 });
        for (const d of n.dirs) rec(path.join(dir, d), rel ? `${rel}/${d}` : d, depth + 1, id);
      }
    };
    rec(base, '', 0, null);
    return out;
  }

  // histórico das alterações feitas pela IA (Tars): a versão anterior de uma nota (e da pasta dos filhos) fica em <servidor>/.history/
  function snapshot(sid, ps) {
    try {
      const hist = path.join(serverDir(sid), '.history'), stamp = `${Date.now()}-${ps.join('~').slice(0, 80)}`;
      fs.mkdirSync(hist, { recursive: true });
      const f = fileOf(sid, ps), d = dirOf(sid, childDirSegs(sid, ps));
      if (fs.existsSync(f)) fs.copyFileSync(f, path.join(hist, `${stamp}.md`));
      if (fs.existsSync(d) && fs.statSync(d).isDirectory()) fs.cpSync(d, path.join(hist, stamp), { recursive: true });
      const all = fs.readdirSync(hist).sort();
      for (const old of all.slice(0, Math.max(0, all.length - 300))) fs.rmSync(path.join(hist, old), { recursive: true, force: true });
    } catch {}
  }
  const emitDocs = (req, extra = {}) => req.ctx.emit({ type: 'docs', from: req.user.login, ...extra });
  const noDoc = (res) => res.status(404).json({ error: 'Note not found' });
  const readOnly = (res) => res.status(423).json({ error: 'Note locked (read-only)' });
  const isLocked = (sid, id) => !!lockedQ.get(sid, id);
  const anyLockedUnder = (sid, id) => lockedUnder.all(sid, id, `${likeEsc(id)}/%`).length > 0;

  both('get', '', (req, res) => {
    const sid = req.ctx.server.id;
    const locks = new Set(allLocks.all(sid).map((r) => r.id));
    res.json(walk(sid).map((n) => ({ ...n, locked: locks.has(n.id) })));
  });

  both('get', '/file', (req, res) => {
    const sid = req.ctx.server.id, ps = parts(req.query.id);
    if (!ps) return noDoc(res);
    const f = fileOf(sid, ps);
    if (!inside(sid, f) || !plain(f)) return noDoc(res);
    try {
      const st = fs.statSync(f);
      if (!st.isFile()) return noDoc(res);
      // notas enormes (importadas por zip) existem e podem ser pesquisadas, mas não abrem no editor
      if (st.size > MAX_OPEN_BYTES) return res.status(413).json({ error: `This note is too large to open in the editor (${(st.size / 1024 / 1024).toFixed(1)} MB). Search it with Tars or edit the .md outside the app.` });
      res.json({ id: req.query.id, title: keyOf(ps.at(-1)), md: fs.readFileSync(f, 'utf8'), ts: Math.round(st.mtimeMs), locked: isLocked(sid, req.query.id) });
    } catch { noDoc(res); }
  });

  // cria (no pai: null = raiz; senão o id de uma nota ou pasta). Devolve o id final (acrescenta " 2", " 3"... se o nome já existe)
  both('post', '', limit, (req, res) => {
    const sid = req.ctx.server.id, parent = req.body?.parent ?? null;
    const pps = parent === null ? [] : parts(parent);
    const base = cleanName(req.body?.title) || 'Untitled';
    if (!pps || (parent !== null && pps.length >= MAX_DEPTH)) return res.status(400).json({ error: 'Invalid folder' });
    if (pps.length === 0 && base.toLowerCase() === ASSETS) return res.status(400).json({ error: 'That name is reserved' });
    if (walk(sid).length >= MAX_DOCS) return res.status(400).json({ error: `Limit of ${MAX_DOCS} notes per server` });
    const pdir = parent === null ? [] : childDirSegs(sid, pps), dir = dirOf(sid, pdir);
    if (!inside(sid, dir) && pdir.length) return res.status(400).json({ error: 'Invalid folder' });
    let name = base;
    for (let n = 2; fs.existsSync(path.join(dir, `${name}.md`)) || fs.existsSync(path.join(dir, name)); n++) name = `${base} ${n}`.slice(0, MAX_NAME + 6);
    const md = typeof req.body?.md === 'string' ? req.body.md.slice(0, MAX_DOC_BYTES) : '';
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${name}.md`), md, { flag: 'wx' });
    } catch { return res.status(500).json({ error: 'Could not create the note' }); }
    const id = [...pdir, name].join('/');
    emitDocs(req, { id });
    res.json({ id, title: name });
  });

  both('put', '/file', limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.body?.id, ps = parts(id), md = req.body?.md;
    if (!ps || typeof md !== 'string' || Buffer.byteLength(md) > MAX_DOC_BYTES) return res.status(400).json({ error: 'Invalid note (or too large)' });
    const f = fileOf(sid, ps);
    if (!inside(sid, f) || !plain(f) || !fs.existsSync(f)) return noDoc(res);
    if (isLocked(sid, id)) return readOnly(res);
    if (req.viaTars) snapshot(sid, ps);
    try {
      const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, md); fs.renameSync(tmp, f); // grava inteiro ou nada
    } catch { return res.status(500).json({ error: 'Could not save' }); }
    const ts = Date.now();
    emitDocs(req, { id });
    res.json({ ts });
  });

  // renomear e/ou mover: { id, title?, parent? (null = raiz) }. A pasta dos filhos vai junto; o hash do Notion (se houver) é mantido.
  both('patch', '', limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.body?.id, ps = parts(id);
    if (!ps) return noDoc(res);
    const srcF = fileOf(sid, ps), hasF = fs.existsSync(srcF);
    const srcSeg = hasF ? childDirSegs(sid, ps) : ps, srcD = dirOf(sid, srcSeg), hasD = fs.existsSync(srcD);
    if ((!hasF && !hasD) || !plain(srcF) || !plain(srcD)) return noDoc(res);
    let pdir;
    if (req.body?.parent === undefined) pdir = ps.slice(0, -1);
    else if (req.body.parent === null) pdir = [];
    else { const pp = parts(req.body.parent); if (!pp || req.body.parent === id) return res.status(400).json({ error: 'Invalid name or destination' }); pdir = childDirSegs(sid, pp); }
    const T = req.body?.title === undefined ? null : cleanName(req.body.title);
    if ((req.body?.title !== undefined && !T) || pdir.length >= MAX_DEPTH) return res.status(400).json({ error: 'Invalid name or destination' });
    const noteName = T ? `${T}${hashOf(ps.at(-1))}` : ps.at(-1), dirName = T ? `${T}${hashOf(srcSeg.at(-1))}` : srcSeg.at(-1);
    if (!validName(noteName) || !validName(dirName)) return res.status(400).json({ error: 'Invalid name' });
    const toNote = [...pdir, noteName], toDir = [...pdir, dirName], toId = (hasF ? toNote : toDir).join('/');
    const dstF = fileOf(sid, toNote), dstD = dirOf(sid, toDir);
    if (toId === id && (!hasD || dstD === srcD)) return res.json({ id });
    const rel = path.relative(srcD, path.dirname(dstD));
    if (hasD && !rel.startsWith('..') && !path.isAbsolute(rel)) return res.status(400).json({ error: 'You cannot put a note inside itself' });
    if ((hasF ? toNote : toDir).length === 1 && (hasF ? noteName : dirName).toLowerCase() === ASSETS) return res.status(400).json({ error: 'That name is reserved' });
    if (isLocked(sid, id) || anyLockedUnder(sid, id) || (hasD && anyLockedUnder(sid, srcSeg.join('/')))) return readOnly(res);
    // a nota vai com a pasta dos filhos (se tiver); o destino não pode ter nada com esse nome
    if ((hasF && dstF !== srcF && fs.existsSync(dstF)) || ((hasD || hasF) && dstD !== srcD && fs.existsSync(dstD))) return res.status(409).json({ error: 'A note with that name already exists' });
    try {
      fs.mkdirSync(path.dirname(dstF), { recursive: true });
      let moved = false;
      if (hasF && dstF !== srcF) { fs.renameSync(srcF, dstF); moved = true; }
      if (hasD && dstD !== srcD) {
        try { fs.renameSync(srcD, dstD); } catch (err) { if (moved) fs.renameSync(dstF, srcF); throw err; }
      }
    } catch { return res.status(500).json({ error: 'Could not move' }); }
    renameLocks(sid, id, toId);
    if (hasD && hasF && srcSeg.join('/') !== id) renameLocks(sid, srcSeg.join('/'), toDir.join('/'));
    // limpa pastas vazias que ficaram para trás
    for (let p = path.dirname(srcF); inside(sid, p); p = path.dirname(p)) { try { fs.rmdirSync(p); } catch { break; } }
    emitDocs(req, { id: toId, from_id: id });
    res.json({ id: toId, dirFrom: hasD ? srcSeg.at(-1) : null, dirTo: hasD ? dirName : null });
  });

  both('delete', '', limit, (req, res) => {
    const sid = req.ctx.server.id, id = req.query.id, ps = parts(id);
    if (!ps) return noDoc(res);
    const f = fileOf(sid, ps), dseg = fs.existsSync(f) ? childDirSegs(sid, ps) : ps, d = dirOf(sid, dseg);
    if (!fs.existsSync(f) && !fs.existsSync(d)) return noDoc(res);
    if (!plain(f) || !plain(d)) return noDoc(res);
    if (isLocked(sid, id) || anyLockedUnder(sid, id) || anyLockedUnder(sid, dseg.join('/'))) return res.status(423).json({ error: 'This note (or one inside it) is locked; unlock before deleting' });
    if (req.viaTars) snapshot(sid, ps);
    try {
      fs.rmSync(f, { force: true });
      fs.rmSync(d, { recursive: true, force: true });
      for (let p = path.dirname(f); inside(sid, p); p = path.dirname(p)) { try { fs.rmdirSync(p); } catch { break; } }
    } catch { return res.status(500).json({ error: 'Could not delete' }); }
    dropLocksUnder.run(sid, id, `${likeEsc(id)}/%`);
    if (dseg.join('/') !== id) dropLocksUnder.run(sid, dseg.join('/'), `${likeEsc(dseg.join('/'))}/%`);
    emitDocs(req, { id, deleted: true });
    res.json({});
  });

  both('post', '/lock', limit, (req, res) => {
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
    if (!Number.isFinite(len) || len <= 0 || len > MAX_ASSET_BYTES) return res.status(413).json({ error: `File too large (max ${MAX_ASSET_BYTES / 1024 / 1024} MB)` });
    // o anexo fica na pasta que tem o mesmo nome da nota (ela vira a pasta dos filhos também)
    const dseg = childDirSegs(sid, ps), dir = dirOf(sid, dseg), orig = String(req.query.name ?? '');
    const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(orig)?.[1] ?? '').toLowerCase();
    const stem = (cleanName(orig.replace(/\.[^.]*$/, '')) || 'arquivo').replace(/[^\p{L}\p{N}_ -]+/gu, '-').replace(/^[-\s]+|[-\s]+$/g, '').slice(0, 80) || 'arquivo';
    let file = `${stem}${ext ? `.${ext}` : ''}`;
    if (ext === 'md') file = `${stem}.txt`; // .md é nota
    for (let n = 2; fs.existsSync(path.join(dir, file)); n++) file = `${stem} (${n})${ext ? `.${ext}` : ''}`;
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, file), ws = fs.createWriteStream(out, { flags: 'wx' });
    let size = 0, failed = false;
    const fail = (code, msg) => { if (failed) return; failed = true; ws.destroy(); fs.rm(out, { force: true }, () => {}); if (!res.headersSent) res.status(code).json({ error: msg }); };
    req.on('data', (c) => { size += c.length; if (size > MAX_ASSET_BYTES) { req.unpipe(ws); fail(413, 'File too large'); } });
    req.on('aborted', () => fail(400, 'Envio interrompido'));
    req.on('error', () => fail(400, 'Envio interrompido'));
    ws.on('error', () => fail(500, 'Could not save the file'));
    ws.on('finish', () => { if (!failed) { emitDocs(req, { id }); res.json({ file, url: `${dseg.at(-1)}/${file}`, size }); } });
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
  // regex (ripgrep) nas notas do servidor, igual ao grep do notes-mcp: serve para notas temporárias, que o MCP não enxerga no volume
  both('post', '/grep', limit, async (req, res) => {
    const sid = req.ctx.server.id, a = req.body ?? {}, root = serverDir(sid);
    if (typeof a.pattern !== 'string' || !a.pattern || a.pattern.length > 500) return res.status(400).json({ error: 'Invalid pattern' });
    if (!fs.existsSync(root)) return res.json({ text: 'No results.' });
    const realRoot = fs.realpathSync(root);
    let target = realRoot;
    if (a.path) {
      try { target = fs.realpathSync(path.resolve(realRoot, String(a.path).replace(/^\/+/, ''))); } catch { return res.status(400).json({ error: 'Path outside the notes or missing' }); }
      if (target !== realRoot && !target.startsWith(`${realRoot}${path.sep}`)) return res.status(400).json({ error: 'Path outside the notes or missing' });
    }
    const int = (v, d, lo, hi) => { const n = Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d; return Math.min(hi, Math.max(lo, n)); };
    const mode = a.output_mode ?? 'content';
    const args = ['--no-config', '--no-follow', '--color', 'never', '--max-filesize', '5M', '--max-columns', '400', '--max-columns-preview', '-g', '!.*'];
    if (a.ignore_case !== false) args.push('-i');
    if (a.multiline) args.push('-U', '--multiline-dotall');
    if (a.fixed) args.push('-F');
    if (typeof a.glob === 'string' && a.glob && a.glob.length < 200 && !/[\0\n]/.test(a.glob) && !a.glob.includes('..')) args.push('-g', a.glob);
    if (mode === 'files') args.push('-l'); else if (mode === 'count') args.push('-c');
    else {
      args.push('-n', '--no-heading', '--with-filename');
      const c = int(a.context, 0, 0, 20), b = int(a.before, c, 0, 20), f = int(a.after, c, 0, 20);
      if (b) args.push('-B', String(b));
      if (f) args.push('-A', String(f));
    }
    args.push('-e', a.pattern, '--', path.relative(realRoot, target) || '.');
    const MAX = 150_000;
    const out = await new Promise((resolve) => {
      const child = spawn('rg', args, { cwd: realRoot, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = '', e = '', killed = false;
      const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, 15_000);
      child.stdout.on('data', (d) => { if (o.length < MAX * 2) o += d; else child.kill('SIGKILL'); });
      child.stderr.on('data', (d) => { if (e.length < 2000) e += d; });
      child.on('close', (code) => { clearTimeout(timer); resolve({ o, e, code, killed }); });
      child.on('error', (err) => { clearTimeout(timer); resolve({ o: '', e: err.message, code: 2, killed }); });
    });
    if (out.code === 2 && !out.o) { console.error(`[tars] grep failed: ${out.e.trim().slice(0, 200)}`); return res.status(400).json({ error: out.e.trim().split('\n')[0] || 'Search error' }); }
    const lines = out.o.split('\n').filter(Boolean).map((l) => (l.startsWith('./') ? l.slice(2) : l));
    const lim = int(a.head_limit, 200, 1, 2000);
    let text = lines.slice(0, lim).join('\n') + (lines.length > lim ? `\n… (${lines.length - lim} more lines; use head_limit or refine)` : '');
    if (Buffer.byteLength(text) > MAX) text = `${Buffer.from(text).subarray(0, MAX).toString('utf8')}\n… (cut: refine the search)`;
    res.json({ text: (text || 'No results.') + (out.killed ? '\n(search interrupted by time)' : '') });
  });

  // onde as notas deste servidor ficam: o notes-mcp usa isto para saber se lê o volume ou pergunta ao backend
  both('get', '/mode', (req, res) => res.json({ temp: !!isTemp(req.ctx.server.id) }));

  both('get', '/search', limit, (req, res) => {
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
    try { rec(base, '', 0); } catch { return res.status(413).json({ error: 'Notes too large for a zip' }); }
    let zip;
    try { zip = Buffer.from(zipSync(files)); } catch { return res.status(500).json({ error: 'Could not build the zip' }); }
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="notas-${new Date().toISOString().slice(0, 10)}.zip"`, 'Content-Length': zip.length, 'X-Content-Type-Options': 'nosniff' });
    res.end(zip);
  });

  // sobe um zip: apaga TODAS as notas do servidor e recria com a mesma estrutura de pastas (só dono/admins)
  app.post('/api/servers/:sid/docs/zip', auth, serverCtx, (req, res, next) => (req.ctx.canManage ? next() : res.status(403).json({ error: 'Only the owner or admins can replace the notes' })), limitUp, express.raw({ type: () => true, limit: MAX_ZIP_BYTES }), (req, res) => {
    const sid = req.ctx.server.id;
    if (!Buffer.isBuffer(req.body) || req.body.length < 22) return res.status(400).json({ error: 'Invalid zip' });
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
    } catch { return res.status(400).json({ error: 'Invalid or too large zip' }); }
    const plan = [];
    for (const [name, data] of Object.entries(entries)) {
      const segs = name.split('/');
      if (name.includes('\\') || name.startsWith('/') || segs.some((x) => x === '..' || x === '.' || x === '')) return res.status(400).json({ error: `Invalid path in the zip: ${name.slice(0, 80)}` });
      if (segs.some((x) => x.startsWith('.') || x === '__MACOSX')) continue; // lixo do macOS etc.
      if (segs.length === 2 && segs[0].toLowerCase() === ASSETS) { // anexo
        if (!safeFile(segs[1])) return res.status(400).json({ error: `Attachment with an invalid name: ${name.slice(0, 80)}` });
        plan.push([[ASSETS, segs[1]], data]);
        continue;
      }
      if (!/\.md$/i.test(name)) { // arquivo solto: só dentro de pasta (a pasta de uma nota), com nome seguro
        for (let k = 0; k < segs.length - 1; k++) segs[k] = segs[k].trim(); // mesmas pastas que as notas (sem espaço sobrando)
        if (segs.length < 2 || segs.length > MAX_DEPTH + 1 || segs.slice(0, -1).some((x) => !validName(x)) || !FILE_RE.test(segs.at(-1))) continue;
        if (data.length > MAX_ASSET_BYTES) return res.status(400).json({ error: `File too large: ${name.slice(0, 80)}` });
        plan.push([segs, data, true]);
        continue;
      }
      const ps = [...segs.slice(0, -1), segs.at(-1).replace(/\.md$/i, '')].map((x) => x.trim()); // "nome .md" vira "nome" (sem espaço sobrando)
      if (ps.length > MAX_DEPTH || ps.some((x) => !validName(x)) || ps[0].toLowerCase() === ASSETS) return res.status(400).json({ error: `Invalid name or folder in the zip: ${name.slice(0, 80)}` });
      if (data.length > MAX_IMPORT_MD) return res.status(400).json({ error: `Note too large (max ${MAX_IMPORT_MD / 1024 / 1024} MB): ${name.slice(0, 80)}` });
      plan.push([ps, data]);
    }
    if (!plan.some(([ps, , raw]) => !raw && ps[0] !== ASSETS)) return res.status(400).json({ error: 'The zip has no .md file' });
    if (plan.length > MAX_DOCS * 4) return res.status(400).json({ error: 'Too many files in the zip' });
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
      fs.mkdirSync(path.dirname(base), { recursive: true });
      const had = fs.existsSync(base);
      if (had) fs.renameSync(base, old);
      try { fs.renameSync(fresh, base); } catch (err) { if (had) fs.renameSync(old, base); throw err; }
      fs.rmSync(old, { recursive: true, force: true });
    } catch {
      fs.rmSync(fresh, { recursive: true, force: true });
      return res.status(500).json({ error: 'Could not import the zip (nothing was deleted)' });
    }
    db.prepare('DELETE FROM doc_locks WHERE server_id = ?').run(sid);
    emitDocs(req, { reset: true });
    res.json({ notes: walk(sid).filter((n) => !n.folder).length });
  });

  // apaga os arquivos de um servidor que foi apagado
  return {
    // muda onde as notas do servidor ficam (volume <-> container) levando os arquivos junto
    setTemp(sid, enabled) {
      if (typeof sid !== 'string' || !UUIDOK.test(sid)) return false;
      const from = path.join(enabled ? ROOT : TEMP_ROOT, sid), to = path.join(enabled ? TEMP_ROOT : ROOT, sid);
      try {
        if (fs.existsSync(from)) {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.rmSync(to, { recursive: true, force: true });
          fs.cpSync(from, to, { recursive: true });
          fs.rmSync(from, { recursive: true, force: true });
        }
        return true;
      } catch { return false; }
    },
    wipe(sid) {
      if (typeof sid !== 'string' || !UUIDOK.test(sid)) return;
      try { fs.rmSync(path.join(TEMP_ROOT, sid), { recursive: true, force: true }); } catch {}
      try { fs.rmSync(path.join(ROOT, sid), { recursive: true, force: true }); } catch {}
      try { db.prepare('DELETE FROM doc_locks WHERE server_id = ?').run(sid); } catch {}
    },
  };
}
