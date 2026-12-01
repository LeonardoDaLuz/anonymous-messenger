// claude-interceptor: o chat do app conversa com o Claude Code (`claude -p`) através deste serviço.
//
// - O navegador fala direto com ele (o nginx do frontend encaminha /claude/ para cá); a porta não é publicada.
// - Quem pode usar é decidido pelo JWT (Authorization: Bearer), emitido pelo backend do app: precisa estar assinado com
//   CLAUDE_JWT_SECRET, dentro da validade, e o e-mail (já confirmado) que ele carrega precisa estar em ALLOWED_EMAILS.
//   Sem segredo ou sem lista, ninguém entra.
// - O Claude só trabalha dentro de WORKDIR (a pasta do projeto): é a pasta de execução, as ferramentas de arquivo dele são
//   limitadas a ela, caminhos sensíveis são bloqueados e o container só enxerga o projeto (sistema de arquivos só de leitura).
// - Cada pedido roda `claude -p` na pasta do projeto, com a resposta em eventos (stream-json) que são repassados ao
//   chat por SSE: texto chegando, arquivos editados, comandos executados. A conversa continua entre pedidos (--resume).
// - Um pedido por vez no total (todos mexem na mesma pasta); os outros esperam na fila.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const env = process.env;
const PORT = Number(env.PORT) || 4000;
const JWT_SECRET = env.CLAUDE_JWT_SECRET || '';
const JWT_ISS = 'anonymous-messenger', JWT_AUD = 'claude-interceptor';
const ALLOWED = new Set((env.ALLOWED_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
const CLAUDE_BIN = env.CLAUDE_BIN || 'claude';
const WORKDIR = env.WORKDIR || '/home/anonymous-messenger';
const DATA_DIR = env.DATA_DIR || '/data';
const PERMISSION_MODE = env.CLAUDE_PERMISSION_MODE || 'bypassPermissions'; // sem pedir aprovação de nada; as regras "deny" abaixo continuam valendo
// O que o Claude pode fazer sem perguntar (no modo -p não há quem responda a uma pergunta, então o que não estiver aqui
// e não for leitura é negado). "none" = só o que o modo de permissão já libera.
// Bash liberado para qualquer comando (yt-dlp, ffmpeg, pip, python...). Atenção: os bloqueios de Read/Edit/Write abaixo NÃO valem
// para o shell; o isolamento real é o do container (sistema de arquivos só leitura, sem docker, só a pasta do projeto gravável).
const DEFAULT_TOOLS = 'Read,Glob,Grep,Edit,Write,Bash';
const ALLOWED_TOOLS = env.CLAUDE_ALLOWED_TOOLS === 'none' ? '' : env.CLAUDE_ALLOWED_TOOLS || DEFAULT_TOOLS;
// Instância só de leitura (ex.: pesquisa nas notas): MCP_CONFIG aponta para um JSON de servidores MCP (só eles valem) e BUILTIN_TOOLS
// restringe as ferramentas internas ("none" = nenhuma; vazio = todas).
const MCP_CONFIG = env.CLAUDE_MCP_CONFIG || '';
// URL de um MCP que recebe o próprio JWT da pessoa (com o servidor das notas dentro): cada pedido gera um arquivo de configuração temporário
const MCP_URL = env.CLAUDE_MCP_URL || '';
const BUILTIN_TOOLS = env.CLAUDE_BUILTIN_TOOLS === undefined || env.CLAUDE_BUILTIN_TOOLS === '' ? null : env.CLAUDE_BUILTIN_TOOLS === 'none' ? '' : env.CLAUDE_BUILTIN_TOOLS;
const MODEL = env.CLAUDE_MODEL || 'sonnet'; // alias: sempre o Sonnet mais recente; troque por 'opus', 'haiku' ou um id completo em CLAUDE_MODEL
const RUN_TIMEOUT_MS = (Number(env.CLAUDE_RUN_TIMEOUT_MIN) || 30) * 60_000;
// Bloqueios que valem mesmo se alguém liberar mais ferramentas: segredos do projeto e do próprio container.
const abs = `//${WORKDIR.replace(/^\/+/, '').replace(/\/+$/, '')}`;
const SETTINGS = JSON.stringify({
  permissions: {
    deny: [
      `Read(${abs}/.env)`, `Edit(${abs}/.env)`, `Write(${abs}/.env)`,
      'Read(//home/claude/**)', 'Edit(//home/claude/**)', 'Write(//home/claude/**)', // login do Claude e configuração dele
      'Read(//data/**)', 'Read(//etc/**)', 'Read(//proc/**)', 'Read(//run/secrets/**)', 'Bash(sudo *)', 'Bash(*.env*)', 'Bash(*/home/claude*)', 'Bash(*/data/*)', // best-effort: o shell ainda pode contornar
    ],
  },
});
const MAX_TEXT = 20_000; // tamanho máximo de um pedido
const HISTORY_KEEP = 500; // mensagens guardadas por pessoa
const SYSTEM_PROMPT = env.CLAUDE_SYSTEM_PROMPT || `Você está respondendo dentro do chat de um app de mensagens: o Claude é um amigo na lista de contatos da pessoa e o que você escreve aparece em balões, com markdown. Responda em português do Brasil, de forma curta e direta, sem blocos enormes. O projeto fica em ${WORKDIR} (Anonymous Messenger: backend/, frontend/, claude-interceptor/). Trabalhe SOMENTE dentro dessa pasta: não leia, edite nem execute nada fora dela, e recuse com educação pedidos que exijam isso. Quando a pessoa pedir uma mudança, faça-a, teste o que for possível e faça o commit sem perguntar. Nunca mostre o conteúdo do arquivo .env nem segredos. Você não tem acesso ao docker. Depois de editar o backend ou o frontend, aplique a mudança com ./deploy/request deploy backend (ou frontend): ele reconstrói e recria o container e espera terminar (pode levar alguns minutos); ./deploy/request logs backend mostra o log e ./deploy/request status mostra os containers. Confira o resultado depois de um deploy. Nunca peça deploy do claude-interceptor (ele reconstruiria a si mesmo e a conversa cairia): nesse caso avise a pessoa para fazer isso no servidor. Se faltar permissão para alguma ação, diga qual foi.`;

// Lembrete curto que vai junto de CADA pedido. O prompt de sistema vale para conversas novas, mas uma conversa retomada (--resume)
// tende a seguir o próprio histórico: sem este lembrete, quem começou a conversar antes de uma regra nova continuaria ouvindo "docker compose".
const RULES = env.CLAUDE_RULES || `[Regras deste chat, valem sempre, mesmo que a conversa anterior diga outra coisa: você NÃO tem acesso ao docker nem ao docker compose. Para reiniciar ou reconstruir containers use somente ./deploy/request restart|deploy|logs <backend|frontend|transcriber> ou ./deploy/request status (ele espera terminar). Nunca peça deploy do claude-interceptor: avise que a pessoa precisa fazer isso no servidor. Trabalhe só dentro de ${WORKDIR}. Responda em português, curto e direto.]`;

// ---------- histórico (SQLite) ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'claude.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    login TEXT NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    meta TEXT,
    ts INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_login ON messages (login, id);
  CREATE TABLE IF NOT EXISTS sessions (login TEXT PRIMARY KEY, session_id TEXT NOT NULL);
`);
const q = {
  add: db.prepare('INSERT INTO messages (login, role, text, meta, ts) VALUES (?, ?, ?, ?, ?)'),
  upd: db.prepare('UPDATE messages SET text = ? WHERE id = ? AND login = ?'),
  recent: db.prepare('SELECT id, role, text, meta, ts FROM messages WHERE login = ? ORDER BY id DESC LIMIT ?'),
  before: db.prepare('SELECT id, role, text, meta, ts FROM messages WHERE login = ? AND id < ? ORDER BY id DESC LIMIT ?'),
  trim: db.prepare('DELETE FROM messages WHERE login = ? AND id <= (SELECT id FROM messages WHERE login = ? ORDER BY id DESC LIMIT 1 OFFSET ?)'),
  clear: db.prepare('DELETE FROM messages WHERE login = ?'),
  getSession: db.prepare('SELECT session_id FROM sessions WHERE login = ?'),
  setSession: db.prepare('INSERT INTO sessions (login, session_id) VALUES (?, ?) ON CONFLICT(login) DO UPDATE SET session_id = excluded.session_id'),
  delSession: db.prepare('DELETE FROM sessions WHERE login = ?'),
};
const rowOut = (r) => ({ id: Number(r.id), role: r.role, text: r.text, meta: r.meta ? JSON.parse(r.meta) : null, ts: Number(r.ts) });
const history = (login, before, limit = 80) => (before ? q.before.all(login, before, limit) : q.recent.all(login, limit)).reverse().map(rowOut);

// ---------- eventos para o navegador (SSE) ----------
const clients = new Map(); // login -> Set<res>
const emit = (login, event, data) => {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients.get(login) ?? []) res.write(payload);
};
let added = 0;
function addMessage(login, role, text, meta = null) {
  const ts = Date.now(), body = String(text).slice(0, 60_000);
  const r = q.add.run(login, role, body, meta ? JSON.stringify(meta) : null, ts);
  const msg = { id: Number(r.lastInsertRowid), role, text: body, meta, ts };
  emit(login, 'message', msg);
  if (++added % 50 === 0) q.trim.run(login, login, HISTORY_KEEP);
  return msg;
}

// ---------- fila e execução ----------
const queue = [];
let current = null;
const statusOf = (login) => {
  if (current?.login === login) return { state: 'running', ahead: 0 };
  const i = queue.findIndex((j) => j.login === login);
  return i >= 0 ? { state: 'queued', ahead: i + (current ? 1 : 0) } : { state: 'idle', ahead: 0 };
};
const broadcastStatus = () => { for (const login of clients.keys()) emit(login, 'status', statusOf(login)); };

const rel = (p) => (typeof p === 'string' ? p.replace(`${WORKDIR}/`, '') : '');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
function summarize(b) { // uma linha curta do que o Claude está fazendo
  const i = b.input ?? {};
  switch (b.name) {
    case 'Bash': return `$ ${clip(String(i.command ?? '').replace(/\s+/g, ' '), 240)}`;
    case 'Edit': case 'MultiEdit': return `✏️ Editing ${rel(i.file_path)}`;
    case 'Write': return `📝 Writing ${rel(i.file_path)}`;
    case 'Read': return `📖 Reading ${rel(i.file_path)}`;
    case 'Glob': return `🔎 Finding files ${i.pattern ?? ''}`;
    case 'Grep': return `🔎 Searching "${clip(String(i.pattern ?? ''), 80)}"`;
    case 'WebFetch': case 'WebSearch': return `🌐 ${clip(String(i.url ?? i.query ?? ''), 120)}`;
    case 'Task': return `🤖 Subagent: ${clip(String(i.description ?? ''), 120)}`;
    case 'TodoWrite': return '🗒 Updating the task list';
    default: return `🔧 ${b.name}`;
  }
}

function resetLive(job) {
  clearTimeout(job.timer); job.timer = null; job.pending = '';
  if (job.live) emit(job.login, 'delta', { reset: true });
  job.live = '';
}
function pushDelta(job, text) {
  job.live += text; job.pending += text;
  job.timer ||= setTimeout(() => { job.timer = null; if (job.pending) { emit(job.login, 'delta', { text: job.pending }); job.pending = ''; } }, 70);
}

function handle(job, ev) {
  switch (ev.type) {
    case 'system':
      if (ev.subtype === 'init' && ev.session_id) { job.sessionId = ev.session_id; q.setSession.run(job.login, ev.session_id); }
      break;
    case 'stream_event': {
      const e = ev.event;
      if (!ev.parent_tool_use_id && e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') pushDelta(job, e.delta.text);
      break;
    }
    case 'assistant': {
      if (ev.parent_tool_use_id) break; // por dentro de um subagente: só o resultado importa
      const msg = ev.message, blocks = Array.isArray(msg?.content) ? msg.content : [];
      blocks.forEach((b, i) => {
        const key = `${msg.id}:${i}`;
        if (b.type === 'text' && b.text?.trim()) {
          const prev = job.texts.get(key);
          if (!prev) job.texts.set(key, { id: addMessage(job.login, 'assistant', b.text).id, text: b.text });
          else if (prev.text !== b.text) { prev.text = b.text; q.upd.run(b.text, prev.id, job.login); emit(job.login, 'update', { id: prev.id, text: b.text }); }
          job.spoke = true;
        } else if (b.type === 'tool_use' && !job.seen.has(b.id)) {
          job.seen.add(b.id);
          addMessage(job.login, 'tool', summarize(b), { name: b.name });
        }
      });
      if (blocks.some((b) => b.type === 'text')) resetLive(job); // o texto final chegou: troca o balão ao vivo
      break;
    }
    case 'user': { // resultado de ferramenta que falhou (inclui "sem permissão")
      for (const b of Array.isArray(ev.message?.content) ? ev.message.content : []) {
        if (b?.type === 'tool_result' && b.is_error) {
          const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c) => c.text ?? '').join(' ') : '';
          addMessage(job.login, 'note', `⚠️ ${clip(t.replace(/\s+/g, ' ').trim(), 300)}`);
        }
      }
      break;
    }
    case 'result': job.result = ev; break;
    default: break;
  }
}

function start(job) {
  current = job;
  job.startedAt = Date.now();
  broadcastStatus();
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', PERMISSION_MODE, '--settings', SETTINGS, '--append-system-prompt', SYSTEM_PROMPT];
  if (ALLOWED_TOOLS) args.push('--allowedTools', ALLOWED_TOOLS);
  if (BUILTIN_TOOLS !== null) args.push('--tools', BUILTIN_TOOLS);
  if (MCP_URL && job.scope) {
    job.mcpFile = path.join(os.tmpdir(), `mcp-${job.id}.json`);
    fs.writeFileSync(job.mcpFile, JSON.stringify({ mcpServers: { notas: { type: 'http', url: MCP_URL, headers: { Authorization: `Bearer ${job.token}` } } } }), { mode: 0o600 });
    args.push('--mcp-config', job.mcpFile, '--strict-mcp-config');
  } else if (MCP_CONFIG) args.push('--mcp-config', MCP_CONFIG, '--strict-mcp-config');
  if (MODEL) args.push('--model', MODEL);
  const sid = q.getSession.get(job.login)?.session_id;
  if (sid && !job.fresh) { args.push('--resume', sid); job.resumed = true; }
  // o deploy espera o build terminar, então o Bash do Claude precisa aguentar vários minutos
  const childEnv = { ...env, HOME: env.HOME || '/home/claude', BASH_DEFAULT_TIMEOUT_MS: '900000', BASH_MAX_TIMEOUT_MS: '1200000' };
  if (!childEnv.ANTHROPIC_API_KEY) delete childEnv.ANTHROPIC_API_KEY; // vazio atrapalha o login por conta
  const child = spawn(CLAUDE_BIN, args, { cwd: WORKDIR, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: true }); // detached: dá para matar o grupo todo
  job.child = child; job.texts = new Map(); job.seen = new Set(); job.live = ''; job.pending = ''; job.spoke = false; job.result = null; job.stderr = '';
  child.stdin.on('error', () => {});
  child.stdin.end(`${RULES}\n\n${job.text}`); // o chat mostra só o que a pessoa escreveu; o lembrete vai só para o Claude
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      try { handle(job, JSON.parse(line)); } catch (err) { if (!(err instanceof SyntaxError)) console.error('erro tratando evento:', err); }
    }
  });
  child.stderr.on('data', (d) => { job.stderr = (job.stderr + d).slice(-2000); });
  job.timeout = setTimeout(() => { job.timedOut = true; kill(job); }, RUN_TIMEOUT_MS);
  child.on('error', (err) => { job.spawnError = err; });
  child.on('close', (code) => finish(job, code));
}

function kill(job) {
  const pid = job.child?.pid;
  if (!pid) return;
  try { process.kill(-pid, 'SIGTERM'); } catch {}
  setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch {} }, 4000).unref();
}

function finish(job, code) {
  clearTimeout(job.timeout);
  if (job.mcpFile) { try { fs.unlinkSync(job.mcpFile); } catch {} job.mcpFile = null; }
  resetLive(job);
  const r = job.result, login = job.login;
  const errText = r?.is_error ? String(r.result ?? '') : '';
  // a sessão guardada sumiu (volume apagado, por exemplo): recomeça uma conversa nova com o mesmo pedido, uma vez só
  if (job.resumed && !job.fresh && !job.spoke && !job.stopped && (/no conversation found|session/i.test(errText + job.stderr))) {
    q.delSession.run(login);
    job.fresh = true; job.resumed = false;
    return start(job);
  }
  if (job.stopped) addMessage(login, 'note', '⏹ Stopped.');
  else if (job.timedOut) addMessage(login, 'note', `⏱ Time is up (${Math.round(RUN_TIMEOUT_MS / 60000)} min). What was already done in the files is still there.`);
  else if (job.spawnError) addMessage(login, 'error', `Could not start Claude: ${job.spawnError.message}`);
  else if (!r) addMessage(login, 'error', `Claude finished without a reply (code ${code}).${job.stderr ? `\n\n${clip(job.stderr.trim(), 600)}` : ''}`);
  else if (r.is_error) addMessage(login, 'error', `${errText || 'Claude finished with an error.'}${/not logged in|\/login|invalid api key|authentication/i.test(errText) ? '\n\nClaude in the container is not authenticated yet. On the server, run `docker compose exec -it claude-interceptor claude` and sign in (or set ANTHROPIC_API_KEY in .env and restart the container).' : ''}`);
  else if (!job.spoke && r.result) addMessage(login, 'assistant', r.result);
  const denials = Array.isArray(r?.permission_denials) ? r.permission_denials : [];
  if (denials.length) {
    const list = [...new Set(denials.map((d) => `${d.tool_name}${d.tool_input?.command ? `(${clip(String(d.tool_input.command), 60)})` : ''}`))].slice(0, 8).join(', ');
    addMessage(login, 'note', `⚠️ No permission for: ${list}. Allow it in CLAUDE_ALLOWED_TOOLS (docker-compose.yml) if you want it to do this.`);
  }
  emit(login, 'done', { id: job.id, ok: !!r && !r.is_error && !job.stopped && !job.timedOut, ms: Date.now() - job.startedAt, turns: r?.num_turns ?? 0 });
  current = null;
  broadcastStatus();
  pump();
}

function pump() {
  if (current || !queue.length) return;
  start(queue.shift());
}

// ---------- autenticação: o JWT emitido pelo backend ----------
function verifyJwt(token) {
  if (JWT_SECRET.length < 32 || (!ALLOWED.size && !MCP_URL)) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch { return null; }
  if (header?.alg !== 'HS256') return null; // nada de "none" nem de outro algoritmo
  const want = crypto.createHmac('sha256', JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload?.iss !== JWT_ISS || payload.aud !== JWT_AUD) return null;
  if (!Number.isFinite(payload.exp) || payload.exp <= now || !Number.isFinite(payload.iat) || payload.iat > now + 30 || payload.exp - payload.iat > 3600) return null; // vale poucos minutos
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const scoped = typeof payload.notes_server === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload.notes_server);
  // Instância só de leitura das notas (MCP_URL, sem ferramentas internas nem a pasta do projeto): vale para qualquer membro do servidor do token
  // (o backend só emite esse token para membros). A instância do projeto (Anon Builder) continua só para a lista de e-mails.
  const open = !!MCP_URL && scoped;
  if (!email || payload.email_verified !== true || (!open && !ALLOWED.has(email)) || typeof payload.sub !== 'string' || !payload.sub) return null;
  // token da pesquisa nas notas: vale para UM servidor (claim notes_server); histórico e sessão ficam separados por servidor
  const scope = typeof payload.notes_server === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload.notes_server) ? payload.notes_server : null;
  return { login: scope ? `${payload.sub}@notes:${scope}` : payload.sub, email, exp: payload.exp, scope, token: String(token) };
}
function authenticate(req) {
  const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
  return m ? verifyJwt(m[1]) : null;
}

// ---------- HTTP ----------
const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
const readJson = (req, max = 64 * 1024) => new Promise((resolve, reject) => {
  let n = 0; const chunks = [];
  req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('grande demais')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('Invalid JSON')); } });
  req.on('error', reject);
});
// Com o JWT no cabeçalho Authorization (que outro site não consegue enviar), o CSRF por cookie não se aplica; ainda exigimos JSON.
const jsonBody = (req) => String(req.headers['content-type'] ?? '').startsWith('application/json');
const sends = new Map(); // login -> horários dos últimos envios
const rateOk = (login) => {
  const now = Date.now(), list = (sends.get(login) ?? []).filter((t) => now - t < 10 * 60_000);
  if (list.length >= 30) return false;
  list.push(now); sends.set(login, list);
  return true;
};

// ---------- pontuação de transcrições ----------
const PUNCT_MODEL = env.CLAUDE_PUNCT_MODEL || 'sonnet'; // o haiku quase não mexia no texto
const PUNCT_PROMPT = 'Este texto a seguir é a transcrição de um áudio, arrume as pontuações. Separe as palavras que vieram emendadas (e junte as que vieram partidas), coloque vírgulas onde for adequado, além de pontos, interrogações, acentos e letras maiúsculas. Não resuma, não reescreva, não troque palavras por sinônimos e não retire repetições nem vícios de fala: o texto tem de continuar sendo exatamente o que foi falado. Responda somente com o texto corrigido, sem comentários.';
let punctActive = 0;
const punctSends = new Map();
const punctRateOk = (login) => {
  const now = Date.now(), list = (punctSends.get(login) ?? []).filter((t) => now - t < 10 * 60_000);
  if (list.length >= 60) return false;
  list.push(now); punctSends.set(login, list);
  return true;
};
function punctuate(text) {
  return new Promise((resolve, reject) => {
    punctActive++;
    const args = ['-p', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--model', PUNCT_MODEL];
    const childEnv = { ...env, HOME: env.HOME || '/home/claude' };
    if (!childEnv.ANTHROPIC_API_KEY) delete childEnv.ANTHROPIC_API_KEY;
    const child = spawn(CLAUDE_BIN, args, { cwd: os.tmpdir(), env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] }); // fora da pasta do projeto: sem CLAUDE.md nem ferramentas
    let out = '', err = '', done = false;
    const end = (fn, v) => { if (done) return; done = true; punctActive--; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); end(reject, new Error('Tempo esgotado ao pontuar')); }, 90_000);
    child.stdout.on('data', (d) => { out += d; if (out.length > 200_000) child.kill('SIGKILL'); });
    child.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    child.on('error', (e) => end(reject, e));
    child.on('close', (code) => (code === 0 && out.trim() ? end(resolve, out.trim()) : end(reject, new Error(`O Claude não respondeu (código ${code})`))));
    child.stdin.on('error', () => {});
    child.stdin.end(`${PUNCT_PROMPT}\n\n${text}`);
  });
}

const MAX_UPLOAD = 50 * 1024 * 1024; // tamanho máximo de um arquivo enviado pelo chat
const uploads = new Map(); // login -> horários dos últimos envios de arquivo
const uploadRateOk = (login) => {
  const now = Date.now(), list = (uploads.get(login) ?? []).filter((t) => now - t < 10 * 60_000);
  if (list.length >= 20) return false;
  list.push(now); uploads.set(login, list);
  return true;
};
const safeName = (raw) => path.basename(String(raw ?? '')).replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^\.+/, '').slice(-80) || 'arquivo';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname.replace(/\/+$/, '') || '/';
  try {
    if (route === '/health') return json(res, 200, { ok: true });
    const user = authenticate(req);
    if (!user) return json(res, 403, { allowed: false }); // sem token, token inválido/vencido ou e-mail fora da lista: tudo igual
    const { login } = user;

    if (req.method === 'GET' && route === '/session') return json(res, 200, { allowed: true, login });

    // Corrige a pontuação da transcrição de um áudio. Sem histórico, sem ferramentas e fora da fila do chat: uma chamada curta e isolada.
    if (req.method === 'POST' && route === '/punctuate') {
      if (!jsonBody(req)) return json(res, 415, { error: 'Envie JSON' });
      const body = await readJson(req, 400 * 1024);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 60_000) return json(res, 400, { error: 'Texto vazio ou grande demais' });
      if (punctActive >= 3) return json(res, 429, { error: 'Ocupado; tente de novo em instantes' });
      if (!punctRateOk(login)) return json(res, 429, { error: 'Pedidos demais; espere alguns minutos' });
      try { return json(res, 200, { text: await punctuate(text) }); } catch (err) { return json(res, 502, { error: String(err.message || 'Falha ao pontuar') }); }
    }

    if (req.method === 'GET' && route === '/history') {
      return json(res, 200, history(login, Number(url.searchParams.get('before')) || 0, Math.min(Number(url.searchParams.get('limit')) || 50, 100)));
    }

    if (req.method === 'GET' && route === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 3000\n\n');
      if (!clients.has(login)) clients.set(login, new Set());
      clients.get(login).add(res);
      const live = current?.login === login ? current.live : '';
      res.write(`event: state\ndata: ${JSON.stringify({ login, messages: history(login), live, status: statusOf(login) })}\n\n`);
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      const expire = setTimeout(() => res.end(), Math.max(1000, user.exp * 1000 - Date.now())); // o token venceu: encerra, o navegador reconecta com um novo
      req.on('close', () => { clearInterval(ping); clearTimeout(expire); clients.get(login)?.delete(res); });
      return undefined;
    }

    // Envio de arquivo: o corpo é o arquivo cru (não JSON); fica em WORKDIR/uploads/ (fora do git) para o Claude ler/usar.
    if (req.method === 'POST' && route === '/upload') {
      if (!uploadRateOk(login)) return json(res, 429, { error: 'Arquivos demais; espere alguns minutos' });
      const len = Number(req.headers['content-length']);
      if (!Number.isFinite(len) || len <= 0) return json(res, 411, { error: 'Empty file or no size' });
      if (len > MAX_UPLOAD) return json(res, 413, { error: `File larger than ${MAX_UPLOAD / 1024 / 1024} MB` });
      const dir = path.join(WORKDIR, 'uploads');
      fs.mkdirSync(dir, { recursive: true });
      const rel = `uploads/${Date.now()}-${safeName(url.searchParams.get('name'))}`, file = path.join(WORKDIR, rel);
      let n = 0, failed = false;
      const out = fs.createWriteStream(file, { flags: 'wx' });
      const fail = (status, msg) => { if (failed) return; failed = true; out.destroy(); fs.rm(file, { force: true }, () => {}); if (!res.headersSent) json(res, status, { error: msg }); };
      req.on('data', (c) => { n += c.length; if (n > MAX_UPLOAD) { fail(413, 'File too large'); req.destroy(); } });
      req.on('aborted', () => fail(400, 'Envio interrompido'));
      out.on('error', () => fail(500, 'Could not save the file'));
      out.on('finish', () => { if (!failed) json(res, 200, { ok: true, path: rel, size: n }); });
      req.pipe(out);
      return undefined;
    }

    if (req.method === 'POST' || req.method === 'DELETE') {
      if (req.method === 'POST' && !jsonBody(req)) return json(res, 415, { error: 'Envie JSON' });
      if (req.method === 'POST' && route === '/send') {
        const body = await readJson(req);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > MAX_TEXT) return json(res, 400, { error: `Empty message or longer than ${MAX_TEXT} characters` });
        if (MCP_URL && !user.scope) return json(res, 400, { error: 'Choose a server (token without a server)' });
        if (statusOf(login).state !== 'idle') return json(res, 409, { error: 'You already have a request in progress' });
        if (!rateOk(login)) return json(res, 429, { error: 'Too many requests; wait a few minutes' });
        addMessage(login, 'user', text);
        queue.push({ id: crypto.randomUUID(), login, text, scope: user.scope, token: user.token });
        broadcastStatus();
        pump();
        return json(res, 202, { ok: true });
      }
      if ((req.method === 'POST' && route === '/stop') || (req.method === 'DELETE' && route === '/run')) {
        if (current?.login === login) { current.stopped = true; kill(current); }
        else { const i = queue.findIndex((j) => j.login === login); if (i >= 0) { queue.splice(i, 1); addMessage(login, 'note', '⏹ Request canceled.'); broadcastStatus(); } }
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && route === '/reset') {
        if (statusOf(login).state !== 'idle') return json(res, 409, { error: 'Wait for the request to finish (or stop it) before starting over' });
        q.clear.run(login); q.delSession.run(login);
        emit(login, 'state', { login, messages: [], live: '', status: statusOf(login) });
        return json(res, 200, { ok: true });
      }
    }
    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('erro:', err);
    if (!res.headersSent) json(res, 400, { error: err.message });
    return undefined;
  }
});
if (!fs.existsSync(WORKDIR)) { console.error(`A pasta de trabalho ${WORKDIR} não existe (monte o projeto nela).`); process.exit(1); }
server.requestTimeout = 0; // o SSE fica aberto
server.listen(PORT, () => console.log(`claude-interceptor na porta ${PORT} · pasta ${WORKDIR} · permitidos: ${ALLOWED.size ? [...ALLOWED].join(', ') : '(ninguém: defina ALLOWED_EMAILS)'} · JWT ${JWT_SECRET.length >= 32 ? 'ok' : 'DESLIGADO (defina CLAUDE_JWT_SECRET com 32+ caracteres)'}`));
process.on('SIGTERM', () => { if (current) kill(current); process.exit(0); });
