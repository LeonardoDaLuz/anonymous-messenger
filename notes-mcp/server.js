// Servidor MCP (HTTP, sem estado) que dá a uma IA acesso às notas .md de UM servidor do Anonymous Messenger: leitura direto nos arquivos
// (grep, read, list) e escrita (create/write/append/edit/move/delete) pelo BACKEND, com o mesmo JWT: cadeado, validação, aviso em tempo real
// e histórico da versão anterior valem também para a IA.
// Qual servidor vale vem do JWT (claim notes_server) que o backend emite só para quem é membro desse servidor e que o claude-interceptor
// repassa neste cabeçalho: a IA não escolhe nem enxerga o servidor. Não há caminho de arquivo livre: tudo é resolvido dentro de
// NOTES_ROOT/<servidor> e nada fora disso é lido. Ferramentas: grep (ripgrep), read (por linhas) e list. Só a rede interna do docker alcança este serviço.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';

const env = process.env;
const PORT = Number(env.PORT) || 7000;
const JWT_SECRET = env.CLAUDE_JWT_SECRET || '';
const BASE = path.resolve(env.NOTES_ROOT || '/notes');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_OUT = 150_000; // bytes devolvidos por chamada
const MAX_LINES_READ = 2000;
const TIMEOUT_MS = 15_000;
if (JWT_SECRET.length < 32) { console.error('Defina CLAUDE_JWT_SECRET (o mesmo do backend, mín. 32 caracteres).'); process.exit(1); }

const BACKEND_URL = (env.BACKEND_URL || 'http://backend:3000').replace(/\/$/, '');
const als = new AsyncLocalStorage(); // { root, sid, token }: servidor da requisição atual e o JWT dela
const ROOT_OF = () => als.getStore().root;
const realRoot = () => fs.realpathSync(ROOT_OF());

// caminho relativo pedido pela IA -> caminho real dentro de ROOT (ou null)
function safe(relPath) {
  if (typeof relPath !== 'string' || relPath.length > 600 || relPath.includes('\0')) return null;
  const ROOT = ROOT_OF();
  const p = path.resolve(ROOT, relPath.replace(/^\/+/, ''));
  if (p !== ROOT && !p.startsWith(`${ROOT}${path.sep}`)) return null;
  try {
    const real = fs.realpathSync(p), root = realRoot();
    if (real !== root && !real.startsWith(`${root}${path.sep}`)) return null; // link simbólico para fora
    return real;
  } catch { return null; }
}
const rel = (p) => path.relative(realRoot(), p).split(path.sep).join('/');
const cap = (s) => (Buffer.byteLength(s) > MAX_OUT ? `${Buffer.from(s).subarray(0, MAX_OUT).toString('utf8')}\n… (cortado: refine a busca)` : s);

function runRg(args) {
  return new Promise((resolve) => {
    const child = spawn('rg', args, { cwd: realRoot(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', killed = false, size = 0;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { size += d.length; if (size <= MAX_OUT * 2) out += d; else child.kill('SIGKILL'); });
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('close', (code) => { clearTimeout(timer); resolve({ out, err, code, killed }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ out: '', err: e.message, code: 2, killed }); });
  });
}

const TOOLS = [
  {
    name: 'grep',
    description: 'Pesquisa por regex (ripgrep) nas notas .md do servidor. Devolve arquivo:linha:texto. Use output_mode "files" para só listar os arquivos que casam, "count" para contar por arquivo.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Expressão regular (sintaxe Rust regex / ripgrep)' },
        ignore_case: { type: 'boolean', description: 'Ignorar maiúsculas/minúsculas (padrão: true)' },
        context: { type: 'integer', description: 'Linhas de contexto antes e depois de cada resultado (0 a 20)' },
        before: { type: 'integer', description: 'Linhas antes (0 a 20)' },
        after: { type: 'integer', description: 'Linhas depois (0 a 20)' },
        output_mode: { type: 'string', enum: ['content', 'files', 'count'], description: 'content (padrão), files ou count' },
        glob: { type: 'string', description: 'Filtro de arquivos, ex.: "Projeto/**/*.md"' },
        path: { type: 'string', description: 'Pasta ou arquivo (relativo) onde pesquisar; padrão: tudo' },
        multiline: { type: 'boolean', description: 'Permite o padrão atravessar linhas' },
        fixed: { type: 'boolean', description: 'Tratar o padrão como texto literal, não regex' },
        head_limit: { type: 'integer', description: 'Máximo de linhas de resultado (padrão 200)' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'read',
    description: 'Lê uma nota (ou arquivo de texto) por linhas, com números de linha. Padrão: primeiras 500 linhas.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Caminho relativo, como aparece no grep (com ou sem .md)' },
        offset: { type: 'integer', description: 'Linha inicial (1 = primeira)' },
        limit: { type: 'integer', description: `Quantidade de linhas (máx. ${MAX_LINES_READ})` },
      },
      required: ['path'],
    },
  },
  {
    name: 'list',
    description: 'Lista arquivos e pastas (com tamanho) de uma pasta das notas. Sem argumento lista a raiz. recursive=true mostra tudo abaixo (até 500 itens).',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, recursive: { type: 'boolean' } } },
  },
  {
    name: 'tree',
    description: 'Mostra a hierarquia das notas (títulos indentados, com o id de cada uma). Use antes de criar ou mover notas para escolher a pasta/nota-pai mais adequada. O id é o caminho sem .md e é o que as ferramentas de escrita pedem.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_note',
    description: 'Cria uma nota (arquivo .md). parent = id da nota ou pasta onde ela fica dentro (omita para a raiz). content em markdown (# títulos, listas, - [ ] tarefas, tabelas...). Devolve o id criado. Escolha o parent após olhar a tree e pesquisar notas do mesmo assunto.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' }, parent: { type: 'string' } }, required: ['title'] },
  },
  {
    name: 'write_note',
    description: 'Substitui TODO o conteúdo (markdown) de uma nota existente. Leia a nota antes; para mudanças pequenas prefira edit_note ou append_note.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, content: { type: 'string' } }, required: ['id', 'content'] },
  },
  {
    name: 'append_note',
    description: 'Acrescenta texto markdown no fim de uma nota existente.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] },
  },
  {
    name: 'edit_note',
    description: 'Troca um trecho exato (old) por outro (new) numa nota. Falha se old não existir ou aparecer mais de uma vez (a menos que replace_all=true).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['id', 'old', 'new'] },
  },
  {
    name: 'move_note',
    description: 'Move e/ou renomeia uma nota (a pasta dos filhos vai junto). parent = id da nova nota/pasta-pai, ou null para a raiz; omita para não mover. title = novo título (omita para não renomear). Devolve o novo id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, parent: { type: ['string', 'null'] }, title: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'delete_note',
    description: 'Apaga uma nota e tudo que está dentro dela (as filhas). Use só quando a pessoa pedir explicitamente. A versão anterior fica guardada no histórico do servidor.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
];

// Instruções do servidor: notas CLAUDE.md / AGENTS.md na raiz. Valem sempre para a IA (vão no `instructions` do MCP e na ferramenta `instructions`).
TOOLS.unshift({
  name: 'instructions',
  description: 'READ FIRST, at the start of every request: returns the server rules written in the CLAUDE.md / AGENTS.md notes at the root. They are mandatory: follow them in everything you do (how to answer, where to write notes, formats, tone).',
  inputSchema: { type: 'object', properties: {} },
});
const INSTR_FILE = /^(claude|agents)( [0-9a-f]{32})?\.md$/i;
async function loadInstructions() {
  let temp = false;
  try { temp = !!(await backend('GET', '/mode')).temp; } catch {}
  const parts = [];
  if (!temp && fs.existsSync(ROOT_OF())) {
    const root = realRoot();
    const names = fs.readdirSync(root).filter((n) => INSTR_FILE.test(n)).sort((a, b) => a.localeCompare(b));
    for (const n of names) {
      const p = path.join(root, n);
      if (fs.lstatSync(p).isFile()) parts.push(`# ${n}\n${fs.readFileSync(p, 'utf8')}`);
    }
  } else {
    try {
      const nodes = await backend('GET', '');
      for (const n of nodes.filter((x) => !x.parent && !x.folder && /^(claude|agents)$/i.test(x.title))) parts.push(`# ${n.title}.md\n${await getMd(n.id)}`);
    } catch {}
  }
  return parts.join('\n\n').slice(0, 40_000);
}

const int = (v, d, lo, hi) => { const n = Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d; return Math.min(hi, Math.max(lo, n)); };

// ---------- escrita: tudo passa pelo backend ----------
const noteId = (v) => { const id = String(v ?? '').trim().replace(/^\/+/, '').replace(/\.md$/i, ''); if (!id) throw new Error('id da nota vazio'); return id; };
async function backend(method, p, body) {
  const { sid, token } = als.getStore();
  const res = await fetch(`${BACKEND_URL}/api/tars/servers/${sid}/docs${p}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `erro ${res.status} do servidor`);
  return json;
}
const getMd = async (id) => (await backend('GET', `/file?id=${encodeURIComponent(id)}`)).md;
async function writeTool(name, a) {
  if (name === 'tree') {
    const nodes = await backend('GET', '');
    const kids = new Map();
    for (const n of nodes) { const k = n.parent ?? ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(n); }
    const out = [];
    const rec = (parent, depth) => { for (const n of kids.get(parent) ?? []) { if (out.length >= 1500) return; out.push(`${'  '.repeat(depth)}- ${n.folder ? '📁 ' : ''}${n.title}  [id: ${n.id}]${n.locked ? ' 🔒' : ''}`); rec(n.id, depth + 1); } };
    rec('', 0);
    return cap(out.join('\n') || '(nenhuma nota ainda)');
  }
  if (name === 'create_note') {
    if (typeof a.title !== 'string' || !a.title.trim()) throw new Error('title obrigatório');
    const parent = a.parent ? noteId(a.parent) : null;
    const r = await backend('POST', '', { parent, title: a.title, md: typeof a.content === 'string' ? a.content : '' });
    return `Nota criada: ${r.id}`;
  }
  if (name === 'write_note') {
    const id = noteId(a.id);
    if (typeof a.content !== 'string') throw new Error('content obrigatório');
    await backend('PUT', '/file', { id, md: a.content });
    return `Nota ${id} atualizada.`;
  }
  if (name === 'append_note') {
    const id = noteId(a.id);
    if (typeof a.text !== 'string' || !a.text) throw new Error('text obrigatório');
    const cur = await getMd(id);
    await backend('PUT', '/file', { id, md: `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${a.text}${a.text.endsWith('\n') ? '' : '\n'}` });
    return `Texto acrescentado em ${id}.`;
  }
  if (name === 'edit_note') {
    const id = noteId(a.id);
    if (typeof a.old !== 'string' || !a.old || typeof a.new !== 'string') throw new Error('old e new obrigatórios');
    const cur = await getMd(id), n = cur.split(a.old).length - 1;
    if (n === 0) throw new Error('o trecho old não foi encontrado (leia a nota de novo e copie o texto exato)');
    if (n > 1 && !a.replace_all) throw new Error(`o trecho old aparece ${n} vezes; dê mais contexto ou use replace_all`);
    await backend('PUT', '/file', { id, md: a.replace_all ? cur.split(a.old).join(a.new) : cur.replace(a.old, () => a.new) });
    return `Nota ${id} editada (${a.replace_all ? n : 1} trecho(s)).`;
  }
  if (name === 'move_note') {
    const id = noteId(a.id), body = { id };
    if (a.parent !== undefined) body.parent = a.parent === null || a.parent === '' ? null : noteId(a.parent);
    if (a.title !== undefined) body.title = a.title;
    if (body.parent === undefined && body.title === undefined) throw new Error('informe parent e/ou title');
    const r = await backend('PATCH', '', body);
    return `Nota movida/renomeada: ${r.id}`;
  }
  if (name === 'delete_note') {
    const id = noteId(a.id);
    await backend('DELETE', `?id=${encodeURIComponent(id)}`);
    return `Nota ${id} apagada (a versão anterior ficou no histórico).`;
  }
  throw new Error('ferramenta desconhecida');
}

// leitura via backend (notas temporárias): grep roda no backend (ripgrep), read lê a nota, list mostra a hierarquia
async function viaBackend(name, a) {
  if (name === 'read') {
    const id = noteId(a.path), md = await getMd(id), lines = md.split('\n');
    const off = int(a.offset, 1, 1, Math.max(1, lines.length)), lim = int(a.limit, 500, 1, MAX_LINES_READ);
    return cap(`${id} — lines ${off}-${Math.min(lines.length, off - 1 + lim)} of ${lines.length}\n${lines.slice(off - 1, off - 1 + lim).map((l, i) => `${off + i}\t${l}`).join('\n')}`);
  }
  if (name === 'list') {
    const nodes = await backend('GET', ''), parent = a.path ? noteId(a.path) : null;
    const under = (n) => { for (let p = n.parent; p; p = nodes.find((x) => x.id === p)?.parent) if (p === parent) return true; return false; };
    const out = nodes.filter((n) => (parent === null || under(n))).map((n) => `${n.folder ? '📁 ' : ''}${n.id}${n.folder ? '/' : ''}`);
    return cap(out.join('\n') || '(empty)');
  }
  // grep completo (regex, contexto, glob...) feito pelo backend com ripgrep, igual ao do volume
  const r = await backend('POST', '/grep', a);
  return cap(r.text ?? 'No results.');
}

async function callTool(name, a = {}) {
  if (name === 'grep') {
    if (typeof a.pattern !== 'string' || !a.pattern || a.pattern.length > 500) throw new Error('pattern inválido');
    const target = a.path ? safe(a.path) : realRoot();
    if (!target) throw new Error('path fora das notas ou inexistente');
    const mode = a.output_mode ?? 'content';
    const args = ['--no-config', '--no-follow', '--color', 'never', '--max-filesize', '5M', '--max-columns', '400', '--max-columns-preview', '-g', '!.*'];
    if (a.ignore_case !== false) args.push('-i');
    if (a.multiline) args.push('-U', '--multiline-dotall');
    if (a.fixed) args.push('-F');
    if (typeof a.glob === 'string' && a.glob && a.glob.length < 200 && !/[\0\n]/.test(a.glob) && !a.glob.includes('..')) args.push('-g', a.glob);
    if (mode === 'files') args.push('-l');
    else if (mode === 'count') args.push('-c');
    else {
      args.push('-n', '--no-heading', '--with-filename');
      const c = int(a.context, 0, 0, 20), b = int(a.before, c, 0, 20), f = int(a.after, c, 0, 20);
      if (b) args.push('-B', String(b));
      if (f) args.push('-A', String(f));
    }
    args.push('-e', a.pattern, '--', path.relative(realRoot(), target) || '.');
    const r = await runRg(args);
    if (r.code === 2 && !r.out) throw new Error(r.err.trim().split('\n')[0] || 'erro na busca');
    const lines = r.out.split('\n').filter(Boolean).map((l) => (l.startsWith('./') ? l.slice(2) : l));
    const lim = int(a.head_limit, 200, 1, 2000);
    const text = lines.slice(0, lim).join('\n') + (lines.length > lim ? `\n… (${lines.length - lim} linhas a mais; use head_limit ou refine)` : '');
    return cap(text || 'Nenhum resultado.') + (r.killed ? '\n(busca interrompida por tempo)' : '');
  }
  if (name === 'read') {
    let p = safe(a.path);
    if ((!p || !fs.statSync(p).isFile()) && typeof a.path === 'string') p = safe(`${a.path}.md`); // "Pai" = Pai.md
    if (!p || !fs.statSync(p).isFile()) throw new Error('arquivo não encontrado');
    if (fs.statSync(p).size > 64 * 1024 * 1024) throw new Error('file too large');
    const buf = fs.readFileSync(p);
    if (buf.subarray(0, 4000).includes(0)) throw new Error('arquivo binário');
    const lines = buf.toString('utf8').split('\n');
    const off = int(a.offset, 1, 1, Math.max(1, lines.length)), lim = int(a.limit, 500, 1, MAX_LINES_READ);
    const slice = lines.slice(off - 1, off - 1 + lim).map((l, i) => `${off + i}\t${l}`).join('\n');
    return cap(`${rel(p)} — linhas ${off}-${Math.min(lines.length, off - 1 + lim)} de ${lines.length}\n${slice}`);
  }
  if (name === 'list') {
    const dir = a.path ? safe(a.path) : realRoot();
    if (!dir || !fs.statSync(dir).isDirectory()) throw new Error('pasta não encontrada');
    const out = [];
    const walk = (d, depth) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name, 'pt-BR', { numeric: true }))) {
        if (e.name.startsWith('.') || e.isSymbolicLink() || out.length >= 500) continue;
        const full = path.join(d, e.name);
        if (e.isDirectory()) { out.push(`${rel(full)}/`); if (a.recursive && depth < 8) walk(full, depth + 1); }
        else if (e.isFile()) out.push(`${rel(full)}\t${fs.statSync(full).size} B`);
      }
    };
    walk(dir, 0);
    return cap(out.join('\n') || '(vazio)') + (out.length >= 500 ? '\n… (lista cortada em 500 itens)' : '');
  }
  if (name === 'instructions') return (await loadInstructions()) || 'There is no CLAUDE.md or AGENTS.md note at the root of this server: use the default behavior.';
  if (['tree', 'create_note', 'write_note', 'append_note', 'edit_note', 'move_note', 'delete_note'].includes(name)) return writeTool(name, a);
  throw new Error(`ferramenta desconhecida: ${name}`);
}

// ---------- MCP (JSON-RPC sobre HTTP, uma resposta JSON por chamada) ----------
async function handle(msg) {
  const { id, method, params } = msg ?? {};
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') {
    const ins = await loadInstructions().catch(() => '');
    return ok({ protocolVersion: params?.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'notas', version: '1.0.0' }, instructions: 'Pesquisa somente-leitura nas notas (.md) de um servidor do Anonymous Messenger: use grep para achar, read para ler trechos e list para ver a estrutura. Nomes de arquivo podem ter um hash do Notion no fim; ele não faz parte do título.' + (ins ? `\n\nThis server has instruction notes (CLAUDE.md / AGENTS.md). They are MANDATORY: follow them in everything you do, with priority over your defaults. If the text below is cut, call the \`instructions\` tool.\n\n${ins.slice(0, 6000)}` : '') });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    // sem pasta no volume: o servidor pode usar notas temporárias (ficam no container do backend); então a leitura passa pelo backend
    let useBackend = false;
    if (['grep', 'read', 'list'].includes(params?.name)) {
      try { useBackend = !!(await backend('GET', '/mode')).temp; } catch { useBackend = false; } // servidor com notas temporárias: o volume não tem os arquivos
    }
    if (['grep', 'read', 'list'].includes(params?.name) && (useBackend || !fs.existsSync(ROOT_OF()))) {
      try { return ok({ content: [{ type: 'text', text: await viaBackend(params.name, params.arguments ?? {}) }] }); } catch (err) { return ok({ isError: true, content: [{ type: 'text', text: `Erro: ${err.message}` }] }); }
    }
    if (!['create_note', 'tree', 'instructions'].includes(params?.name) && !fs.existsSync(ROOT_OF())) return ok({ content: [{ type: 'text', text: 'This server has no notes yet.' }] });
    try { return ok({ content: [{ type: 'text', text: await callTool(params?.name, params?.arguments) }] }); } catch (err) { return ok({ isError: true, content: [{ type: 'text', text: `Erro: ${err.message}` }] }); }
  }
  if (id === undefined) return null; // notificação
  return fail(-32601, 'método não suportado');
}

// confere o JWT (HS256) emitido pelo backend e devolve o servidor das notas, ou null
function serverOf(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString()); } catch { return null; }
  if (header?.alg !== 'HS256') return null;
  const want = crypto.createHmac('sha256', JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest(), got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload?.iss !== 'anonymous-messenger' || payload.aud !== 'claude-interceptor' || !Number.isFinite(payload.exp) || payload.exp <= now) return null;
  return typeof payload.notes_server === 'string' && UUID_RE.test(payload.notes_server) ? payload.notes_server : null;
}
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200).end('ok'); return; }
  const auth = req.headers.authorization ?? '';
  const sid = auth.startsWith('Bearer ') ? serverOf(auth.slice(7)) : null;
  if (!sid) { res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"não autorizado"}'); return; }
  if (req.url !== '/mcp') { res.writeHead(404).end(); return; }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; } // sem stream SSE nem sessão
  let body = '', over = false;
  req.on('data', (d) => { body += d; if (body.length > 1_000_000) { over = true; req.destroy(); } });
  req.on('end', async () => {
    if (over) return;
    let msg; try { msg = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    try {
      const batch = Array.isArray(msg);
      const root = path.join(BASE, sid);
      const outs = (await als.run({ root, sid, token: auth.slice(7) }, () => Promise.all((batch ? msg : [msg]).map(handle)))).filter(Boolean);
      if (!outs.length) { res.writeHead(202).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(batch ? outs : outs[0]));
    } catch { res.writeHead(500).end(); }
  });
});
server.listen(PORT, () => console.log(`notes-mcp na porta ${PORT} · notas em ${BASE}`));
