// Baixar vídeo do YouTube, X/Twitter e Instagram pelo link, com o vídeo saindo para o navegador ENQUANTO é baixado (streaming).
//
// É assim que os sites "baixar do YouTube" funcionam: um programa no servidor (yt-dlp) abre o vídeo como um navegador faria, acha os arquivos
// de vídeo e de áudio (o YouTube os entrega separados), e o ffmpeg junta os dois na hora. Aqui:
//   1) POST /api/ytdl             -> descobre o vídeo (rápido), escolhe os formatos e devolve o nome do arquivo. Erros (bloqueio, login...) aparecem aqui.
//   2) GET  /api/ytdl/:id/stream  -> o navegador abre como download; yt-dlp (vídeo) + yt-dlp (áudio) -> ffmpeg (MP4 fragmentado, sem recodificar)
//                                    -> resposta HTTP, byte a byte. NADA do vídeo é gravado no disco do servidor; só um pequeno JSON de
//                                    metadados por tarefa, apagado quando o download termina, é cancelado ou expira.
// Se o YouTube bloquear o IP do servidor, configure YTDL_COOKIES (cookies.txt, somente leitura) e/ou YTDL_PROXY.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be']);
const TW_HOSTS = new Set(['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com']);
const IG_HOSTS = new Set(['instagram.com', 'www.instagram.com']);
const YT_ID = /^[\w-]{11}$/;

// Só links dos três sites; a URL é sempre reconstruída a partir de identificadores validados (nada do link original chega ao programa).
export function dlUrlOf(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  if (YT_HOSTS.has(host)) {
    const id = host.endsWith('youtu.be') ? parts[0] : u.pathname === '/watch' ? u.searchParams.get('v') : ['shorts', 'embed', 'live', 'v'].includes(parts[0]) ? parts[1] : null;
    return id && YT_ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
  }
  if (TW_HOSTS.has(host)) {
    const m = /^\/(?:[\w]{1,15}|i)\/status(?:es)?\/(\d{1,20})(?:\/|$)/.exec(u.pathname);
    return m ? `https://x.com/i/status/${m[1]}` : null;
  }
  if (IG_HOSTS.has(host)) {
    const m = /^\/(?:[\w.]{1,30}\/)?(p|reels?|tv)\/([\w-]{5,20})(?:\/|$)/.exec(u.pathname);
    return m ? `https://www.instagram.com/${m[1] === 'p' ? 'p' : m[1] === 'tv' ? 'tv' : 'reel'}/${m[2]}/` : null;
  }
  return null;
}

const DIR = path.join(os.tmpdir(), 'ytdl');
const MAX_ACTIVE = 3, PREP_TIMEOUT_MS = 90_000, KEEP_MS = 10 * 60_000, MAX_SECONDS = 4 * 3600;

function ytError(stderr) {
  if (/instagram/i.test(stderr) && /login|rate-limit|not available|cookies/i.test(stderr)) return 'Instagram requires login for this content. The administrator needs to configure cookies on the server.';
  if (/no video|no media|There is no video/i.test(stderr)) return 'This post has no video to download.';
  if (/twitter|x\.com/i.test(stderr) && /protected|sign in|log in|nsfw|age|authorization|guest/i.test(stderr)) return 'X/Twitter requires login for this post. The administrator needs to configure cookies on the server.';
  if (/not a bot|Sign in to confirm|LOGIN_REQUIRED/i.test(stderr)) return 'YouTube blocked this server (anti-bot check). The administrator needs to update the cookies or configure a proxy.';
  if (/Private video|members-only|Join this channel/i.test(stderr)) return 'This video is private or members-only.';
  if (/age|confirm your age|inappropriate/i.test(stderr)) return 'This video requires login due to an age restriction.';
  if (/unavailable|removed|does not exist|not available/i.test(stderr)) return 'This video is not available.';
  return 'Could not download this video right now.';
}

// Argumentos comuns do yt-dlp. Os cookies vão numa CÓPIA da tarefa: o yt-dlp regrava o arquivo ao terminar, e o original fica intacto e somente leitura.
function baseArgs(dir) {
  const args = ['--js-runtimes', 'node', '--remote-components', 'ejs:github', '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '20'];
  if (process.env.YTDL_COOKIES && fs.existsSync(process.env.YTDL_COOKIES)) {
    const copy = path.join(dir, 'cookies.txt');
    fs.copyFileSync(process.env.YTDL_COOKIES, copy);
    fs.chmodSync(copy, 0o600);
    args.push('--cookies', copy);
  }
  if (process.env.YTDL_PROXY) args.push('--proxy', process.env.YTDL_PROXY);
  return args;
}

// Escolhe o que baixar entre os formatos listados: vídeo (H.264 de preferência, até 720p) + áudio (AAC) separados, que o ffmpeg junta na hora; ou,
// se só houver um arquivo com vídeo e áudio, esse. Só protocolos http(s) diretos (nada de HLS/DASH em manifesto).
export function plan(info) {
  const direct = (info.formats ?? []).filter((f) => f.format_id && /^https?$/.test(f.protocol ?? '') && f.url);
  const has = (c) => c && c !== 'none';
  const videoOnly = direct.filter((f) => has(f.vcodec) && !has(f.acodec) && (f.height ?? 0) <= 720);
  const audioOnly = direct.filter((f) => has(f.acodec) && !has(f.vcodec));
  // X/Twitter e Instagram não informam os codecs dos mp4 diretos (vcodec/acodec ausentes): são arquivos completos, com vídeo e áudio
  const complete = (f) => (has(f.vcodec) && has(f.acodec)) || (f.vcodec == null && f.acodec == null && /^(mp4|mov|webm|m4v)$/.test(f.ext ?? 'mp4'));
  let combined = direct.filter((f) => complete(f) && (f.height ?? 0) <= 720);
  if (!combined.length) combined = direct.filter(complete).sort((x, y) => (x.height ?? 0) - (y.height ?? 0)).slice(0, 1); // só há versões maiores que 720p: pega a menor
  const best = (list, score) => [...list].sort((x, y) => score(y) - score(x))[0];
  const vScore = (f) => (String(f.vcodec).startsWith('avc1') ? 1e6 : 0) + (f.height ?? 0) * 100 + (f.tbr ?? 0) / 100;
  const aScore = (f) => (String(f.acodec).startsWith('mp4a') ? 1e6 : 0) + (f.abr ?? f.tbr ?? 0);
  const size = (f) => f?.filesize ?? f?.filesize_approx ?? 0;
  if (videoOnly.length && audioOnly.length) {
    const v = best(videoOnly, vScore);
    // vários idiomas de áudio (o YouTube tem faixas dubladas): uma faixa por idioma, a melhor de cada; português primeiro, depois inglês
    const byLang = new Map();
    for (const f of audioOnly) {
      const k = String(f.language || 'und').toLowerCase();
      const cur = byLang.get(k);
      if (!cur || aScore(f) > aScore(cur)) byLang.set(k, f);
    }
    const rank = (k) => (k.startsWith('pt') ? 0 : k.startsWith('en') ? 1 : 2);
    const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' });
    const audios = [...byLang.entries()].map(([k, f]) => {
      let name = 'Original audio';
      if (k !== 'und') { try { name = names.of(k) || k; } catch { name = k; } }
      const original = /original/i.test(f.format_note ?? '');
      return { key: f.format_id, lang: k, original, label: `${name.charAt(0).toUpperCase()}${name.slice(1)}${original ? ' (original)' : ''}`, size: size(f) };
    }).sort((x, y) => rank(x.lang) - rank(y.lang) || Number(y.original) - Number(x.original) || x.lang.localeCompare(y.lang));
    return { mode: 'merge', video: v.format_id, audio: audios[0].key, audios, ext: 'mp4', approx: size(v) + size(byLang.get(audios[0].lang)) };
  }
  if (combined.length) {
    const c = best(combined, (f) => (f.height ?? 0) * 100 + (f.tbr ?? 0) / 100);
    return { mode: 'single', video: c.format_id, ext: c.ext || 'mp4', approx: size(c) };
  }
  return null;
}

export function registerYtdl({ app, auth, notGuest, rateLimit, MIN }) {
  fs.rmSync(DIR, { recursive: true, force: true }); // sobras de um desligamento anterior
  // no início, diz nos logs se o arquivo de cookies está visível dentro do container (só a contagem de linhas; nunca o conteúdo)
  if (process.env.YTDL_COOKIES) {
    try { console.log(`downloads: cookies do yt-dlp em ${process.env.YTDL_COOKIES} (${fs.readFileSync(process.env.YTDL_COOKIES, 'utf8').split('\n').filter((l) => l && !l.startsWith('# ')).length} linhas)`); }
    catch (e) { console.log(`downloads: cookies configurados (${process.env.YTDL_COOKIES}) mas ilegíveis: ${e.code ?? e.message}`); }
  } else console.log('downloads: sem cookies do yt-dlp (YTDL_COOKIES vazio)');

  const jobs = new Map(); // id -> { id, userId, dir, plan, streaming, createdAt, children }
  const limit = rateLimit({ windowMs: 60 * MIN, max: 20, key: (req) => req.user.id });
  const cleanup = (job) => {
    for (const c of job.children ?? []) { try { c.kill('SIGKILL'); } catch {} }
    try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch {} // síncrono: a pasta tem só alguns KB e some mesmo se o processo for encerrado em seguida
    jobs.delete(job.id);
  };
  setInterval(() => { const now = Date.now(); for (const j of jobs.values()) if (!j.streaming && now - j.createdAt > KEEP_MS) cleanup(j); }, 30_000).unref();

  // 1) prepara: descobre o vídeo e escolhe os formatos
  app.post('/api/ytdl', auth, notGuest, limit, (req, res) => {
    const url = dlUrlOf(req.body?.url);
    if (!url) return res.status(400).json({ error: 'Invalid link (YouTube, X/Twitter and Instagram only)' });
    if ([...jobs.values()].some((j) => j.userId === req.user.id && j.streaming)) return res.status(409).json({ error: 'You already have a download in progress' });
    if ([...jobs.values()].filter((j) => j.streaming).length >= MAX_ACTIVE) return res.status(503).json({ error: 'Server busy with other downloads. Try again shortly.' });
    for (const j of [...jobs.values()]) if (j.userId === req.user.id && !j.streaming) cleanup(j); // preparações antigas da mesma pessoa
    const id = crypto.randomUUID();
    const dir = path.join(DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    const job = { id, userId: req.user.id, dir, createdAt: Date.now(), streaming: false, children: [] };
    jobs.set(id, job);
    let out = '', err = '', answered = false;
    const child = spawn('yt-dlp', [...baseArgs(dir), '-J', '--', url], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: dir } });
    job.children.push(child);
    const fail = (msg, code = 502) => { if (answered) return; answered = true; cleanup(job); res.status(code).json({ error: msg }); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail('The site took too long to respond. Try again.', 504); }, PREP_TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d; if (out.length > 20 * 1024 * 1024) { child.kill('SIGKILL'); fail('Response too large'); } });
    child.stderr.on('data', (d) => { err += d; if (err.length > 16384) err = err.slice(-16384); });
    child.on('error', () => { clearTimeout(timer); fail('The download feature is not installed on this server.', 503); });
    // atenção: no Node moderno o 'close' do REQUEST dispara assim que o corpo foi lido (não só quando a conexão cai); era isso que cancelava a tarefa
    // na hora e deixava o navegador esperando para sempre. O sinal certo de "o navegador foi embora" é o 'close' da RESPOSTA, antes de ela terminar.
    res.on('close', () => { if (!answered) { clearTimeout(timer); answered = true; cleanup(job); } });
    child.on('close', async (code) => {
      clearTimeout(timer);
      if (answered) return;
      try {
        if (code !== 0) throw new Error('falhou');
        const info = JSON.parse(out);
        if ((info.duration ?? 0) > MAX_SECONDS) return fail('Video too long (limit: 4 hours).', 413);
        const p = plan(info);
        if (!p) return fail('This video does not offer a format that can be downloaded directly.', 422);
        await fsp.writeFile(path.join(dir, 'info.json'), out); // as URLs assinadas ficam aqui só até o fim do download
        const base = String(info.title || 'video').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video';
        job.plan = { ...p, name: `${base}.${p.ext}` };
        answered = true;
        // mais de um idioma de áudio: o navegador pergunta qual (a lista já vem em ordem: português, inglês, o resto)
        const audios = (p.audios ?? []).length > 1 ? p.audios.map(({ key, label, original }) => ({ key, label, original })) : [];
        res.status(202).json({ id, name: job.plan.name, approx: p.approx || null, audios });
      } catch {
        if (code !== 0) console.error('yt-dlp falhou:', err.split('\n').slice(-3).join(' | ').slice(0, 300));
        fail(ytError(err));
      }
    });
  });

  // o navegador desistiu (fechou a escolha de idioma): apaga a preparação
  app.delete('/api/ytdl/:id', auth, (req, res) => {
    const job = jobs.get(req.params.id);
    if (job && job.userId === req.user.id && !job.streaming) cleanup(job);
    res.json({});
  });

  // 2) transmite: os arquivos vêm do site, o ffmpeg junta e o resultado já sai para o navegador. Nada fica no disco.
  app.get('/api/ytdl/:id/stream', auth, (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job || job.userId !== req.user.id || !job.plan || job.streaming) return res.status(404).json({ error: 'Download not available (ask again)' });
    job.streaming = true;
    const { plan: p } = job;
    const args = ['--load-info-json', path.join(job.dir, 'info.json'), '--no-warnings', '--no-progress', '--socket-timeout', '20', '--remote-components', 'ejs:github'];
    const mk = (format) => spawn('yt-dlp', [...args, '-f', format, '-o', '-'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: job.dir } });
    job.children = [];
    let finished = false;
    const done = () => { if (finished) return; finished = true; cleanup(job); };
    res.set({
      'Content-Type': p.ext === 'webm' ? 'video/webm' : 'video/mp4',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(p.name)}`,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
    });
    let out;
    if (p.mode === 'merge') {
      const ff = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-i', 'pipe:3', '-i', 'pipe:4', '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
      const chosen = (p.audios ?? []).find((c) => c.key === String(req.query.audio ?? '')) ?? (p.audios ?? [])[0];
      const v = mk(p.video), a = mk(chosen ? chosen.key : p.audio);
      job.children.push(ff, v, a);
      v.stdout.pipe(ff.stdio[3]); a.stdout.pipe(ff.stdio[4]);
      for (const w of [ff.stdio[3], ff.stdio[4], v.stdout, a.stdout]) w.on('error', () => {});
      out = ff.stdout;
      ff.on('close', done);
    } else {
      const v = mk(p.video);
      job.children.push(v);
      out = v.stdout;
      v.on('close', done);
    }
    out.on('error', () => {});
    out.pipe(res);
    res.on('close', done); // o navegador cancelou ou terminou: mata os processos e apaga a pasta da tarefa
  });
}
