import { resolvePath } from './docMd.js';
import { syncClock } from './clock.js';
// A sessão vai em cookie HttpOnly: o JS da página nunca enxerga o token.
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

async function request(method, path, body) {
  const res = await fetch(`${basePath}/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    const err = new Error(json.error || 'Request error');
    err.status = res.status;
    throw err;
  }
  return json;
}

const enc = encodeURIComponent;

// Uma parte do arquivo cifrado (corpo binário). Repete em falhas de rede/servidor: o servidor descarta o
// que sobrou de uma tentativa anterior (o offset é sempre explícito).
async function putPart(path, blob) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${basePath}/api${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
      if (res.ok) return;
      if (res.status === 401) onUnauthorized();
      const json = await res.json().catch(() => ({}));
      lastErr = new Error(json.error || 'Failed to upload the file');
      if (![400, 500, 502, 503, 504].includes(res.status)) throw lastErr;
    } catch (err) {
      if (err === lastErr) throw err;
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  throw lastErr;
}

// O áudio vai cru (não JSON) para o backend repassar ao Whisper; ele não é guardado lá.
async function transcribeOnce(blob, level = 'normal') {
  const res = await fetch(`${basePath}/api/transcribe?level=${enc(level)}`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
    signal: AbortSignal.timeout(level === 'maximo' ? 3_620_000 : 1_520_000),
  });
  if (res.status === 401) onUnauthorized();
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || 'Transcription failed'), { status: res.status });
  return json;
}

// Fila: os áudios deste aparelho são transcritos um por vez, na ordem; se o serviço estiver ocupado
// ou falhar, tenta de novo (até 3 vezes) em vez de desistir.
let transcribeQueue = Promise.resolve();
function transcribe(blob, level = 'normal') {
  const job = transcribeQueue.then(async () => {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await transcribeOnce(blob, level);
      } catch (err) {
        lastErr = err;
        if (err.status && ![502, 503].includes(err.status)) break; // erro definitivo (áudio inválido, sem login...)
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    throw lastErr;
  });
  transcribeQueue = job.catch(() => {});
  return job;
}

const gifMediaUrl = (u) => `${basePath}/api/gifs/media?u=${enc(u)}`;

export const api = {
  gifMediaUrl,
  gifs: (q, page) => request('GET', `/gifs?q=${enc(q)}&page=${page}`),
  gifBlob: async (u) => {
    const res = await fetch(gifMediaUrl(u));
    if (!res.ok) throw new Error('Could not download the GIF');
    return res.blob();
  },
  transcribe,
  me: async () => { const t0 = Date.now(); const r = await request('GET', '/me'); syncClock(r.now, t0, Date.now()); return r; },
  avatars: () => request('GET', '/avatars'),
  avatarUrl: (login, v) => `${basePath}/api/avatars/${enc(login)}?v=${v}`,
  serverIconUrl: (sid, v) => `${basePath}/api/servers/${enc(sid)}/icon?v=${v}`,
  setServerIcon: async (sid, blob) => {
    const res = await fetch(`${basePath}/api/servers/${enc(sid)}/icon`, { method: 'PUT', headers: { 'Content-Type': blob.type || 'image/jpeg' }, body: blob });
    if (res.status === 401) onUnauthorized();
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Could not upload the icon');
    return json;
  },
  removeServerIcon: (sid) => request('DELETE', `/servers/${enc(sid)}/icon`),
  removeAvatar: () => request('DELETE', '/avatar'),
  setAvatar: async (blob) => {
    const res = await fetch(`${basePath}/api/avatar`, { method: 'PUT', headers: { 'Content-Type': blob.type || 'image/jpeg' }, body: blob });
    if (res.status === 401) onUnauthorized();
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Could not upload the avatar');
    return json;
  },
  register: (login, email, password) => request('POST', '/register', { login, email, password }),
  confirmEmail: (token) => request('POST', '/confirm-email', { token }),
  resendConfirmation: (email) => request('POST', '/resend-confirmation', { email }),
  forgotPassword: (email) => request('POST', '/forgot-password', { email }),
  resetPassword: (token, password) => request('POST', '/reset-password', { token, password }),
  login: (login, password) => request('POST', '/login', { login, password }),
  invites: () => request('GET', '/invites'),
  createInvite: (label) => request('POST', '/invites', { label }),
  deleteInvite: (id) => request('DELETE', `/invites/${enc(id)}`),
  checkInvite: (token) => request('POST', '/invites/check', { token }),
  redeemInvite: (token) => request('POST', '/invites/redeem', { token }),
  guestRegister: (name, email, password) => request('POST', '/guest/register', { name, email, password }),
  logout: () => request('POST', '/logout'),
  presence: () => request('GET', '/presence'),
  idle: () => request('GET', '/presence/idle'),
  ytdlStart: (url) => request('POST', '/ytdl', { url }), // prepara o download (YouTube, X, Instagram): { id, name, approx }
  ytdlStreamUrl: (id, audio) => `${basePath}/api/ytdl/${enc(id)}/stream${audio ? `?audio=${enc(audio)}` : ''}`, // abrir como download: o arquivo chega enquanto é baixado do site
  ytdlCancel: (id) => request('DELETE', `/ytdl/${enc(id)}`),
  unread: () => request('GET', '/unread'), // [{ friend | server, channel, n }]
  mobile: () => request('GET', '/presence/mobile'), // quem está online só no celular
  busy: () => request('GET', '/presence/busy'), // quem está com o status "ocupado" (inclui você)
  viewing: () => request('GET', '/presence/viewing'), // quem está com a conversa com você aberta e em foco
  friends: () => request('GET', '/friends'),
  requests: () => request('GET', '/requests'),
  blocks: () => request('GET', '/blocks'),
  addFriend: (email) => request('POST', '/friends', { email }),
  acceptRequest: (login) => request('POST', `/requests/${enc(login)}/accept`),
  rejectRequest: (login) => request('DELETE', `/requests/${enc(login)}`),
  removeFriend: (login) => request('DELETE', `/friends/${enc(login)}`),
  block: (login) => request('POST', `/blocks/${enc(login)}`),
  unblock: (login) => request('DELETE', `/blocks/${enc(login)}`),
  servers: () => request('GET', '/servers'),
  server: (id) => request('GET', `/servers/${enc(id)}`),
  createServer: (name, icon, color) => request('POST', '/servers', { name, icon, color }),
  deleteServer: (id) => request('DELETE', `/servers/${enc(id)}`),
  addServerMemberByLogin: (id, login) => request('POST', `/servers/${enc(id)}/members`, { login }),
  addServerMember: (id, email) => request('POST', `/servers/${enc(id)}/members`, { email }),
  setServerAdmin: (id, login, admin) => request('PUT', `/servers/${enc(id)}/admins/${enc(login)}`, { admin }),
  removeServerMember: (id, login) => request('DELETE', `/servers/${enc(id)}/members/${enc(login)}`),
  notes: (sid) => request('GET', `/servers/${enc(sid)}/notes`),
  note: (sid, id) => request('GET', `/servers/${enc(sid)}/notes/${enc(id)}`),
  createNote: (sid, parent, head, body, extra = {}) => request('POST', `/servers/${enc(sid)}/notes`, { parent, head, body, ...extra }),
  saveNote: (sid, id, head, body) => request('PUT', `/servers/${enc(sid)}/notes/${enc(id)}`, { head, body }),
  moveNote: (sid, id, parent, pos, col) => request('PATCH', `/servers/${enc(sid)}/notes/${enc(id)}`, { parent, pos, ...(col && { col }) }),
  deleteNote: (sid, id) => request('DELETE', `/servers/${enc(sid)}/notes/${enc(id)}`),
  // notas de texto = arquivos .md no servidor (id = caminho sem .md)
  docs: (sid) => request('GET', `/servers/${enc(sid)}/docs`),
  doc: (sid, id) => request('GET', `/servers/${enc(sid)}/docs/file?id=${enc(id)}`),
  createDoc: (sid, parent, title = '') => request('POST', `/servers/${enc(sid)}/docs`, { parent, title }),
  saveDoc: (sid, id, md) => request('PUT', `/servers/${enc(sid)}/docs/file`, { id, md }),
  moveDoc: (sid, id, patch) => request('PATCH', `/servers/${enc(sid)}/docs`, { id, ...patch }),
  deleteDoc: (sid, id) => request('DELETE', `/servers/${enc(sid)}/docs?id=${enc(id)}`),
  lockDoc: (sid, id, locked) => request('POST', `/servers/${enc(sid)}/docs/lock`, { id, locked }),
  searchDocs: (sid, q) => request('GET', `/servers/${enc(sid)}/docs/search?q=${enc(q)}`),
  muteChannel: (sid, id, muted) => request('PUT', `/servers/${enc(sid)}/channels/${enc(id)}/mute`, { muted }),
  setTempNotes: (sid, enabled) => request('PUT', `/servers/${enc(sid)}/temp-notes`, { enabled }),
  docsZipUrl: (sid) => `${basePath}/api/servers/${enc(sid)}/docs/zip`,
  uploadDocsZip: async (sid, file) => {
    const res = await fetch(`${basePath}/api/servers/${enc(sid)}/docs/zip`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'Could not import the zip');
    return j;
  },
  // src relativo à pasta da nota (ou o antigo assets/…)
  docAssetUrl: (sid, noteId, src) => {
    const s = String(src);
    if (/^\/?assets\//.test(s)) return `${basePath}/api/servers/${enc(sid)}/docs/asset/${enc(s.replace(/^\/?assets\//, ''))}`;
    if (!s.includes('/')) return `${basePath}/api/servers/${enc(sid)}/docs/media?path=${enc(`${noteId}/${s}`)}`; // só o nome do arquivo: está na pasta com o nome da nota
    return `${basePath}/api/servers/${enc(sid)}/docs/media?path=${enc(resolvePath(noteId.includes('/') ? noteId.slice(0, noteId.lastIndexOf('/')) : '', s))}`;
  },
  uploadDocAsset: (sid, id, file, onProgress, name) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${basePath}/api/servers/${enc(sid)}/docs/asset?id=${enc(id)}&name=${enc(name ?? file.name ?? '')}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onerror = () => reject(new Error('Network error while uploading'));
    xhr.onload = () => {
      let j = {}; try { j = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(j); else reject(new Error(j.error || 'Could not upload'));
    };
    xhr.send(file);
  }),
  noteViewers: (sid) => request('GET', `/servers/${enc(sid)}/note-viewers`),
  lockNote: (sid, id, locked) => request('POST', `/servers/${enc(sid)}/notes/${enc(id)}/lock`, { locked }),
  linkNoteFile: (sid, id, fid) => request('POST', `/servers/${enc(sid)}/notes/${enc(id)}/files`, { fid }),
  readingGet: (fid) => request('GET', `/reading/${enc(fid)}`), // ponto de leitura do EPUB: { chapter, frac, ts } ou {}
  readingPut: (fid, pos, keepalive = false) => fetch(`${basePath}/api/reading/${enc(fid)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pos), keepalive }).then((r) => { if (!r.ok) throw new Error('Could not save the reading position'); }),
  claudeQueue: () => request('GET', '/claude/queue'), // fila de pedidos do chat do Claude (guardada no servidor)
  saveClaudeQueue: (items, paused) => request('PUT', '/claude/queue', { items, paused }),
  claudeToken: (server) => request('POST', '/claude/token', server ? { server } : undefined), // JWT de 10 min para falar com o claude-interceptor
  chessGames: () => request('GET', '/chess/games'),
  chessInvite: (login, game = 'chess') => request('POST', `/chess/invite/${enc(login)}`, { game }), // game: chess | checkers
  chessAnswer: (id, action) => request('POST', `/chess/games/${enc(id)}/${action}`), // accept | decline | cancel | resign
  chessKo: (id, loser) => request('POST', `/chess/games/${enc(id)}/resign`, { ko: true, loser }), // luta: informa quem perdeu por nocaute
  chessMove: (id, move) => request('POST', `/chess/games/${enc(id)}/move`, { move }),
  chessDraw: (id, action) => request('POST', `/chess/games/${enc(id)}/draw`, { action }), // offer | accept | decline
  liveSignal: (body) => request('POST', '/live', body), // { to, server?, type, id, vid?, data? }
  callSignal: (friend, type, data) => request('POST', `/call/${enc(friend)}`, { type, data }),
  p2pSignal: (friend, body) => request('POST', `/p2p/${enc(friend)}`, body),
  pushKey: () => request('GET', '/push/key'),
  pushSubscribe: (sub) => request('POST', '/push/subscribe', sub),
  pushUnsubscribe: (endpoint) => request('POST', '/push/unsubscribe', { endpoint }),
};

// Canais e mensagens de uma conversa: de um amigo ({ friend }) ou de um servidor ({ server }).
export function convApi(target) {
  const msgs = target.server ? `/servers/${enc(target.server)}/messages` : `/messages/${enc(target.friend)}`;
  const chans = target.server ? `/servers/${enc(target.server)}/channels` : `/channels/${enc(target.friend)}`;
  const bg = target.server ? `/servers/${enc(target.server)}/background` : `/background/${enc(target.friend)}`;
  const files = target.server ? `/servers/${enc(target.server)}/files` : `/files/${enc(target.friend)}`;
  return {
    fileUrl: (fid) => `${basePath}/api${files}/${enc(fid)}`,
    putFilePart: (fid, channel, offset, final, blob) =>
      putPart(`${files}/${enc(fid)}?channel=${enc(channel)}&offset=${offset}&final=${final ? 1 : 0}`, blob),
    channels: () => request('GET', chans),
    createChannel: (name) => request('POST', chans, { name }),
    deleteChannel: (id) => request('DELETE', `${chans}/${enc(id)}`),
    messages: (channel, before) => request('GET', `${msgs}?channel=${enc(channel)}${before ? `&before=${before}` : ''}`),
    markRead: (channel, seq) => request('POST', `${msgs}/read`, { channel, seq }),
    typing: (channel, state) => request('POST', `${msgs}/typing`, { channel, state }),
    clearMessages: (channel) => request('DELETE', `${msgs}?channel=${enc(channel)}`),
    react: (id, emoji) => request('POST', `${msgs}/${enc(id)}/reactions`, { emoji }),
    editMessage: (id, data, edited) => request('PATCH', `${msgs}/${enc(id)}`, { data, edited }),
    background: () => request('GET', bg),
    setBackground: (data) => request('PUT', bg, { data }),
    clearBackground: () => request('DELETE', bg),
    deleteMessage: (id) => request('DELETE', `${msgs}/${enc(id)}`),
    send: (channel, data, file, ids) => request('POST', msgs, { channel, data, ...(file && { file }), ...(ids || {}) }), // ids: { cid, cts } (envio idempotente, vide outbox.js)
  };
}
