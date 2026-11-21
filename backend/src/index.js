import express from 'express';
import helmet from 'helmet';
import { createServer } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import webpush from 'web-push';
import { sendMail } from './mail.js';
import { replay, legalMoves, legalMap, findMove, applyMove, outcome, toFen, inCheck, sqName } from './chess.js';
import * as ck from './checkers.js';

const scrypt = promisify(crypto.scrypt);

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || './app.db';
const MAX_USERS = Number(process.env.MAX_USERS) || 10000;
const MIN_PASSWORD = 6;
const PUBLIC_URL = (process.env.PUBLIC_URL || 'http://localhost:5173').replace(/\/$/, ''); // base dos links enviados por e-mail
const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const MAX_FRIENDS = 500;
const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // o link do convite vale 1 mês
const MAX_ACTIVE_INVITES = 20;
const MAX_INVITE_LABEL = 40;
const MAX_PENDING_REQUESTS = 100; // pedidos recebidos simultâneos por usuário
const MAX_SOCKETS_PER_USER = 10;
const MAX_CIPHERTEXT = 16 * 1024 * 1024; // texto, imagem pequena ou áudio (base64 + AES-GCM + base64); vídeos/GIFs grandes vão como arquivo
// Arquivos (vídeo/GIF): cifrados no navegador em blocos de 1 MiB (iv 12 B + tag 16 B por bloco) e guardados em disco.
const FILES_DIR = process.env.FILES_DIR || path.join(path.dirname(DB_PATH), 'files');
const FILE_CHUNK = 1024 * 1024;
const GCM_OVERHEAD = 28;
const MAX_FILE_PLAIN = 2 * 1024 * 1024 * 1024;
const MAX_FILE_STORED = MAX_FILE_PLAIN + Math.ceil(MAX_FILE_PLAIN / FILE_CHUNK) * GCM_OVERHEAD;
const MAX_PART_BYTES = 16 * 1024 * 1024; // cada requisição de upload leva uma parte
const MAX_USER_FILE_BYTES = (Number(process.env.FILES_MAX_PER_USER_GB) || 10) * 1024 ** 3;
const MAX_PENDING_FILES = 5; // enviados e ainda não anexados a uma mensagem
const PENDING_FILE_TTL_MS = 60 * 60 * 1000;
const CHESS_KEEP_MS = 24 * 60 * 60 * 1000;
const CHESS_STALE_MS = 14 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
fs.mkdirSync(FILES_DIR, { recursive: true });
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = 'sid';
const TRANSCRIBER_URL = process.env.TRANSCRIBER_URL || ''; // serviço Whisper interno; vazio = sem transcrição
const KLIPY_KEY = process.env.KLIPY_API_KEY || ''; // busca de GIFs; vazio = recurso desligado
const MAX_GIF_BYTES = 4 * 1024 * 1024;
const MAX_SEND_GIF_BYTES = 2.5 * 1024 * 1024; // cabe no limite de mídia da mensagem (~3 MB) com folga
const MAX_AUDIO_BYTES = 8 * 1024 * 1024; // 20 min de áudio a ~32 kbps ≈ 5 MB
const MAX_CONCURRENT_TRANSCRIPTIONS = 20; // o serviço processa uma por vez; o resto espera na fila

// ---------- usuários, amizades, bloqueios e sessões (SQLite) ----------
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    login TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS friendships (
    user_id INTEGER NOT NULL,
    friend_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id)
  );
  CREATE TABLE IF NOT EXISTS friend_requests (
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id)
  );
  CREATE TABLE IF NOT EXISTS blocks (
    user_id INTEGER NOT NULL,
    blocked_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, blocked_id)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conv TEXT NOT NULL,
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    data TEXT NOT NULL,
    ts INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    conv TEXT NOT NULL,
    name TEXT NOT NULL,
    created_by INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS channels_conv ON channels (conv);
  CREATE TABLE IF NOT EXISTS conv_bg (
    conv TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    by_id INTEGER NOT NULL,
    ts INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reactions (
    message_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );
  CREATE INDEX IF NOT EXISTS reactions_message ON reactions (message_id);
  CREATE TABLE IF NOT EXISTS reads (
    conv TEXT NOT NULL,
    channel TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (conv, channel, user_id)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs (user_id);
  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    owner_id INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS server_members (
    server_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    PRIMARY KEY (server_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS server_members_user ON server_members (user_id);
`);

// Chaves VAPID do Web Push: geradas na primeira execução e guardadas no banco.
const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
const putSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
if (!getSetting.get('vapid_public')) {
  const keys = webpush.generateVAPIDKeys();
  putSetting.run('vapid_public', keys.publicKey);
  putSetting.run('vapid_private', keys.privateKey);
}
const VAPID_PUBLIC = getSetting.get('vapid_public').value;
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', VAPID_PUBLIC, getSetting.get('vapid_private').value);
// Bancos antigos: as mensagens existentes caem no canal padrão.
if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'channel')) {
  db.exec(`ALTER TABLE messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'main'`);
}
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'avatar')) {
  db.exec('ALTER TABLE users ADD COLUMN avatar BLOB');
  db.exec('ALTER TABLE users ADD COLUMN avatar_v INTEGER'); // versão (data do envio) para o navegador renovar o cache
}
if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'edited_at')) {
  db.exec('ALTER TABLE messages ADD COLUMN edited_at INTEGER'); // quando o autor editou o texto (null = nunca)
}
if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'cid')) {
  db.exec('ALTER TABLE messages ADD COLUMN cid TEXT'); // id gerado no navegador: reenviar a mesma mensagem não duplica
  db.exec('ALTER TABLE messages ADD COLUMN cts INTEGER'); // horário de criação medido no navegador: define a ordem de exibição
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_cid ON messages (conv, from_id, cid) WHERE cid IS NOT NULL');
if (!db.prepare('PRAGMA table_info(server_members)').all().some((c) => c.name === 'is_admin')) {
  db.exec('ALTER TABLE server_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0'); // admin: o dono promove membros para ajudar a gerenciar
}
if (!db.prepare('PRAGMA table_info(servers)').all().some((c) => c.name === 'icon_img')) {
  db.exec('ALTER TABLE servers ADD COLUMN icon_img BLOB'); // foto do ícone do servidor (JPEG ou GIF); sem foto usa o emoji/iniciais
  db.exec('ALTER TABLE servers ADD COLUMN icon_v INTEGER'); // versão (data do envio) para o navegador renovar o cache
}
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'email')) {
  db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER'); // null = ainda não confirmou
}
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'guest')) {
  db.exec('ALTER TABLE users ADD COLUMN guest INTEGER NOT NULL DEFAULT 0'); // 1 = convidado provisório, ainda sem cadastro
}
db.exec(`CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  inviter_id INTEGER NOT NULL,
  guest_id INTEGER NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER
)`);
db.exec('CREATE INDEX IF NOT EXISTS invites_inviter ON invites (inviter_id)');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users (email)');
db.exec(`CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  conv TEXT NOT NULL,
  channel TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  complete INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,
  updated_at INTEGER NOT NULL
)`);
// Ponto de leitura de EPUB por usuário e arquivo: capítulo + fração dentro do capítulo (a paginação muda de aparelho
// para aparelho, então não se guarda "página"). Só números e o id do arquivo; nada do conteúdo do livro.
db.exec(`CREATE TABLE IF NOT EXISTS reading_pos (
  user_id INTEGER NOT NULL,
  fid TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  frac REAL NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (user_id, fid)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`);
// Notas do servidor (estilo Notion): árvore de páginas. Título (head) e conteúdo (body) chegam cifrados com a
// chave do servidor; aqui só ficam a hierarquia (parent_id), a ordem entre irmãs (pos) e quem mexeu por último.
db.exec(`CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  parent_id TEXT,
  pos REAL NOT NULL,
  head TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  updated_by INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS notes_server ON notes (server_id)');
// Partidas de xadrez entre amigos. As jogadas ficam em UCI ("e2e4 e7e5 ...") e o servidor valida todas.
db.exec(`CREATE TABLE IF NOT EXISTS chess_games (
  id TEXT PRIMARY KEY,
  white_id INTEGER NOT NULL,
  black_id INTEGER NOT NULL,
  inviter_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  moves TEXT NOT NULL DEFAULT '',
  result TEXT,
  reason TEXT,
  draw_offer INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS chess_white ON chess_games (white_id)');
db.exec('CREATE INDEX IF NOT EXISTS chess_black ON chess_games (black_id)');
try { db.exec("ALTER TABLE chess_games ADD COLUMN game TEXT NOT NULL DEFAULT 'chess'"); } catch {} // 'chess' ou 'checkers' (damas): mesma tabela, brancas = quem joga primeiro
try { db.exec('ALTER TABLE notes ADD COLUMN locked INTEGER NOT NULL DEFAULT 0'); } catch {} // cadeado: só leitura até alguém destravar
// kind: 'note' (página), 'board' (quadro estilo Trello; as colunas ficam no head cifrado) ou 'card' (cartão: filho
// do quadro, col = id da coluna). O conteúdo do cartão é o mesmo editor de blocos da nota.
try { db.exec("ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note'"); } catch {}
try { db.exec('ALTER TABLE notes ADD COLUMN col TEXT'); } catch {}
db.exec('CREATE INDEX IF NOT EXISTS files_conv ON files (conv, channel)');
db.exec('CREATE INDEX IF NOT EXISTS files_message ON files (message_id)');
db.exec('CREATE INDEX IF NOT EXISTS messages_conv_channel_ts ON messages (conv, channel, ts)');

const q = {
  countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
  pushSubsOf: db.prepare('SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ?'),
  countPushSubs: db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?'),
  upsertPushSub: db.prepare(
    `INSERT INTO push_subs (endpoint, user_id, p256dh, auth) VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`
  ),
  dropOldestPushSub: db.prepare(
    'DELETE FROM push_subs WHERE rowid = (SELECT MIN(rowid) FROM push_subs WHERE user_id = ?)'
  ),
  deletePushSub: db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?'),
  deletePushSubAny: db.prepare('DELETE FROM push_subs WHERE endpoint = ?'),
  insertUser: db.prepare('INSERT INTO users (login, email, password_hash) VALUES (?, ?, ?)'),
  userByLogin: db.prepare('SELECT * FROM users WHERE login = ?'),
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  insertEmailToken: db.prepare('INSERT INTO email_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  emailToken: db.prepare('SELECT user_id FROM email_tokens WHERE token_hash = ? AND expires_at > ?'),
  deleteEmailTokensOf: db.prepare('DELETE FROM email_tokens WHERE user_id = ?'),
  verifyEmail: db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?'),
  insertResetToken: db.prepare('INSERT INTO reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  resetToken: db.prepare('SELECT user_id FROM reset_tokens WHERE token_hash = ? AND expires_at > ?'),
  deleteResetTokensOf: db.prepare('DELETE FROM reset_tokens WHERE user_id = ?'),
  purgeResetTokens: db.prepare('DELETE FROM reset_tokens WHERE expires_at <= ?'),
  setPassword: db.prepare('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?'),
  deleteSessionsOfUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  purgeEmailTokens: db.prepare('DELETE FROM email_tokens WHERE expires_at <= ?'),
  // cadastros que nunca confirmaram o e-mail liberam o login/e-mail
  purgeUnverified: db.prepare('DELETE FROM users WHERE email_verified_at IS NULL AND email IS NOT NULL AND guest = 0 AND created_at < ?'),
  insertGuest: db.prepare('INSERT INTO users (login, password_hash, guest) VALUES (?, ?, 1)'),
  upgradeGuest: db.prepare('UPDATE users SET email = ?, password_hash = ?, email_verified_at = NULL WHERE id = ? AND guest = 1'),
  endGuest: db.prepare('UPDATE users SET guest = 0 WHERE id = ?'),
  insertInvite: db.prepare('INSERT INTO invites (id, token_hash, inviter_id, guest_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  inviteByToken: db.prepare('SELECT * FROM invites WHERE token_hash = ? AND expires_at > ?'),
  inviteById: db.prepare('SELECT * FROM invites WHERE id = ? AND inviter_id = ?'),
  invitesOf: db.prepare(
    `SELECT i.id, i.label, i.created_at, i.expires_at, i.last_used_at, u.login, u.guest
     FROM invites i JOIN users u ON u.id = i.guest_id WHERE i.inviter_id = ?1 AND (i.expires_at > ?2 OR u.guest = 0) ORDER BY i.created_at DESC`
  ),
  countActiveInvites: db.prepare('SELECT COUNT(*) AS n FROM invites WHERE inviter_id = ? AND expires_at > ?'),
  touchInvite: db.prepare('UPDATE invites SET last_used_at = ? WHERE id = ?'),
  deleteInvite: db.prepare('DELETE FROM invites WHERE id = ?'),
  deleteInvitesOfGuest: db.prepare('DELETE FROM invites WHERE guest_id = ?'),
  setInviteLabel: db.prepare('UPDATE invites SET label = ? WHERE guest_id = ?'),
  expiredGuests: db.prepare(
    `SELECT u.id, u.login FROM users u WHERE u.guest = 1
     AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.guest_id = u.id AND i.expires_at > ?)`
  ),
  inviterOfGuest: db.prepare('SELECT u.id, u.login FROM invites i JOIN users u ON u.id = i.inviter_id WHERE i.guest_id = ? LIMIT 1'),
  friendIdsOf: db.prepare('SELECT friend_id AS id FROM friendships WHERE user_id = ?'),
  deleteFriendshipsOf: db.prepare('DELETE FROM friendships WHERE user_id = ?1 OR friend_id = ?1'),
  deleteRequestsOf: db.prepare('DELETE FROM friend_requests WHERE from_id = ?1 OR to_id = ?1'),
  deleteBlocksOf: db.prepare('DELETE FROM blocks WHERE user_id = ?1 OR blocked_id = ?1'),
  deletePushSubsOf: db.prepare('DELETE FROM push_subs WHERE user_id = ?'),
  deleteReadsOfUser: db.prepare('DELETE FROM reads WHERE user_id = ?'),
  deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),

  insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  sessionUser: db.prepare(
    `SELECT u.id, u.login, u.guest, u.email, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ),

  addFriend: db.prepare('INSERT OR IGNORE INTO friendships (user_id, friend_id) VALUES (?, ?)'),
  removeFriend: db.prepare(
    'DELETE FROM friendships WHERE (user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1)'
  ),
  friendsOf: db.prepare(
    `SELECT u.login FROM friendships f JOIN users u ON u.id = f.friend_id
     WHERE f.user_id = ? ORDER BY u.login`
  ),
  areFriends: db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?'),
  countFriends: db.prepare('SELECT COUNT(*) AS n FROM friendships WHERE user_id = ?'),

  insertRequest: db.prepare('INSERT OR IGNORE INTO friend_requests (from_id, to_id) VALUES (?, ?)'),
  deleteRequest: db.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?'),
  deleteRequestsBetween: db.prepare(
    'DELETE FROM friend_requests WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)'
  ),
  requestExists: db.prepare('SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?'),
  incomingRequests: db.prepare(
    `SELECT u.login FROM friend_requests r JOIN users u ON u.id = r.from_id
     WHERE r.to_id = ? ORDER BY u.login`
  ),
  countIncoming: db.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE to_id = ?'),

  messageOwner: db.prepare('SELECT channel, from_id, ts FROM messages WHERE id = ? AND conv = ?'),
  updateMessageData: db.prepare('UPDATE messages SET data = ? WHERE id = ?'),
  updateMessageEdited: db.prepare('UPDATE messages SET data = ?, edited_at = ? WHERE id = ?'),
  deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?'),
  deleteReactionsOfMessage: db.prepare('DELETE FROM reactions WHERE message_id = ?'),
  insertMessage: db.prepare(
    'INSERT INTO messages (id, conv, channel, from_id, to_id, data, ts, cid, cts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ),
  messageByCid: db.prepare(
    `SELECT m.rowid AS seq, m.id, m.channel, a.login AS "from", b.login AS "to", m.data, m.ts, COALESCE(m.cts, m.ts) AS cts, m.cid, m.edited_at AS edited
     FROM messages m JOIN users a ON a.id = m.from_id LEFT JOIN users b ON b.id = m.to_id
     WHERE m.conv = ? AND m.from_id = ? AND m.cid = ?`
  ),
  // `seq` (rowid) é a posição da mensagem na conversa: serve de cursor da paginação e de marca de leitura.
  messagesPage: db.prepare(
    `SELECT m.rowid AS seq, m.id, m.channel, a.login AS "from", b.login AS "to", m.data, m.ts, COALESCE(m.cts, m.ts) AS cts, m.cid, m.edited_at AS edited
     FROM messages m JOIN users a ON a.id = m.from_id LEFT JOIN users b ON b.id = m.to_id
     WHERE m.conv = ? AND m.channel = ? AND m.rowid < ? ORDER BY m.rowid DESC LIMIT ?`
  ),
  // mensagens de outras pessoas ainda não lidas (depois da marca de leitura de quem pergunta), por canal
  unreadOf: db.prepare(
    `SELECT m.channel, COUNT(*) AS n FROM messages m
     LEFT JOIN reads r ON r.conv = m.conv AND r.channel = m.channel AND r.user_id = ?
     WHERE m.conv = ? AND m.from_id != ? AND m.rowid > COALESCE(r.seq, 0)
     GROUP BY m.channel`
  ),
  maxSeq: db.prepare('SELECT MAX(rowid) AS n FROM messages WHERE conv = ? AND channel = ?'),
  readOf: db.prepare('SELECT seq FROM reads WHERE conv = ? AND channel = ? AND user_id = ?'),
  upsertRead: db.prepare(
    `INSERT INTO reads (conv, channel, user_id, seq) VALUES (?, ?, ?, ?)
     ON CONFLICT (conv, channel, user_id) DO UPDATE SET seq = MAX(seq, excluded.seq)`
  ),
  deleteReadsConv: db.prepare('DELETE FROM reads WHERE conv = ?'),
  getBg: db.prepare('SELECT data, ts FROM conv_bg WHERE conv = ?'),
  setBg: db.prepare('INSERT INTO conv_bg (conv, data, by_id, ts) VALUES (?, ?, ?, ?) ON CONFLICT (conv) DO UPDATE SET data = excluded.data, by_id = excluded.by_id, ts = excluded.ts'),
  delBg: db.prepare('DELETE FROM conv_bg WHERE conv = ?'),
  deleteReadsChannel: db.prepare('DELETE FROM reads WHERE conv = ? AND channel = ?'),
  deleteReadsOfUser: db.prepare('DELETE FROM reads WHERE conv = ? AND user_id = ?'),
  deleteMessages: db.prepare('DELETE FROM messages WHERE conv = ?'),
  deleteChannelMessages: db.prepare('DELETE FROM messages WHERE conv = ? AND channel = ?'),
  messageChannel: db.prepare('SELECT channel FROM messages WHERE id = ? AND conv = ?'),

  deleteReactionsConv: db.prepare(
    'DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE conv = ?)'
  ),
  deleteReactionsChannel: db.prepare(
    'DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE conv = ? AND channel = ?)'
  ),
  reactionsInRange: db.prepare(
    `SELECT r.message_id, r.emoji, u.login FROM reactions r
     JOIN messages m ON m.id = r.message_id JOIN users u ON u.id = r.user_id
     WHERE m.conv = ? AND m.channel = ? AND m.rowid BETWEEN ? AND ? ORDER BY r.rowid`
  ),
  reactionsOfMessage: db.prepare(
    `SELECT r.message_id, r.emoji, u.login FROM reactions r JOIN users u ON u.id = r.user_id
     WHERE r.message_id = ? ORDER BY r.rowid`
  ),
  hasReaction: db.prepare('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?'),
  insertReaction: db.prepare('INSERT OR IGNORE INTO reactions (message_id, user_id, emoji) VALUES (?, ?, ?)'),
  deleteReaction: db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?'),
  countEmojis: db.prepare('SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE message_id = ?'),

  channelsOf: db.prepare('SELECT id, name FROM channels WHERE conv = ? ORDER BY rowid'),
  channelExists: db.prepare('SELECT 1 FROM channels WHERE id = ? AND conv = ?'),
  channelByName: db.prepare('SELECT 1 FROM channels WHERE conv = ? AND name = ? COLLATE NOCASE'),
  countChannels: db.prepare('SELECT COUNT(*) AS n FROM channels WHERE conv = ?'),
  insertChannel: db.prepare('INSERT INTO channels (id, conv, name, created_by) VALUES (?, ?, ?, ?)'),
  deleteChannel: db.prepare('DELETE FROM channels WHERE id = ? AND conv = ?'),
  deleteChannels: db.prepare('DELETE FROM channels WHERE conv = ?'),

  fileById: db.prepare('SELECT * FROM files WHERE id = ?'),
  insertFile: db.prepare('INSERT INTO files (id, conv, channel, user_id, updated_at) VALUES (?, ?, ?, ?, ?)'),
  setFileProgress: db.prepare('UPDATE files SET size = ?, complete = ?, updated_at = ? WHERE id = ?'),
  deleteFile: db.prepare('DELETE FROM files WHERE id = ?'),
  linkFile: db.prepare('UPDATE files SET message_id = ? WHERE id = ?'),
  pendingFilesOf: db.prepare('SELECT COUNT(*) AS n FROM files WHERE user_id = ? AND message_id IS NULL'),
  fileBytesOf: db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE user_id = ?'),
  staleFiles: db.prepare('SELECT id FROM files WHERE message_id IS NULL AND updated_at < ?'),
  fileIdsOfMessage: db.prepare('SELECT id FROM files WHERE message_id = ?'),
  deleteFilesOfMessage: db.prepare('DELETE FROM files WHERE message_id = ?'),
  fileIdsOfConv: db.prepare('SELECT id FROM files WHERE conv = ?'),
  deleteFilesOfConv: db.prepare('DELETE FROM files WHERE conv = ?'),
  fileIdsOfChannel: db.prepare('SELECT id FROM files WHERE conv = ? AND channel = ?'),
  deleteFilesOfChannel: db.prepare('DELETE FROM files WHERE conv = ? AND channel = ?'),
  userById: db.prepare('SELECT id, login FROM users WHERE id = ?'),
  setAvatar: db.prepare('UPDATE users SET avatar = ?, avatar_v = ? WHERE id = ?'),
  avatarOf: db.prepare('SELECT avatar, avatar_v FROM users WHERE login = ? AND avatar IS NOT NULL'),
  // login -> versão do avatar de quem o usuário enxerga: ele mesmo, os amigos e quem divide um servidor
  avatarVersions: db.prepare(
    `SELECT login, avatar_v AS v FROM users WHERE avatar IS NOT NULL AND (
       id = ?1
       OR id IN (SELECT friend_id FROM friendships WHERE user_id = ?1)
       OR id IN (SELECT b.user_id FROM server_members a JOIN server_members b ON b.server_id = a.server_id WHERE a.user_id = ?1)
     )`
  ),
  insertServer: db.prepare('INSERT INTO servers (id, name, icon, color, owner_id) VALUES (?, ?, ?, ?, ?)'),
  serverById: db.prepare('SELECT * FROM servers WHERE id = ?'),
  memberRole: db.prepare('SELECT is_admin FROM server_members WHERE server_id = ? AND user_id = ?'),
  setAdmin: db.prepare('UPDATE server_members SET is_admin = ? WHERE server_id = ? AND user_id = ?'),
  adminsOf: db.prepare('SELECT u.login FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = ? AND m.is_admin = 1'),
  setServerIcon: db.prepare('UPDATE servers SET icon_img = ?, icon_v = ? WHERE id = ?'),
  deleteServer: db.prepare('DELETE FROM servers WHERE id = ?'),
  notesOf: db.prepare('SELECT n.id, n.parent_id AS parent, n.pos, n.head, n.locked, n.kind, n.col, n.updated_at AS ts, u.login AS by FROM notes n LEFT JOIN users u ON u.id = n.updated_by WHERE n.server_id = ? ORDER BY n.pos'),
  noteById: db.prepare('SELECT n.id, n.parent_id AS parent, n.pos, n.head, n.body, n.locked, n.kind, n.col, n.updated_at AS ts, u.login AS by FROM notes n LEFT JOIN users u ON u.id = n.updated_by WHERE n.id = ? AND n.server_id = ?'),
  noteParent: db.prepare('SELECT parent_id AS parent, locked, kind FROM notes WHERE id = ? AND server_id = ?'),
  lockNote: db.prepare('UPDATE notes SET locked = ?, updated_by = ?, updated_at = ? WHERE id = ? AND server_id = ?'),
  linkNoteFile: db.prepare("UPDATE files SET message_id = ?, channel = 'notes' WHERE id = ? AND conv = ? AND user_id = ? AND complete = 1 AND message_id IS NULL"),
  countNotes: db.prepare('SELECT COUNT(*) AS n FROM notes WHERE server_id = ?'),
  maxNotePos: db.prepare('SELECT MAX(pos) AS p FROM notes WHERE server_id = ? AND parent_id IS ?'),
  insertNote: db.prepare('INSERT INTO notes (id, server_id, parent_id, pos, head, body, created_by, updated_by, updated_at, kind, col) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  updateNoteHead: db.prepare('UPDATE notes SET head = ?, updated_by = ?, updated_at = ? WHERE id = ? AND server_id = ?'),
  updateNote: db.prepare('UPDATE notes SET head = ?, body = ?, updated_by = ?, updated_at = ? WHERE id = ? AND server_id = ?'),
  moveNote: db.prepare('UPDATE notes SET parent_id = ?, pos = ?, col = ? WHERE id = ? AND server_id = ?'),
  childNotes: db.prepare('SELECT id FROM notes WHERE parent_id = ? AND server_id = ?'),
  deleteNote: db.prepare('DELETE FROM notes WHERE id = ? AND server_id = ?'),
  deleteNotesOfServer: db.prepare('DELETE FROM notes WHERE server_id = ?'),
  chessInsert: db.prepare('INSERT INTO chess_games (id, white_id, black_id, inviter_id, status, created_at, updated_at, game) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  chessById: db.prepare('SELECT * FROM chess_games WHERE id = ?'),
  chessOfUser: db.prepare("SELECT * FROM chess_games WHERE (white_id = ? OR black_id = ?) AND (status IN ('invited', 'active') OR updated_at > ?) ORDER BY updated_at DESC LIMIT 30"),
  chessOpenBetween: db.prepare("SELECT id FROM chess_games WHERE status IN ('invited', 'active') AND ((white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?))"),
  chessCountOpen: db.prepare("SELECT COUNT(*) AS n FROM chess_games WHERE status IN ('invited', 'active') AND (white_id = ? OR black_id = ?)"),
  chessSetStatus: db.prepare('UPDATE chess_games SET status = ?, draw_offer = NULL, updated_at = ? WHERE id = ?'),
  chessSetMoves: db.prepare('UPDATE chess_games SET moves = ?, draw_offer = NULL, updated_at = ? WHERE id = ?'),
  chessFinish: db.prepare("UPDATE chess_games SET moves = ?, status = 'finished', result = ?, reason = ?, draw_offer = NULL, updated_at = ? WHERE id = ?"),
  chessSetDrawOffer: db.prepare('UPDATE chess_games SET draw_offer = ?, updated_at = ? WHERE id = ?'),
  chessIdsBetween: db.prepare('SELECT id FROM chess_games WHERE (white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?)'),
  chessDeleteBetween: db.prepare('DELETE FROM chess_games WHERE (white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?)'),
  chessDeleteOfUser: db.prepare('DELETE FROM chess_games WHERE white_id = ? OR black_id = ?'),
  chessPurge: db.prepare("DELETE FROM chess_games WHERE (status NOT IN ('invited', 'active') AND updated_at < ?) OR (status = 'invited' AND updated_at < ?) OR (status = 'active' AND updated_at < ?)"),
  deleteServerMembers: db.prepare('DELETE FROM server_members WHERE server_id = ?'),
  serversOf: db.prepare(
    `SELECT s.id, s.name, s.icon, s.color, s.icon_v AS iconV, m.is_admin AS admin, o.login AS owner
     FROM server_members m JOIN servers s ON s.id = m.server_id JOIN users o ON o.id = s.owner_id
     WHERE m.user_id = ? ORDER BY m.rowid`
  ),
  countServersOf: db.prepare('SELECT COUNT(*) AS n FROM server_members WHERE user_id = ?'),
  countOwnedServers: db.prepare('SELECT COUNT(*) AS n FROM servers WHERE owner_id = ?'),
  isMember: db.prepare('SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?'),
  addMember: db.prepare('INSERT OR IGNORE INTO server_members (server_id, user_id) VALUES (?, ?)'),
  removeMember: db.prepare('DELETE FROM server_members WHERE server_id = ? AND user_id = ?'),
  countMembers: db.prepare('SELECT COUNT(*) AS n FROM server_members WHERE server_id = ?'),
  membersOf: db.prepare(
    `SELECT u.id, u.login FROM server_members m JOIN users u ON u.id = m.user_id
     WHERE m.server_id = ? ORDER BY u.login`
  ),
  // quem divide algum servidor com o usuário (para a presença online)
  coMembersOf: db.prepare(
    `SELECT DISTINCT u.login FROM server_members a
     JOIN server_members b ON b.server_id = a.server_id AND b.user_id != a.user_id
     JOIN users u ON u.id = b.user_id WHERE a.user_id = ?`
  ),

  insertBlock: db.prepare('INSERT OR IGNORE INTO blocks (user_id, blocked_id) VALUES (?, ?)'),
  deleteBlock: db.prepare('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?'),
  isBlocked: db.prepare('SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?'),
  blocksOf: db.prepare(
    `SELECT u.login FROM blocks b JOIN users u ON u.id = b.blocked_id
     WHERE b.user_id = ? ORDER BY u.login`
  ),
};

function tx(fn) {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Verificado quando o login não existe, para que o tempo de resposta não revele quais logins existem.
const DUMMY_HASH = await hashPassword(crypto.randomBytes(16).toString('hex'));

// ---------- sessões (token opaco em cookie HttpOnly; só o hash fica no banco) ----------
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function sessionFrom(cookieHeader) {
  const token = parseCookies(cookieHeader)[COOKIE];
  if (!token) return null;
  const sid = hashToken(token);
  const user = q.sessionUser.get(sid, Date.now());
  return user ? { user, sid } : null;
}

function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('base64url');
  q.insertSession.run(hashToken(token), user.id, Date.now() + SESSION_TTL_MS);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

setInterval(() => {
  q.purgeSessions.run(Date.now());
  q.purgeEmailTokens.run(Date.now());
  q.purgeResetTokens.run(Date.now());
  q.purgeUnverified.run(new Date(Date.now() - CONFIRM_TTL_MS).toISOString().slice(0, 19).replace('T', ' '));
  purgeExpiredGuests();
  const now = Date.now();
  q.chessPurge.run(now - CHESS_KEEP_MS, now - CHESS_KEEP_MS, now - CHESS_STALE_MS); // terminadas e convites velhos: 24 h; partidas paradas: 14 dias
}, 60 * 60 * 1000).unref();

// ---------- mensagens (SQLite; só texto cifrado) ----------
const convKey = (idA, idB) => (idA < idB ? `${idA}:${idB}` : `${idB}:${idA}`);
const serverConv = (serverId) => `s:${serverId}`;

// Cada conversa tem o canal padrão ("main", exibido como #geral) mais os criados pelos dois lados.
const MAIN_CHANNEL = { id: 'main', name: 'geral' };
const MAX_CHANNELS = 20;
const MAX_CHANNEL_NAME = 32;
// Apaga do disco os arquivos cujas linhas acabaram de sair do banco. Roda depois do COMMIT
// (as transações são síncronas); o varredor abaixo recolhe qualquer sobra.
function dropFiles(selectIds, deleteRows, ...args) {
  const ids = selectIds.all(...args).map((r) => r.id);
  deleteRows.run(...args);
  setImmediate(() => { for (const id of ids) fs.unlink(path.join(FILES_DIR, id), () => {}); });
}

function sweepFiles() {
  const stale = q.staleFiles.all(Date.now() - PENDING_FILE_TTL_MS).map((r) => r.id);
  for (const id of stale) {
    q.deleteFile.run(id);
    fs.unlink(path.join(FILES_DIR, id), () => {});
  }
  fs.readdir(FILES_DIR, (err, names) => {
    if (err) return;
    for (const name of names) if (!q.fileById.get(name)) fs.unlink(path.join(FILES_DIR, name), () => {});
  });
}
sweepFiles();
setInterval(sweepFiles, 60 * 60 * 1000).unref();

const wipeConversation = (conv) => {
  tx(() => {
    dropFiles(q.fileIdsOfConv, q.deleteFilesOfConv, conv);
    q.deleteReactionsConv.run(conv);
    q.deleteMessages.run(conv);
    q.deleteChannels.run(conv);
    q.deleteReadsConv.run(conv);
    q.delBg.run(conv);
  });
};
const wipeChannelMessages = (conv, channel) => {
  dropFiles(q.fileIdsOfChannel, q.deleteFilesOfChannel, conv, channel);
  q.deleteReactionsChannel.run(conv, channel);
  q.deleteChannelMessages.run(conv, channel);
  q.deleteReadsChannel.run(conv, channel);
};

// [{message_id, emoji, login}] -> Map<message_id, [{emoji, users}]> (na ordem da primeira reação)
function groupReactions(rows) {
  const out = new Map();
  for (const { message_id, emoji, login } of rows) {
    if (!out.has(message_id)) out.set(message_id, []);
    const list = out.get(message_id);
    const entry = list.find((r) => r.emoji === emoji);
    if (entry) entry.users.push(login);
    else list.push({ emoji, users: [login] });
  }
  return out;
}

// Um único emoji (com variação/ZWJ); o servidor só guarda isso, nunca texto livre.
const EMOJI_RE = /^\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*$/u;
const MAX_EMOJIS_PER_MESSAGE = 20;

// ---------- tempo real ----------
const sockets = new Map(); // login -> Set<WebSocket>

function push(login, event) {
  for (const ws of sockets.get(login) ?? []) ws.send(JSON.stringify(event));
}

// Web Push: avisa os aparelhos do usuário mesmo com o app fechado. O servidor não lê as mensagens
// (são cifradas), então o aviso só diz quem escreveu; o service worker decide se mostra.
function pushNotify(userId, payload, { ttl = 86400, urgency = 'normal' } = {}) {
  const body = JSON.stringify(payload);
  for (const s of q.pushSubsOf.all(userId)) {
    webpush
      .sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: ttl, urgency, timeout: 10_000 })
      .catch((err) => {
        if (err.statusCode === 404 || err.statusCode === 410) q.deletePushSubAny.run(s.endpoint); // inscrição expirada
        else console.error('push falhou:', err.statusCode ?? err.code ?? err.message, new URL(s.endpoint).host);
      });
  }
}

// Presença: os amigos veem quem está online. O "offline" espera alguns segundos para um refresh
// da página não piscar.
const offlineTimers = new Map();
// Quem vê a presença de alguém: os amigos e os membros dos servidores em comum.
const watchersOf = (userId) => new Set([...q.friendsOf.all(userId), ...q.coMembersOf.all(userId)].map((r) => r.login));
// "Ausente" (idle): cada aparelho conectado diz se a pessoa parou de mexer; ela só aparece ausente
// quando todos os aparelhos estão ausentes.
const idleNow = new Set();
function updateIdle(user) {
  const set = sockets.get(user.login);
  const idle = !!set?.size && [...set].every((w) => w.idle);
  if (idle === idleNow.has(user.login)) return;
  if (idle) idleNow.add(user.login); else idleNow.delete(user.login);
  for (const login of watchersOf(user.id)) push(login, { type: 'idle', login: user.login, idle });
}
// "Olhando a conversa": cada aparelho diz com qual amigo está com a conversa aberta E a janela em foco (ou null). O amigo recebe
// só "fulano está olhando" (sem saber qual aparelho). Só vale entre amigos.
const viewingSent = new Map(); // "viewer>alvo" -> último valor enviado (só avisa quando muda)
function refreshViewing(user, target) {
  if (!target) return;
  const viewing = [...(sockets.get(user.login) ?? [])].some((w) => w.viewing === target);
  const k = `${user.login}>${target}`;
  if ((viewingSent.get(k) ?? false) === viewing) return;
  if (viewing) viewingSent.set(k, true); else viewingSent.delete(k);
  push(target, { type: 'viewing', login: user.login, viewing });
}
function setViewing(user, ws, target) {
  const next = typeof target === 'string' && target.length <= 64 && q.friendsOf.all(user.id).some((r) => r.login === target) ? target : null;
  const old = ws.viewing ?? null;
  if (old === next) return;
  ws.viewing = next;
  refreshViewing(user, old);
  refreshViewing(user, next);
}
// Aparelho: cada conexão diz se é celular ou computador (?p=mobile|desktop). Quem só está online em celular(es) aparece com o ícone de celular.
const mobileNow = new Set();
function updatePlatform(user) {
  const set = sockets.get(user.login);
  const mobile = !!set?.size && [...set].every((w) => w.platform === 'mobile');
  if (mobile === mobileNow.has(user.login)) return;
  if (mobile) mobileNow.add(user.login); else mobileNow.delete(user.login);
  for (const login of watchersOf(user.id)) push(login, { type: 'mobile', login: user.login, mobile });
}
// "Ocupado": o usuário força esse status enquanto está online (vale para todos os aparelhos dele; some quando ele fica offline).
const busyNow = new Set();
function setBusy(user, busy) {
  if (busy === busyNow.has(user.login)) return;
  if (busy) busyNow.add(user.login); else busyNow.delete(user.login);
  for (const login of [user.login, ...watchersOf(user.id)]) push(login, { type: 'busy', login: user.login, busy });
}
function announcePresence(user, online) {
  for (const login of watchersOf(user.id)) push(login, { type: 'presence', login: user.login, online });
}

function closeSockets(login, sid) {
  for (const ws of sockets.get(login) ?? []) if (ws.sid === sid) ws.close(4401, 'logout');
}

// ---------- limites de requisições ----------
function rateLimit({ windowMs, max, key }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, e] of hits) if (e.reset <= now) hits.delete(k);
  }, windowMs).unref();

  return (req, res, next) => {
    const k = key(req);
    const now = Date.now();
    let e = hits.get(k);
    if (!e || e.reset <= now) {
      if (hits.size >= 100_000) return res.status(429).json({ error: 'Servidor ocupado. Tente mais tarde.' });
      e = { count: 0, reset: now + windowMs };
      hits.set(k, e);
    }
    if (++e.count > max) {
      res.set('Retry-After', String(Math.ceil((e.reset - now) / 1000)));
      return res.status(429).json({ error: 'Muitas tentativas. Tente mais tarde.' });
    }
    next();
  };
}

const MIN = 60_000;
const limitGlobal = rateLimit({ windowMs: MIN, max: 600, key: (req) => req.ip });
const limitRegister = rateLimit({ windowMs: 60 * MIN, max: 5, key: (req) => req.ip });
const limitLoginIp = rateLimit({ windowMs: 10 * MIN, max: 30, key: (req) => req.ip });
const limitLoginUser = rateLimit({
  windowMs: 10 * MIN,
  max: 8,
  key: (req) => `${req.ip}\u0000${String(req.body?.login).slice(0, 100)}`,
});
const limitFriendRequests = rateLimit({ windowMs: 60 * MIN, max: 30, key: (req) => req.user.id });
const limitChannels = rateLimit({ windowMs: 60 * MIN, max: 60, key: (req) => req.user.id });
const limitServers = rateLimit({ windowMs: 60 * MIN, max: 20, key: (req) => req.user.id });
const limitMembers = rateLimit({ windowMs: 60 * MIN, max: 60, key: (req) => req.user.id });
const limitTranscribe =rateLimit({ windowMs: 10 * MIN, max: 30, key: (req) => req.user.id });
const limitRead = rateLimit({ windowMs: MIN, max: 300, key: (req) => req.user.id });
const limitSend = rateLimit({ windowMs: MIN, max: 120, key: (req) => req.user.id });
const limitCall = rateLimit({ windowMs: MIN, max: 600, key: (req) => req.user.id }); // inclui candidatos ICE

// ---------- HTTP ----------
const app = express();
app.set('trust proxy', 1); // atrás do nginx
app.use(helmet());
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use(limitGlobal);

const sameOrigin = (req) => {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
};
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || sameOrigin(req)) return next();
  res.status(403).json({ error: 'Origem inválida' });
});
app.use(express.json({ limit: '24mb' }));

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Sem caracteres de controle no login (evita logins invisíveis ou ambíguos).
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const EMAIL_RE = /^[^\s@<>"',;:()\[\]\\]{1,64}@[^\s@<>"',;:()\[\]\\]{1,253}\.[a-z]{2,}$/i;
const normEmail = (e) => (typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e.trim()) ? e.trim().toLowerCase() : null);

async function sendConfirmation(user) {
  q.deleteEmailTokensOf.run(user.id);
  const token = crypto.randomBytes(32).toString('base64url');
  q.insertEmailToken.run(hashToken(token), user.id, Date.now() + CONFIRM_TTL_MS);
  const link = `${PUBLIC_URL}/confirmar-email?token=${token}`;
  const name = user.login.replace(/[<>&"]/g, '');
  // Em segundo plano; falhas só vão para o log.
  sendMail({
    to: user.email,
    subject: 'Confirme seu e-mail - Anonymous Messenger',
    text: `Olá, ${user.login}!\n\nConfirme seu e-mail para ativar a conta:\n${link}\n\nO link vale por 24 horas. Se não foi você, ignore esta mensagem.`,
    html: `<p>Olá, <b>${name}</b>!</p><p><a href="${link}">Confirmar meu e-mail</a></p><p>Ou abra: ${link}</p><p>O link vale por 24 horas. Se não foi você, ignore esta mensagem.</p>`,
  }).then(
    (info) => console.log(`[mail] confirmação enviada para ${user.email}: ${info.response}`),
    (err) => console.error(`[mail] falha ao enviar para ${user.email}: ${err.message}`)
  );
}

app.post('/api/register', limitRegister, ah(async (req, res) => {
  const { login, email: rawEmail, password } = req.body ?? {};
  if (typeof login !== 'string' || login.trim() === '' || login.length > 100 || CONTROL_CHARS.test(login) || login.includes('@')) {
    return res.status(400).json({ error: 'Nome de usuário inválido (não pode conter @)' });
  }
  const email = normEmail(rawEmail);
  if (!email) return res.status(400).json({ error: 'E-mail inválido' });
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    return res.status(400).json({ error: `A senha deve ter no mínimo ${MIN_PASSWORD} caracteres` });
  }
  if (q.countUsers.get().n >= MAX_USERS) return res.status(503).json({ error: 'Cadastros fechados no momento' });
  if (q.userByLogin.get(login)) return res.status(409).json({ error: 'Nome de usuário já existe' });
  if (q.userByEmail.get(email)) return res.status(409).json({ error: 'E-mail já cadastrado' });
  const passwordHash = await hashPassword(password);
  let id;
  try {
    id = Number(q.insertUser.run(login, email, passwordHash).lastInsertRowid);
  } catch {
    return res.status(409).json({ error: 'Nome de usuário ou e-mail já existe' }); // corrida entre dois cadastros
  }
  sendConfirmation({ id, login, email });
  res.json({ pending: true });
}));

// Reenvio do link: resposta sempre igual, para não revelar quais e-mails existem.
const limitResend = rateLimit({ windowMs: 60 * MIN, max: 5, key: (req) => `${req.ip}\u0000${String(req.body?.email).slice(0, 254)}` });
app.post('/api/resend-confirmation', limitResend, (req, res) => {
  const email = normEmail(req.body?.email);
  const user = email && q.userByEmail.get(email);
  if (user && !user.email_verified_at) sendConfirmation(user);
  res.json({});
});

// O link do e-mail leva ao frontend, que chama esta rota (POST, para que leitores de link
// do provedor de e-mail não gastem o token). Confirmar já inicia a sessão.
const limitConfirm = rateLimit({ windowMs: 10 * MIN, max: 30, key: (req) => req.ip });
app.post('/api/confirm-email', limitConfirm, (req, res) => {
  const token = req.body?.token;
  const row = typeof token === 'string' && token.length <= 100 && q.emailToken.get(hashToken(token), Date.now());
  const user = row && q.userById.get(row.user_id);
  if (!user) return res.status(400).json({ error: 'Link inválido ou expirado' });
  q.verifyEmail.run(Date.now(), user.id);
  q.deleteEmailTokensOf.run(user.id);
  // convidado que se cadastrou vira usuário real: o link do convite deixa de dar acesso à conta
  q.endGuest.run(user.id); // o convite fica na lista de quem convidou, mas o link já não entra mais na conta
  startSession(req, res, user);
  res.json({ login: user.login });
});

// Recuperar senha: o link vai para o e-mail cadastrado. A resposta é sempre a mesma, para não revelar
// quais e-mails existem. As conversas não dependem da senha (a chave de cada conversa é digitada à parte),
// então redefinir a senha não faz perder mensagens.
const limitForgot = rateLimit({ windowMs: 60 * MIN, max: 5, key: (req) => `${req.ip}\u0000${String(req.body?.email).slice(0, 254)}` });
const limitForgotIp = rateLimit({ windowMs: 60 * MIN, max: 20, key: (req) => req.ip });
app.post('/api/forgot-password', limitForgotIp, limitForgot, (req, res) => {
  const email = normEmail(req.body?.email);
  const user = email && q.userByEmail.get(email);
  if (user) {
    q.deleteResetTokensOf.run(user.id);
    const token = crypto.randomBytes(32).toString('base64url');
    q.insertResetToken.run(hashToken(token), user.id, Date.now() + RESET_TTL_MS);
    const link = `${PUBLIC_URL}/redefinir-senha?token=${token}`;
    const name = user.login.replace(/[<>&"]/g, '');
    sendMail({
      to: user.email,
      subject: 'Redefinir sua senha - Anonymous Messenger',
      text: `Olá, ${user.login}!\n\nPara criar uma nova senha, abra:\n${link}\n\nO link vale por 1 hora. Se não foi você, ignore esta mensagem: sua senha continua a mesma.`,
      html: `<p>Olá, <b>${name}</b>!</p><p><a href="${link}">Criar nova senha</a></p><p>Ou abra: ${link}</p><p>O link vale por 1 hora. Se não foi você, ignore esta mensagem: sua senha continua a mesma.</p>`,
    }).then(
      (info) => console.log(`[mail] recuperação enviada para ${user.email}: ${info.response}`),
      (err) => console.error(`[mail] falha ao enviar para ${user.email}: ${err.message}`)
    );
  }
  res.json({});
});

const limitReset = rateLimit({ windowMs: 10 * MIN, max: 20, key: (req) => req.ip });
app.post('/api/reset-password', limitReset, ah(async (req, res) => {
  const { token, password } = req.body ?? {};
  const row = typeof token === 'string' && token.length <= 100 && q.resetToken.get(hashToken(token), Date.now());
  const user = row && q.userById.get(row.user_id);
  if (!user) return res.status(400).json({ error: 'Link inválido ou expirado' });
  if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 1000) {
    return res.status(400).json({ error: `A senha deve ter no mínimo ${MIN_PASSWORD} caracteres` });
  }
  const passwordHash = await hashPassword(password);
  const oldSockets = [...(sockets.get(user.login) ?? [])];
  tx(() => {
    q.setPassword.run(passwordHash, Date.now(), user.id); // abrir o link prova o acesso ao e-mail
    q.deleteResetTokensOf.run(user.id);
    q.deleteEmailTokensOf.run(user.id);
    q.deleteSessionsOfUser.run(user.id); // desloga todos os aparelhos
  });
  for (const ws of oldSockets) ws.close(4401, 'logout');
  startSession(req, res, user);
  res.json({ login: user.login });
}));

// "login" aceita o e-mail ou o nome de usuário.
app.post('/api/login', limitLoginIp, limitLoginUser, ah(async (req, res) => {
  const { login, password } = req.body ?? {};
  const ok0 = typeof login === 'string' && typeof password === 'string' && login.length <= 254;
  const user = ok0 && (login.includes('@') ? q.userByEmail.get(login.trim().toLowerCase()) : q.userByLogin.get(login));
  const ok = await verifyPassword(ok0 ? password : '', user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) return res.status(401).json({ error: 'Usuário/e-mail ou senha incorretos' });
  if (!user.email_verified_at) {
    return res.status(403).json({ error: 'Confirme seu e-mail antes de entrar (veja a caixa de entrada e o spam)', unverified: true, email: user.email });
  }
  startSession(req, res, user);
  res.json({ login: user.login });
}));

function auth(req, res, next) {
  const session = sessionFrom(req.headers.cookie);
  if (!session) return res.status(401).json({ error: 'Não autenticado' });
  req.user = session.user;
  req.sid = session.sid;
  next();
}

// Convidados (sem cadastro) só conversam com quem os convidou.
const notGuest = (req, res, next) =>
  req.user.guest ? res.status(403).json({ error: 'Cadastre-se para usar este recurso' }) : next();

app.post('/api/logout', (req, res) => {
  const session = sessionFrom(req.headers.cookie);
  if (session) {
    q.deleteSession.run(session.sid);
    closeSockets(session.user.login, session.sid);
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.json({});
});

app.get('/api/me', auth, (req, res) => res.json({ login: req.user.login, guest: !!req.user.guest, now: Date.now() })); // `now`: o navegador acerta o relógio dele por este

// ---------- convite de conversa (usuário provisório, sem cadastro) ----------
// Quem convida gera um link; quem abrir entra direto na conversa como "convidado-<hash>". O link vale 1 mês e
// pode ser aberto várias vezes (cada abertura inicia uma sessão do mesmo convidado). A chave da conversa, se
// houver, vai no fragmento (#) do link, que o navegador nunca envia ao servidor.
function deleteUserCompletely(user) {
  const friends = q.friendIdsOf.all(user.id);
  for (const f of friends) wipeConversation(convKey(user.id, f.id)); // cada wipe já é uma transação
  wipeConversation(convKey(user.id, user.id));
  tx(() => {
    q.deleteFriendshipsOf.run(user.id);
    q.deleteRequestsOf.run(user.id);
    q.deleteBlocksOf.run(user.id);
    q.deleteSessionsOfUser.run(user.id);
    q.deleteEmailTokensOf.run(user.id);
    q.deletePushSubsOf.run(user.id);
    q.deleteReadsOfUser.run(user.id);
    q.deleteInvitesOfGuest.run(user.id);
    q.chessDeleteOfUser.run(user.id, user.id);
    q.deleteUser.run(user.id);
  });
  for (const ws of [...(sockets.get(user.login) ?? [])]) ws.close(4401, 'logout');
  return friends;
}

function purgeExpiredGuests() {
  try {
    for (const g of q.expiredGuests.all(Date.now())) {
      const logins = q.friendsOf.all(g.id).map((r) => r.login);
      deleteUserCompletely(g);
      for (const l of logins) push(l, { type: 'friend' });
    }
  } catch (err) {
    console.error(`[invites] falha ao limpar convidados expirados: ${err.message}`);
  }
}
purgeExpiredGuests();

const limitInviteCreate = rateLimit({ windowMs: 60 * MIN, max: 30, key: (req) => req.user.id });
const limitRedeem = rateLimit({ windowMs: 10 * MIN, max: 30, key: (req) => req.ip });
const limitGuestRegister = rateLimit({ windowMs: 60 * MIN, max: 10, key: (req) => req.user.id });

const inviteInfo = (r) => ({
  id: r.id, login: r.login, label: r.label, createdAt: r.created_at, expiresAt: r.expires_at,
  lastUsedAt: r.last_used_at, pending: !!r.guest,
});

app.get('/api/invites', auth, notGuest, (req, res) => res.json(q.invitesOf.all(req.user.id, Date.now()).map(inviteInfo)));

app.post('/api/invites', auth, notGuest, limitInviteCreate, ah(async (req, res) => {
  const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  if (label.length > MAX_INVITE_LABEL || CONTROL_CHARS.test(label)) {
    return res.status(400).json({ error: `Nome inválido (até ${MAX_INVITE_LABEL} caracteres)` });
  }
  if (q.countActiveInvites.get(req.user.id, Date.now()).n >= MAX_ACTIVE_INVITES) {
    return res.status(400).json({ error: `Limite de ${MAX_ACTIVE_INVITES} convites ativos. Cancele algum para criar outro.` });
  }
  if (q.countFriends.get(req.user.id).n >= MAX_FRIENDS) return res.status(400).json({ error: 'Limite de amigos atingido' });
  if (q.countUsers.get().n >= MAX_USERS) return res.status(503).json({ error: 'Cadastros fechados no momento' });
  const passwordHash = await hashPassword(crypto.randomBytes(32).toString('hex')); // ninguém entra por senha: só pelo link
  const token = crypto.randomBytes(32).toString('base64url');
  const id = crypto.randomUUID();
  const now = Date.now();
  let login;
  let guestId;
  for (let tries = 0; ; tries++) {
    login = `convidado-${crypto.randomBytes(4).toString('hex')}`;
    try {
      tx(() => {
        guestId = Number(q.insertGuest.run(login, passwordHash).lastInsertRowid);
        q.insertInvite.run(id, hashToken(token), req.user.id, guestId, label, now, now + INVITE_TTL_MS);
        q.addFriend.run(req.user.id, guestId);
        q.addFriend.run(guestId, req.user.id);
      });
      break;
    } catch (err) {
      if (tries >= 4) throw err; // colisão do login é praticamente impossível
    }
  }
  push(req.user.login, { type: 'friend' });
  res.json({ ...inviteInfo({ id, login, label, created_at: now, expires_at: now + INVITE_TTL_MS, last_used_at: null, guest: 1 }), link: `${PUBLIC_URL}/convite/${token}` });
}));

app.delete('/api/invites/:id', auth, notGuest, (req, res) => {
  const inv = q.inviteById.get(String(req.params.id), req.user.id);
  if (!inv) return res.status(404).json({ error: 'Convite não encontrado' });
  const guest = db.prepare('SELECT id, login, guest FROM users WHERE id = ?').get(inv.guest_id);
  if (guest?.guest) {
    deleteUserCompletely(guest); // o convidado ainda não tinha se cadastrado: some junto com a conversa
  } else {
    q.deleteInvite.run(inv.id);
  }
  push(req.user.login, { type: 'friend' });
  res.json({});
});

function inviteTarget(req, res) {
  const token = req.body?.token;
  const inv = typeof token === 'string' && token.length <= 100 && q.inviteByToken.get(hashToken(token), Date.now());
  const guest = inv && db.prepare('SELECT id, login, guest FROM users WHERE id = ?').get(inv.guest_id);
  if (!guest) {
    res.status(404).json({ error: 'Link inválido ou expirado' });
    return null;
  }
  if (!guest.guest) {
    res.status(410).json({ error: 'Este convite já virou uma conta. Entre com seu e-mail e senha.' });
    return null;
  }
  return { inv, guest };
}

// Só confere se o link ainda vale (não inicia sessão), para avisar "link inválido" antes de qualquer coisa.
app.post('/api/invites/check', limitRedeem, (req, res) => {
  if (inviteTarget(req, res)) res.json({ ok: true });
});

app.post('/api/invites/redeem', limitRedeem, (req, res) => {
  const t = inviteTarget(req, res);
  if (!t) return;
  const inviter = q.userById.get(t.inv.inviter_id);
  q.touchInvite.run(Date.now(), t.inv.id);
  startSession(req, res, t.guest);
  res.json({ login: t.guest.login, inviter: inviter?.login ?? null });
});

// O convidado se cadastra: continua com o mesmo nome (as conversas já cifradas dependem dele), ganha e-mail e
// senha e vira usuário real quando confirma o e-mail. Até lá segue como convidado e o link continua valendo.
app.post('/api/guest/register', auth, limitGuestRegister, ah(async (req, res) => {
  if (!req.user.guest) return res.status(400).json({ error: 'Você já tem uma conta' });
  const email = normEmail(req.body?.email);
  const { password } = req.body ?? {};
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > MAX_INVITE_LABEL || CONTROL_CHARS.test(name)) {
    return res.status(400).json({ error: `Informe seu nome (até ${MAX_INVITE_LABEL} caracteres)` });
  }
  if (!email) return res.status(400).json({ error: 'E-mail inválido' });
  if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 1000) {
    return res.status(400).json({ error: `A senha deve ter no mínimo ${MIN_PASSWORD} caracteres` });
  }
  const other = q.userByEmail.get(email);
  if (other && other.id !== req.user.id) return res.status(409).json({ error: 'E-mail já cadastrado' });
  const passwordHash = await hashPassword(password);
  try {
    q.upgradeGuest.run(email, passwordHash, req.user.id);
  } catch {
    return res.status(409).json({ error: 'E-mail já cadastrado' });
  }
  q.setInviteLabel.run(name, req.user.id); // o nome que a pessoa informou aparece para quem a convidou
  const inviter = q.inviterOfGuest.get(req.user.id);
  if (inviter) push(inviter.login, { type: 'friend' });
  sendConfirmation({ id: req.user.id, login: req.user.login, email });
  res.json({ pending: true, email });
}));


// Avatar: o navegador recorta e reduz para um JPEG pequeno; aqui só se confere que é mesmo um JPEG.
// Fica no banco sem criptografia, pois é a foto de perfil que os outros veem.
const MAX_AVATAR_BYTES = 100 * 1024;
const limitAvatar = rateLimit({ windowMs: 60 * MIN, max: 20, key: (req) => req.user.id });
const isJpeg = (b) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
// GIF (animado ou não): assinatura GIF87a/GIF89a, termina com 0x3B e a tela lógica não passa de 512x512
const MAX_AVATAR_GIF_BYTES = 1024 * 1024, MAX_AVATAR_GIF_SIDE = 512;
const isGif = (b) => b.length > 14 && (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a') && b[b.length - 1] === 0x3b
  && b.readUInt16LE(6) > 0 && b.readUInt16LE(6) <= MAX_AVATAR_GIF_SIDE && b.readUInt16LE(8) > 0 && b.readUInt16LE(8) <= MAX_AVATAR_GIF_SIDE;

function announceAvatar(user, v) {
  for (const login of new Set([user.login, ...watchersOf(user.id)])) push(login, { type: 'avatar', login: user.login, v });
}

app.get('/api/avatars', auth, (req, res) => {
  res.json(Object.fromEntries(q.avatarVersions.all(req.user.id).map((r) => [r.login, r.v])));
});

app.get('/api/avatars/:login', auth, (req, res) => {
  const row = q.avatarOf.get(req.params.login);
  if (!row) return res.status(404).json({ error: 'Sem avatar' });
  // `?v=` muda a cada troca, então o navegador pode guardar por bastante tempo
  const buf = Buffer.from(row.avatar);
  res.set({ 'Content-Type': buf.toString('latin1', 0, 3) === 'GIF' ? 'image/gif' : 'image/jpeg', 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  res.send(buf);
});

app.put('/api/avatar', auth, limitAvatar, express.raw({ type: () => true, limit: MAX_AVATAR_GIF_BYTES }), (req, res) => {
  const ok = Buffer.isBuffer(req.body) && ((isJpeg(req.body) && req.body.length <= MAX_AVATAR_BYTES) || isGif(req.body));
  if (!ok) return res.status(400).json({ error: 'Imagem inválida (JPEG até 100 KB, ou GIF até 1 MB e 512×512)' });
  const v = Date.now();
  q.setAvatar.run(req.body, v, req.user.id);
  announceAvatar(req.user, v);
  res.json({ v });
});

app.delete('/api/avatar', auth, limitAvatar, (req, res) => {
  q.setAvatar.run(null, null, req.user.id);
  announceAvatar(req.user, null);
  res.json({});
});

// Contadores de mensagens novas (amigos e canais dos servidores), calculados no servidor a partir das marcas de leitura: valem também
// para o que chegou com o app fechado ou desconectado.
app.get('/api/unread', auth, rateLimit({ windowMs: MIN, max: 60, key: (req) => req.user.id }), (req, res) => {
  const out = [];
  const me = req.user.id;
  for (const f of q.friendsOf.all(me)) {
    const friend = q.userByLogin.get(f.login);
    if (!friend || friend.id === me) continue;
    for (const r of q.unreadOf.all(me, convKey(me, friend.id), me)) out.push({ friend: f.login, channel: r.channel, n: Math.min(r.n, 99) });
  }
  for (const s of q.serversOf.all(me)) {
    for (const r of q.unreadOf.all(me, serverConv(s.id), me)) out.push({ server: s.id, channel: r.channel, n: Math.min(r.n, 99) });
  }
  res.json(out);
});

app.get('/api/presence', auth, (req, res) => res.json([...watchersOf(req.user.id)].filter((l) => sockets.has(l))));
app.get('/api/presence/viewing', auth, (req, res) => res.json([...sockets].filter(([, set]) => [...set].some((w) => w.viewing === req.user.login)).map(([l]) => l)));
app.get('/api/presence/busy', auth, (req, res) => res.json([req.user.login, ...watchersOf(req.user.id)].filter((l) => busyNow.has(l) && sockets.has(l))));
app.get('/api/presence/mobile', auth, (req, res) => res.json([...watchersOf(req.user.id)].filter((l) => mobileNow.has(l) && sockets.has(l))));
app.get('/api/presence/idle', auth, (req, res) => res.json([...watchersOf(req.user.id)].filter((l) => idleNow.has(l))));
app.get('/api/friends', auth, (req, res) => res.json(q.friendsOf.all(req.user.id).map((r) => r.login)));
app.get('/api/requests', auth, (req, res) => res.json(q.incomingRequests.all(req.user.id).map((r) => r.login)));
app.get('/api/blocks', auth, (req, res) => res.json(q.blocksOf.all(req.user.id).map((r) => r.login)));

function otherUser(req, res) {
  const other = q.userByLogin.get(req.params.login);
  if (!other) res.status(404).json({ error: 'Usuário não encontrado' });
  else if (other.id === req.user.id) {
    res.status(400).json({ error: 'Operação inválida com você mesmo' });
    return null;
  }
  return other ?? null;
}

function makeFriends(a, b) {
  tx(() => {
    q.addFriend.run(a.id, b.id);
    q.addFriend.run(b.id, a.id);
    q.deleteRequestsBetween.run(a.id, b.id);
  });
  push(a.login, { type: 'friend' });
  push(b.login, { type: 'friend' });
}

// Envia um pedido de amizade; se a outra pessoa já tinha pedido, vira amizade.
app.post('/api/friends', auth, notGuest, limitFriendRequests, (req, res) => {
  // O pedido é feito pelo e-mail da pessoa (o nome de usuário não serve para encontrá-la).
  const email = normEmail(req.body?.email);
  if (!email) return res.status(400).json({ error: 'E-mail inválido' });
  const target = q.userByEmail.get(email);
  if (!target || !target.email_verified_at) return res.status(404).json({ error: 'Nenhum usuário com esse e-mail' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Você não pode adicionar a si mesmo' });
  if (q.areFriends.get(req.user.id, target.id)) return res.json({ status: 'friends' });
  if (q.isBlocked.get(req.user.id, target.id)) {
    return res.status(400).json({ error: 'Você bloqueou este usuário. Desbloqueie para adicioná-lo.' });
  }
  // Quem foi bloqueado não descobre isso: o pedido parece enviado, mas é descartado.
  if (q.isBlocked.get(target.id, req.user.id)) return res.json({ status: 'pending' });

  if (q.requestExists.get(target.id, req.user.id)) {
    if (q.countFriends.get(req.user.id).n >= MAX_FRIENDS || q.countFriends.get(target.id).n >= MAX_FRIENDS) {
      return res.status(400).json({ error: 'Limite de amigos atingido' });
    }
    makeFriends(req.user, target);
    return res.json({ status: 'friends' });
  }
  if (q.countFriends.get(req.user.id).n >= MAX_FRIENDS) return res.status(400).json({ error: 'Limite de amigos atingido' });
  if (q.countIncoming.get(target.id).n >= MAX_PENDING_REQUESTS) {
    return res.status(400).json({ error: 'Este usuário não pode receber mais pedidos agora' });
  }
  q.insertRequest.run(req.user.id, target.id);
  push(target.login, { type: 'request', login: req.user.login });
  pushNotify(target.id, { type: 'request', from: req.user.login });
  res.json({ status: 'pending' });
});

app.post('/api/requests/:login/accept', auth, (req, res) => {
  const from = otherUser(req, res);
  if (!from) return;
  if (!q.requestExists.get(from.id, req.user.id)) return res.status(404).json({ error: 'Pedido não encontrado' });
  if (q.countFriends.get(req.user.id).n >= MAX_FRIENDS || q.countFriends.get(from.id).n >= MAX_FRIENDS) {
    return res.status(400).json({ error: 'Limite de amigos atingido' });
  }
  makeFriends(req.user, from);
  res.json({});
});

app.delete('/api/requests/:login', auth, (req, res) => {
  const from = otherUser(req, res);
  if (!from) return;
  q.deleteRequest.run(from.id, req.user.id);
  res.json({});
});

app.delete('/api/friends/:login', auth, (req, res) => {
  const friend = otherUser(req, res);
  if (!friend) return;
  if (friend.guest && !req.user.guest) {
    // convidado provisório (ainda sem cadastro): desfazer a amizade apaga a conta dele e a conversa
    deleteUserCompletely(friend);
    return res.json({});
  }
  q.removeFriend.run(req.user.id, friend.id);
  chessDropBetween(req.user, friend);
  wipeConversation(convKey(req.user.id, friend.id));
  push(friend.login, { type: 'friend' });
  res.json({});
});

app.post('/api/blocks/:login', auth, (req, res) => {
  const target = otherUser(req, res);
  if (!target) return;
  tx(() => {
    q.removeFriend.run(req.user.id, target.id);
    q.deleteRequestsBetween.run(req.user.id, target.id);
    q.insertBlock.run(req.user.id, target.id);
  });
  chessDropBetween(req.user, target);
  wipeConversation(convKey(req.user.id, target.id));
  push(target.login, { type: 'friend' });
  res.json({});
});

app.delete('/api/blocks/:login', auth, (req, res) => {
  const target = otherUser(req, res);
  if (!target) return;
  q.deleteBlock.run(req.user.id, target.id);
  res.json({});
});

function friendOf(req, res) {
  const friend = q.userByLogin.get(req.params.friend);
  // "Minhas notas": a conversa consigo mesmo (o próprio usuário vale como amigo)
  if (!friend || (friend.id !== req.user.id && !q.areFriends.get(req.user.id, friend.id))) {
    res.status(404).json({ error: 'Amigo não encontrado' });
    return null;
  }
  return friend;
}

// Uma conversa é um amigo (mensagem direta) ou um servidor, e os mesmos endpoints de canais e mensagens
// servem às duas. `req.ctx` diz qual é: o `conv` das tabelas, quem pode administrar e como avisar
// os participantes em tempo real.
function dmCtx(req, res, next) {
  const friend = friendOf(req, res);
  if (!friend) return;
  req.ctx = {
    conv: convKey(req.user.id, friend.id),
    friend,
    server: null,
    canManage: true,
    isOwner: true,
    emit(event) {
      push(req.user.login, { ...event, with: friend.login });
      if (friend.id !== req.user.id) push(friend.login, { ...event, with: req.user.login });
    },
  };
  next();
}

function serverCtx(req, res, next) {
  const server = q.serverById.get(req.params.sid);
  const role = server ? q.memberRole.get(server.id, req.user.id) : null;
  if (!server || !role) return res.status(404).json({ error: 'Servidor não encontrado' });
  const isOwner = server.owner_id === req.user.id;
  req.ctx = {
    conv: serverConv(server.id),
    friend: null,
    server,
    isOwner,
    canManage: isOwner || !!role.is_admin, // dono e admins gerenciam (canais, membros, ícone, apagar mensagens); só o dono apaga o servidor e define admins
    emit(event) {
      for (const m of q.membersOf.all(server.id)) push(m.login, { ...event, server: server.id });
    },
  };
  next();
}

// só o dono de verdade (apagar o servidor, definir admins)
const strictOwner = (req, res, next) => (req.ctx.isOwner ? next() : res.status(403).json({ error: 'Só o dono do servidor pode fazer isso' }));
const ownerOnly = (req, res, next) => {
  if (req.ctx.canManage) return next();
  res.status(403).json({ error: 'Só o dono do servidor pode fazer isso' });
};

// Canal pedido (?channel=...); sem o parâmetro vale o padrão. Responde 404 se não existir na conversa.
function channelOf(req, res) {
  const id = req.query.channel ?? req.body?.channel ?? MAIN_CHANNEL.id;
  if (typeof id === 'string' && (id === MAIN_CHANNEL.id || q.channelExists.get(id, req.ctx.conv))) return id;
  res.status(404).json({ error: 'Canal não encontrado' });
  return null;
}

const CHANNEL_SCOPES = [['/api/channels/:friend', dmCtx], ['/api/servers/:sid/channels', serverCtx]];
for (const [base, scope] of CHANNEL_SCOPES) {
  app.get(base, auth, scope, (req, res) => {
    res.json([MAIN_CHANNEL, ...q.channelsOf.all(req.ctx.conv)]);
  });

  app.post(base, auth, scope, ownerOnly, limitChannels, (req, res) => {
    const { conv } = req.ctx;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/^#+/, '').trim() : '';
    if (name === '' || name.length > MAX_CHANNEL_NAME || CONTROL_CHARS.test(name)) {
      return res.status(400).json({ error: `Nome de canal inválido (até ${MAX_CHANNEL_NAME} caracteres)` });
    }
    if (name.toLowerCase() === MAIN_CHANNEL.name || q.channelByName.get(conv, name)) {
      return res.status(409).json({ error: 'Já existe um canal com esse nome' });
    }
    if (q.countChannels.get(conv).n >= MAX_CHANNELS) {
      return res.status(400).json({ error: `Limite de ${MAX_CHANNELS} canais por conversa` });
    }
    const channel = { id: crypto.randomUUID(), name };
    q.insertChannel.run(channel.id, conv, name, req.user.id);
    req.ctx.emit({ type: 'channels' });
    res.json(channel);
  });

  // Apaga o canal e as mensagens dele, para todos. O canal padrão não pode ser apagado.
  app.delete(`${base}/:id`, auth, scope, ownerOnly, (req, res) => {
    const { conv } = req.ctx;
    if (req.params.id === MAIN_CHANNEL.id) return res.status(400).json({ error: 'O canal #geral não pode ser apagado' });
    if (!q.channelExists.get(req.params.id, conv)) return res.status(404).json({ error: 'Canal não encontrado' });
    tx(() => {
      wipeChannelMessages(conv, req.params.id);
      q.deleteChannel.run(req.params.id, conv);
    });
    req.ctx.emit({ type: 'channels' });
    res.json({});
  });
}


// ---------- imagem de fundo da conversa ----------
// Vale para todos da conversa (os dois amigos; num servidor só o dono troca). A imagem chega cifrada com a
// chave da conversa, então o servidor guarda e repassa sem poder ver. Quem muda avisa os outros pelo WebSocket.
const MAX_BG_CHARS = 4 * 1024 * 1024;
const BG_SCOPES = [['/api/background/:friend', dmCtx], ['/api/servers/:sid/background', serverCtx]];
for (const [base, scope] of BG_SCOPES) {
  app.get(base, auth, scope, (req, res) => {
    const row = q.getBg.get(req.ctx.conv);
    res.json({ data: row?.data ?? null, ts: row?.ts ?? 0 });
  });
  app.put(base, auth, scope, ownerOnly, limitSend, (req, res) => {
    const { data } = req.body ?? {};
    if (typeof data !== 'string' || data === '' || data.length > MAX_BG_CHARS) {
      return res.status(400).json({ error: 'Imagem de fundo inválida (ou grande demais)' });
    }
    q.setBg.run(req.ctx.conv, data, req.user.id, Date.now());
    req.ctx.emit({ type: 'background' });
    res.json({});
  });
  app.delete(base, auth, scope, ownerOnly, limitSend, (req, res) => {
    q.delBg.run(req.ctx.conv);
    req.ctx.emit({ type: 'background' });
    res.json({});
  });
}

// ---------- arquivos cifrados (vídeo/GIF) ----------
// O navegador cifra em blocos e envia em partes sequenciais (PUT ?offset=&final=); cada parte é
// anexada ao arquivo em disco. O arquivo só fica disponível depois da última parte e some junto
// com a mensagem, o canal ou a conversa. O servidor nunca vê o conteúdo nem a chave.
const FILE_SCOPES = [['/api/files/:friend', dmCtx], ['/api/servers/:sid/files', serverCtx]];
const limitUpload = rateLimit({ windowMs: MIN, max: 600, key: (req) => req.user.id });

for (const [base, scope] of FILE_SCOPES) {
  app.put(`${base}/:fid`, auth, scope, limitUpload, ah(async (req, res) => {
    const { conv } = req.ctx;
    const { fid } = req.params;
    if (!UUID_RE.test(fid)) return res.status(400).json({ error: 'Arquivo inválido' });
    const channel = channelOf(req, res);
    if (!channel) return;
    const offset = Number(req.query.offset);
    const final = req.query.final === '1';
    if (!req.headers['content-length']) return res.status(411).json({ error: 'Tamanho obrigatório' });
    const len = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(len) || len < 1 || len > MAX_PART_BYTES || offset + len > MAX_FILE_STORED) {
      return res.status(400).json({ error: 'Parte inválida' });
    }
    let row = q.fileById.get(fid);
    if (row && (row.user_id !== req.user.id || row.conv !== conv || row.complete)) {
      return res.status(409).json({ error: 'Arquivo já existe' });
    }
    if (!row) {
      if (offset !== 0) return res.status(409).json({ error: 'Envio fora de ordem' });
      if (q.pendingFilesOf.get(req.user.id).n >= MAX_PENDING_FILES) {
        return res.status(429).json({ error: 'Muitos envios em andamento' });
      }
      q.insertFile.run(fid, conv, channel, req.user.id, Date.now());
      row = { size: 0 };
    } else if (offset > row.size) {
      return res.status(409).json({ error: 'Envio fora de ordem' });
    }
    if (q.fileBytesOf.get(req.user.id).n - row.size + offset + len > MAX_USER_FILE_BYTES) {
      return res.status(413).json({ error: 'Limite de armazenamento de arquivos atingido' });
    }
    const target = path.join(FILES_DIR, fid);
    try {
      // retentativa de uma parte: descarta o que sobrou de uma tentativa que caiu no meio
      await fsp.truncate(target, offset).catch((err) => { if (err.code !== 'ENOENT') throw err; });
      let got = 0;
      req.on('data', (c) => { got += c.length; });
      await pipeline(req, fs.createWriteStream(target, { flags: 'a' }));
      if (got !== len) throw new Error('parte incompleta');
    } catch (err) {
      if (!res.headersSent) res.status(400).json({ error: 'Falha ao receber a parte' });
      return;
    }
    const size = offset + len;
    if (final) {
      const chunks = Math.ceil(size / (FILE_CHUNK + GCM_OVERHEAD));
      if (size - chunks * GCM_OVERHEAD < 1) {
        q.deleteFile.run(fid);
        fs.unlink(target, () => {});
        return res.status(400).json({ error: 'Arquivo inválido' });
      }
    }
    q.setFileProgress.run(size, final ? 1 : 0, Date.now(), fid);
    res.json({});
  }));

  // Devolve os bytes cifrados (com suporte a Range); só para quem participa da conversa.
  app.get(`${base}/:fid`, auth, scope, limitRead, (req, res) => {
    const row = UUID_RE.test(req.params.fid) ? q.fileById.get(req.params.fid) : null;
    if (!row || row.conv !== req.ctx.conv || !row.complete) return res.status(404).json({ error: 'Arquivo não encontrado' });
    res.sendFile(row.id, {
      root: FILES_DIR,
      dotfiles: 'deny',
      cacheControl: false,
      headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store' },
    }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Arquivo não encontrado' });
    });
  });
}

const PAGE_SIZE = 50;
const MESSAGE_SCOPES = [['/api/messages/:friend', dmCtx], ['/api/servers/:sid/messages', serverCtx]];

for (const [base, scope] of MESSAGE_SCOPES) {
  // Últimas mensagens do canal; com ?before=<seq> devolve a página anterior (rolagem para cima).
  // `read` = até que seq a outra pessoa já leu (para os "visto"); não existe em servidores.
  app.get(base, auth, scope, (req, res) => {
    const { conv, friend, server } = req.ctx;
    const channel = channelOf(req, res);
    if (!channel) return;
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    if (!Number.isInteger(before) || before < 0) return res.status(400).json({ error: 'Cursor inválido' });
    const rows = q.messagesPage.all(conv, channel, before, PAGE_SIZE + 1);
    const hasMore = rows.length > PAGE_SIZE;
    const page = rows.slice(0, PAGE_SIZE).reverse();
    const reactions = page.length
      ? groupReactions(q.reactionsInRange.all(conv, channel, page[0].seq, page[page.length - 1].seq))
      : new Map();
    res.json({
      messages: page.map((m) => ({ ...m, ...(server && { server: server.id }), reactions: reactions.get(m.id) ?? [] })),
      hasMore,
      read: friend ? q.readOf.get(conv, channel, friend.id)?.seq ?? 0 : 0,
    });
  });

  // Marca como lido (até o seq informado) o que a outra pessoa enviou; avisa quem enviou.
  app.post(`${base}/read`, auth, scope, limitRead, (req, res) => {
    const { conv, friend } = req.ctx;
    const channel = channelOf(req, res);
    if (!channel) return;
    const asked = Number(req.body?.seq);
    if (!Number.isInteger(asked) || asked < 0) return res.status(400).json({ error: 'Marca inválida' });
    const seq = Math.min(asked, q.maxSeq.get(conv, channel).n ?? 0);
    if (seq > (q.readOf.get(conv, channel, req.user.id)?.seq ?? 0)) {
      q.upsertRead.run(conv, channel, req.user.id, seq);
      if (friend && friend.id !== req.user.id) push(friend.login, { type: 'read', with: req.user.login, channel, seq });
    }
    res.json({});
  });

  // "digitando" / "gravando áudio": só repassa aos outros em tempo real, nada é guardado.
  app.post(`${base}/typing`, auth, scope, limitRead, (req, res) => {
    const channel = channelOf(req, res);
    if (!channel) return;
    const state = ['typing', 'recording'].includes(req.body?.state) ? req.body.state : '';
    req.ctx.emit({ type: 'typing', from: req.user.login, channel, state });
    res.json({});
  });

  // `data` já chega criptografado (AES-GCM) pelo navegador; o servidor nunca vê o texto.
  app.post(base, auth, scope, limitSend, (req, res) => {
    const { conv, friend, server } = req.ctx;
    const channel = channelOf(req, res);
    if (!channel) return;
    const { data, file } = req.body ?? {};
    if (typeof data !== 'string' || data === '' || data.length > MAX_CIPHERTEXT) {
      return res.status(400).json({ error: 'Mensagem inválida' });
    }
    // `cid` (id criado no navegador) torna o envio idempotente: se o cliente repetir o pedido (a resposta se perdeu na rede),
    // devolvemos a mensagem que já existe em vez de duplicar. `cts` é o horário em que a mensagem foi criada no navegador.
    const cid = typeof req.body?.cid === 'string' && UUID_RE.test(req.body.cid) ? req.body.cid : null;
    const nowMs = Date.now();
    const cts = Number.isFinite(req.body?.cts) ? Math.min(Math.max(Math.floor(req.body.cts), nowMs - 8 * 24 * 3600_000), nowMs + 120_000) : nowMs;
    const existing = cid ? q.messageByCid.get(conv, req.user.id, cid) : null;
    if (existing) return res.json({ ...existing, ...(server && { server: server.id }), reactions: [] });
    let fileRow = null;
    if (file !== undefined) {
      fileRow = typeof file === 'string' && UUID_RE.test(file) ? q.fileById.get(file) : null;
      if (!fileRow || fileRow.user_id !== req.user.id || fileRow.conv !== conv || fileRow.channel !== channel || !fileRow.complete || fileRow.message_id) {
        return res.status(400).json({ error: 'Arquivo inválido' });
      }
    }
    const msg = {
      id: crypto.randomUUID(),
      channel,
      from: req.user.login,
      to: friend ? friend.login : null,
      ...(server && { server: server.id }),
      data,
      ts: Date.now(),
      cts,
      ...(cid && { cid }),
      reactions: [],
    };
    try {
      tx(() => {
        msg.seq = Number(q.insertMessage.run(msg.id, conv, channel, req.user.id, friend ? friend.id : 0, data, msg.ts, cid, cts).lastInsertRowid);
        if (fileRow) q.linkFile.run(msg.id, fileRow.id);
      });
    } catch (err) {
      const dup = cid && /UNIQUE/i.test(String(err.message)) ? q.messageByCid.get(conv, req.user.id, cid) : null; // duas tentativas ao mesmo tempo
      if (!dup) throw err;
      return res.json({ ...dup, ...(server && { server: server.id }), reactions: [] });
    }
    req.ctx.emit({ type: 'message', message: msg });
    // o push leva o texto ainda cifrado (se couber no limite de ~4 KB do Web Push); o aparelho decifra
    const sealed = data.length <= 2800 ? { data } : {};
    if (friend) { if (friend.id !== req.user.id) pushNotify(friend.id, { type: 'message', from: msg.from, channel, ...sealed }, { urgency: 'high' }); }
    else {
      for (const m of q.membersOf.all(server.id)) {
        if (m.id !== req.user.id) pushNotify(m.id, { type: 'message', from: msg.from, channel, server: server.id, serverName: server.name, ...sealed }, { urgency: 'high' }); // 'high': o Android entrega na hora (com 'normal' o modo Soneca/Doze pode atrasar minutos)
      }
    }
    res.json(msg);
  });

  // Apaga todas as mensagens do canal para todos, de forma permanente (em servidor, só o dono).
  app.delete(base, auth, scope, ownerOnly, (req, res) => {
    const channel = channelOf(req, res);
    if (!channel) return;
    tx(() => wipeChannelMessages(req.ctx.conv, channel));
    req.ctx.emit({ type: 'cleared', channel });
    res.json({});
  });
}

// Transcrição de áudio (Whisper, CPU). O áudio chega em claro (o navegador o decifra/grava localmente),
// é repassado ao serviço interno só na memória e descartado: nada é salvo nem registrado aqui.
// Quem envia a mensagem recebe o texto e o embute na mensagem já cifrada.
let transcribing = 0;
app.post('/api/transcribe', auth, limitTranscribe, express.raw({ type: () => true, limit: MAX_AUDIO_BYTES }), ah(async (req, res) => {
  if (!TRANSCRIBER_URL) return res.status(503).json({ error: 'Transcrição indisponível' });
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Áudio inválido' });
  if (transcribing >= MAX_CONCURRENT_TRANSCRIPTIONS) {
    return res.status(503).json({ error: 'Transcrição ocupada. Tente novamente em instantes.' });
  }
  transcribing++;
  try {
    const level = ['normal', 'alto', 'maximo'].includes(req.query.level) ? req.query.level : 'normal'; // nível de reconhecimento escolhido na conversa
    const r = await fetch(`${TRANSCRIBER_URL}/transcribe?level=${level}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: req.body,
      signal: AbortSignal.timeout(level === 'maximo' ? 3_600_000 : 1_500_000), // áudios de até 20 min: o Whisper leva ~1x a duração (o nível máximo, bem mais)
    });
    if (r.status === 400) return res.status(400).json({ error: 'Áudio inválido' });
    if (!r.ok) throw new Error(`transcriber ${r.status}`);
    const { text, language, segments } = await r.json();
    const segs = Array.isArray(segments)
      ? segments.slice(0, 500).filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && typeof s[2] === 'string')
          .map((s) => [s[0], s[1], s[2].slice(0, 1000)])
      : [];
    res.json({ text: typeof text === 'string' ? text.slice(0, 5000) : '', segments: segs, language });
  } catch (err) {
    console.error('transcrição falhou:', err.message);
    res.status(502).json({ error: 'Falha na transcrição' });
  } finally {
    transcribing--;
  }
}));

// O autor troca o conteúdo cifrado da própria mensagem. Sem `edited` é o ajuste automático do áudio
// (a transcrição chega depois do envio), só por pouco tempo; com `edited` é uma edição do autor, que
// vale a qualquer momento e marca a mensagem como editada.
const MAX_EDIT_AGE_MS = 30 * 60 * 1000; // só vale para edições automáticas (transcrição); a fila do Whisper pode demorar

for (const [base, scope] of MESSAGE_SCOPES) {
  app.patch(`${base}/:id`, auth, scope, limitSend, (req, res) => {
    const row = q.messageOwner.get(req.params.id, req.ctx.conv);
    if (!row || row.from_id !== req.user.id) return res.status(404).json({ error: 'Mensagem não encontrada' });
    const userEdit = req.body?.edited === true;
    if (!userEdit && Date.now() - row.ts > MAX_EDIT_AGE_MS) return res.status(400).json({ error: 'Tempo para editar esgotado' });
    const { data } = req.body ?? {};
    if (typeof data !== 'string' || data === '' || data.length > MAX_CIPHERTEXT) {
      return res.status(400).json({ error: 'Mensagem inválida' });
    }
    const edited = userEdit ? Date.now() : null;
    if (userEdit) q.updateMessageEdited.run(data, edited, req.params.id);
    else q.updateMessageData.run(data, req.params.id);
    req.ctx.emit({ type: 'edited', id: req.params.id, channel: row.channel, data, ...(edited && { edited }) });
    res.json({});
  });

  // Em conversa direta, qualquer um dos dois apaga qualquer mensagem; em servidor, o autor ou quem gerencia.
  app.delete(`${base}/:id`, auth, scope, limitSend, (req, res) => {
    const row = q.messageOwner.get(req.params.id, req.ctx.conv);
    if (!row) return res.status(404).json({ error: 'Mensagem não encontrada' });
    if (row.from_id !== req.user.id && req.ctx.server && !req.ctx.canManage) {
      return res.status(403).json({ error: 'Você só pode apagar suas mensagens' });
    }
    tx(() => {
      q.deleteReactionsOfMessage.run(req.params.id);
      dropFiles(q.fileIdsOfMessage, q.deleteFilesOfMessage, req.params.id);
      q.deleteMessage.run(req.params.id);
    });
    req.ctx.emit({ type: 'deleted', id: req.params.id, channel: row.channel });
    res.json({});
  });

  // Alterna a reação do usuário (adiciona se não tinha, remove se já tinha), como no Discord.
  app.post(`${base}/:id/reactions`, auth, scope, limitSend, (req, res) => {
    const row = q.messageChannel.get(req.params.id, req.ctx.conv);
    if (!row) return res.status(404).json({ error: 'Mensagem não encontrada' });
    const { emoji } = req.body ?? {};
    if (typeof emoji !== 'string' || emoji.length > 16 || !EMOJI_RE.test(emoji)) {
      return res.status(400).json({ error: 'Emoji inválido' });
    }
    if (q.hasReaction.get(req.params.id, req.user.id, emoji)) {
      q.deleteReaction.run(req.params.id, req.user.id, emoji);
    } else {
      const distinct = q.reactionsOfMessage.all(req.params.id).some((r) => r.emoji === emoji);
      if (!distinct && q.countEmojis.get(req.params.id).n >= MAX_EMOJIS_PER_MESSAGE) {
        return res.status(400).json({ error: 'Limite de reações diferentes nesta mensagem' });
      }
      q.insertReaction.run(req.params.id, req.user.id, emoji);
    }
    const reactions = groupReactions(q.reactionsOfMessage.all(req.params.id)).get(req.params.id) ?? [];
    req.ctx.emit({ type: 'reactions', id: req.params.id, channel: row.channel, reactions });
    res.json({ reactions });
  });
}

// ---------- servidores ----------
// Um servidor tem dono, membros e canais (tabela `channels`, com conv `s:<id>`). As mensagens usam
// as mesmas rotas e a mesma criptografia das conversas diretas, com uma chave por servidor.
const MAX_SERVERS_PER_USER = 50; // servidores em que a pessoa participa
const MAX_OWNED_SERVERS = 10;
const MAX_SERVER_MEMBERS = 100;
const MAX_SERVER_NAME = 32;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

const serverInfo = (s) => ({ id: s.id, name: s.name, icon: s.icon, color: s.color, owner: s.owner, iconV: s.iconV ?? s.icon_v ?? null, admin: !!s.admin });
const notifyServers = (logins) => {
  for (const login of new Set(logins)) push(login, { type: 'servers' });
};

app.get('/api/servers', auth, (req, res) => res.json(q.serversOf.all(req.user.id).map(serverInfo)));

app.post('/api/servers', auth, notGuest, limitServers, (req, res) => {
  const { name, icon = '', color } = req.body ?? {};
  const clean = typeof name === 'string' ? name.trim() : '';
  if (clean === '' || clean.length > MAX_SERVER_NAME || CONTROL_CHARS.test(clean)) {
    return res.status(400).json({ error: `Nome inválido (até ${MAX_SERVER_NAME} caracteres)` });
  }
  if (typeof icon !== 'string' || (icon !== '' && (icon.length > 16 || !EMOJI_RE.test(icon)))) {
    return res.status(400).json({ error: 'Ícone inválido' });
  }
  if (typeof color !== 'string' || !COLOR_RE.test(color)) return res.status(400).json({ error: 'Cor inválida' });
  if (q.countOwnedServers.get(req.user.id).n >= MAX_OWNED_SERVERS) {
    return res.status(400).json({ error: `Limite de ${MAX_OWNED_SERVERS} servidores criados` });
  }
  if (q.countServersOf.get(req.user.id).n >= MAX_SERVERS_PER_USER) {
    return res.status(400).json({ error: `Limite de ${MAX_SERVERS_PER_USER} servidores` });
  }
  const server = { id: crypto.randomUUID(), name: clean, icon, color: color.toLowerCase(), owner: req.user.login };
  tx(() => {
    q.insertServer.run(server.id, server.name, server.icon, server.color, req.user.id);
    q.addMember.run(server.id, req.user.id);
  });
  push(req.user.login, { type: 'servers' });
  res.json(server);
});

app.get('/api/servers/:sid', auth, serverCtx, (req, res) => {
  const { server } = req.ctx;
  res.json({
    ...serverInfo({ ...server, owner: q.userById.get(server.owner_id).login }),
    members: q.membersOf.all(server.id).map((m) => m.login),
    admins: q.adminsOf.all(server.id).map((m) => m.login),
  });
});

// Só o dono adiciona, e só amigos dele (quem bloqueou o dono não é amigo, então fica de fora).
app.post('/api/servers/:sid/members', auth, serverCtx, ownerOnly, limitMembers, (req, res) => {
  const { server } = req.ctx;
  // convite por e-mail (ou, por compatibilidade, pelo login). Só amigos entram, e a resposta é a mesma para
  // "e-mail sem conta" e "conta que não é amiga", para não revelar quem tem cadastro.
  const email = normEmail(req.body?.email);
  const target = email ? q.userByEmail.get(email) : typeof req.body?.login === 'string' && q.userByLogin.get(req.body.login);
  if (!target || !q.areFriends.get(req.user.id, target.id)) {
    return res.status(400).json({ error: 'Só é possível adicionar amigos ao servidor (informe o e-mail de um amigo seu)' });
  }
  if (q.isMember.get(server.id, target.id)) return res.status(409).json({ error: 'Já está no servidor' });
  if (q.countMembers.get(server.id).n >= MAX_SERVER_MEMBERS) {
    return res.status(400).json({ error: `Limite de ${MAX_SERVER_MEMBERS} membros` });
  }
  if (q.countServersOf.get(target.id).n >= MAX_SERVERS_PER_USER) {
    return res.status(400).json({ error: 'Este usuário já participa de servidores demais' });
  }
  q.addMember.run(server.id, target.id);
  notifyServers(q.membersOf.all(server.id).map((m) => m.login));
  res.json({});
});

// O dono remove qualquer membro; cada um pode sair sozinho. O dono não sai: apaga o servidor.
app.delete('/api/servers/:sid/members/:login', auth, serverCtx, (req, res) => {
  const { server, canManage } = req.ctx;
  const target = q.userByLogin.get(req.params.login);
  if (!target || !q.isMember.get(server.id, target.id)) return res.status(404).json({ error: 'Membro não encontrado' });
  if (target.id === server.owner_id) return res.status(400).json({ error: 'O dono não pode sair; apague o servidor' });
  const targetAdmin = !!q.memberRole.get(server.id, target.id)?.is_admin;
  // o dono remove qualquer um; admin remove membros comuns (não outros admins); cada um pode sair sozinho
  if (target.id !== req.user.id && (!canManage || (targetAdmin && !req.ctx.isOwner))) return res.status(403).json({ error: 'Só o dono do servidor pode remover um admin' });
  const logins = q.membersOf.all(server.id).map((m) => m.login);
  tx(() => {
    q.removeMember.run(server.id, target.id);
    q.deleteReadsOfUser.run(serverConv(server.id), target.id);
  });
  notifyServers(logins);
  res.json({});
});

// Só o dono define quem é admin (o dono não precisa; admin não promove outros)
app.put('/api/servers/:sid/admins/:login', auth, serverCtx, strictOwner, limitMembers, (req, res) => {
  const { server } = req.ctx;
  const target = q.userByLogin.get(req.params.login);
  if (!target || !q.isMember.get(server.id, target.id)) return res.status(404).json({ error: 'Membro não encontrado' });
  if (target.id === server.owner_id) return res.status(400).json({ error: 'O dono já tem todos os poderes' });
  if (typeof req.body?.admin !== 'boolean') return res.status(400).json({ error: 'Valor inválido' });
  q.setAdmin.run(req.body.admin ? 1 : 0, server.id, target.id);
  notifyServers(q.membersOf.all(server.id).map((m) => m.login));
  res.json({});
});

// Foto do ícone do servidor (como no Discord): só o dono troca; todos os membros veem. JPEG até 100 KB ou GIF (animado ou não) até 1 MB e 512x512.
app.get('/api/servers/:sid/icon', auth, serverCtx, (req, res) => {
  const buf = req.ctx.server.icon_img ? Buffer.from(req.ctx.server.icon_img) : null;
  if (!buf) return res.status(404).json({ error: 'Sem ícone' });
  res.set({ 'Content-Type': buf.toString('latin1', 0, 3) === 'GIF' ? 'image/gif' : 'image/jpeg', 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  res.send(buf);
});
app.put('/api/servers/:sid/icon', auth, serverCtx, ownerOnly, limitAvatar, express.raw({ type: () => true, limit: MAX_AVATAR_GIF_BYTES }), (req, res) => {
  const ok = Buffer.isBuffer(req.body) && ((isJpeg(req.body) && req.body.length <= MAX_AVATAR_BYTES) || isGif(req.body));
  if (!ok) return res.status(400).json({ error: 'Imagem inválida (JPEG até 100 KB, ou GIF até 1 MB e 512×512)' });
  const v = Date.now();
  q.setServerIcon.run(req.body, v, req.ctx.server.id);
  notifyServers(q.membersOf.all(req.ctx.server.id).map((m) => m.login));
  res.json({ v });
});
app.delete('/api/servers/:sid/icon', auth, serverCtx, ownerOnly, limitAvatar, (req, res) => {
  q.setServerIcon.run(null, null, req.ctx.server.id);
  notifyServers(q.membersOf.all(req.ctx.server.id).map((m) => m.login));
  res.json({});
});

app.delete('/api/servers/:sid', auth, serverCtx, strictOwner, (req, res) => {
  const { server, conv } = req.ctx;
  const logins = q.membersOf.all(server.id).map((m) => m.login);
  wipeConversation(conv);
  tx(() => {
    q.deleteNotesOfServer.run(server.id);
    q.deleteServerMembers.run(server.id);
    q.deleteServer.run(server.id);
  });
  notifyServers(logins);
  res.json({});
});

// ---------- notas do servidor ----------
// Qualquer membro cria, edita, move e apaga. Apagar leva junto as notas de dentro. Quem mexe avisa os outros
// pelo WebSocket ({type:'notes', id}); a edição simultânea fica com a última gravação.
const MAX_NOTES = 1000, MAX_NOTE_HEAD = 4096, MAX_NOTE_BODY = 4 * 1024 * 1024;
const limitNotes = rateLimit({ windowMs: MIN, max: 300, key: (req) => req.user.id });
const noteStr = (v, max) => (typeof v === 'string' && v !== '' && v.length <= max ? v : null);
const NOTE_KINDS = new Set(['note', 'board', 'card']);
const COL_RE = /^[\w-]{1,64}$/;
// pai válido para o tipo: nota fica na raiz ou dentro de outra nota; quadro só na raiz; cartão só dentro de um quadro
function noteParentOk(sid, parent, kind = 'note') {
  if (parent === null) return kind !== 'card';
  if (typeof parent !== 'string' || kind === 'board') return false;
  const p = q.noteParent.get(parent, sid);
  return !!p && (kind === 'card' ? p.kind === 'board' : p.kind === 'note');
}

app.get('/api/servers/:sid/notes', auth, serverCtx, (req, res) => res.json(q.notesOf.all(req.ctx.server.id)));

app.get('/api/servers/:sid/notes/:id', auth, serverCtx, (req, res) => {
  const note = q.noteById.get(req.params.id, req.ctx.server.id);
  if (!note) return res.status(404).json({ error: 'Nota não encontrada' });
  res.json(note);
});

app.post('/api/servers/:sid/notes', auth, serverCtx, limitNotes, (req, res) => {
  const sid = req.ctx.server.id, parent = req.body?.parent ?? null, kind = req.body?.kind ?? 'note';
  const col = kind === 'card' ? req.body?.col : null;
  const head = noteStr(req.body?.head, MAX_NOTE_HEAD), body = noteStr(req.body?.body, MAX_NOTE_BODY);
  if (!head || !body || !NOTE_KINDS.has(kind) || (kind === 'card' && (typeof col !== 'string' || !COL_RE.test(col)))) return res.status(400).json({ error: 'Nota inválida (ou grande demais)' });
  if (!noteParentOk(sid, parent, kind)) return res.status(404).json({ error: 'Nota não encontrada' });
  if (q.countNotes.get(sid).n >= MAX_NOTES) return res.status(400).json({ error: `Limite de ${MAX_NOTES} notas e cartões por servidor` });
  const id = crypto.randomUUID(), now = Date.now();
  const pos = typeof req.body?.pos === 'number' && Number.isFinite(req.body.pos) ? req.body.pos : (q.maxNotePos.get(sid, parent).p ?? 0) + 1;
  q.insertNote.run(id, sid, parent, pos, head, body, req.user.id, req.user.id, now, kind, col);
  req.ctx.emit({ type: 'notes', id, from: req.user.login });
  res.json({ id, parent, pos, kind, col, ts: now });
});

app.put('/api/servers/:sid/notes/:id', auth, serverCtx, limitNotes, (req, res) => {
  const sid = req.ctx.server.id;
  // sem body: troca só o head (ex.: renomear colunas do quadro)
  const head = noteStr(req.body?.head, MAX_NOTE_HEAD), body = req.body?.body === undefined ? undefined : noteStr(req.body?.body, MAX_NOTE_BODY);
  if (!head || body === null) return res.status(400).json({ error: 'Nota inválida (ou grande demais)' });
  const cur = q.noteParent.get(req.params.id, sid);
  if (!cur) return res.status(404).json({ error: 'Nota não encontrada' });
  if (cur.locked) return res.status(423).json({ error: 'Nota travada (só leitura)' });
  const now = Date.now();
  if (body === undefined) q.updateNoteHead.run(head, req.user.id, now, req.params.id, sid);
  else q.updateNote.run(head, body, req.user.id, now, req.params.id, sid);
  req.ctx.emit({ type: 'notes', id: req.params.id, from: req.user.login });
  res.json({ ts: now });
});

// mover: novo pai (null = raiz) e posição entre as irmãs. Não deixa colocar uma nota dentro dela mesma ou de uma filha.
app.patch('/api/servers/:sid/notes/:id', auth, serverCtx, limitNotes, (req, res) => {
  const sid = req.ctx.server.id, id = req.params.id, parent = req.body?.parent ?? null, pos = req.body?.pos;
  const cur = q.noteParent.get(id, sid);
  if (!cur) return res.status(404).json({ error: 'Nota não encontrada' });
  const col = cur.kind === 'card' ? req.body?.col : null; // cartão: coluna de destino
  if (cur.kind === 'card' && (typeof col !== 'string' || !COL_RE.test(col))) return res.status(400).json({ error: 'Coluna inválida' });
  if (typeof pos !== 'number' || !Number.isFinite(pos) || !noteParentOk(sid, parent, cur.kind)) return res.status(400).json({ error: 'Posição inválida' });
  for (let p = parent, n = 0; p !== null && n <= MAX_NOTES; p = q.noteParent.get(p, sid)?.parent ?? null, n++) {
    if (p === id) return res.status(400).json({ error: 'Não dá para colocar uma nota dentro dela mesma' });
  }
  q.moveNote.run(parent, pos, col, id, sid);
  req.ctx.emit({ type: 'notes', from: req.user.login });
  res.json({});
});

// quem está com cada nota aberta agora (efêmero, pelo WebSocket): [[login, noteId], ...]
function noteViewersOf(sid) {
  const out = [];
  for (const m of q.membersOf.all(sid)) {
    const seen = new Set();
    for (const ws of sockets.get(m.login) ?? []) {
      const v = ws.noteView;
      if (v?.sid === sid && !seen.has(v.note)) { seen.add(v.note); out.push([m.login, v.note]); }
    }
  }
  return out;
}
function emitNoteViewers(sid) {
  const viewers = noteViewersOf(sid);
  for (const m of q.membersOf.all(sid)) push(m.login, { type: 'noteviewers', server: sid, viewers });
}
function setNoteView(user, ws, m) {
  const now = Date.now();
  if (now - (ws.noteViewAt ?? 0) < 200) return; // no máximo ~5 por segundo
  ws.noteViewAt = now;
  const sid = typeof m.server === 'string' ? m.server : null, note = typeof m.note === 'string' && UUID_RE.test(m.note) ? m.note : null;
  const prev = ws.noteView;
  const next = sid && note && q.isMember.get(sid, user.id) && q.noteParent.get(note, sid) ? { sid, note } : null;
  if (prev?.sid === next?.sid && prev?.note === next?.note) return;
  ws.noteView = next;
  if (prev && prev.sid !== next?.sid) emitNoteViewers(prev.sid);
  if (next) emitNoteViewers(next.sid);
}
app.get('/api/servers/:sid/note-viewers', auth, serverCtx, (req, res) => res.json(noteViewersOf(req.ctx.server.id)));

// cadeado: qualquer membro trava (só leitura, ninguém salva nem apaga) ou destrava
app.post('/api/servers/:sid/notes/:id/lock', auth, serverCtx, limitNotes, (req, res) => {
  const sid = req.ctx.server.id, locked = req.body?.locked ? 1 : 0, now = Date.now();
  if (!q.lockNote.run(locked, req.user.id, now, req.params.id, sid).changes) return res.status(404).json({ error: 'Nota não encontrada' });
  req.ctx.emit({ type: 'notes', id: req.params.id, from: req.user.login });
  res.json({ locked: !!locked, ts: now });
});

// prints e vídeos da nota: sobem cifrados pela rota de arquivos do servidor e aqui ficam presos à nota
// (não somem como envio pendente nem ao limpar um canal; saem junto quando a nota é apagada)
app.post('/api/servers/:sid/notes/:id/files', auth, serverCtx, limitNotes, (req, res) => {
  const sid = req.ctx.server.id, fid = req.body?.fid;
  const note = q.noteParent.get(req.params.id, sid);
  if (!note) return res.status(404).json({ error: 'Nota não encontrada' });
  if (note.locked) return res.status(423).json({ error: 'Nota travada (só leitura)' });
  if (typeof fid !== 'string' || !UUID_RE.test(fid) || !q.linkNoteFile.run(`note:${req.params.id}`, fid, req.ctx.conv, req.user.id).changes) {
    return res.status(400).json({ error: 'Arquivo inválido' });
  }
  res.json({});
});

app.delete('/api/servers/:sid/notes/:id', auth, serverCtx, limitNotes, (req, res) => {
  const sid = req.ctx.server.id;
  const note = q.noteParent.get(req.params.id, sid);
  if (!note) return res.status(404).json({ error: 'Nota não encontrada' });
  const locked = (id) => q.noteParent.get(id, sid)?.locked || q.childNotes.all(id, sid).some((c) => locked(c.id));
  if (locked(req.params.id)) return res.status(423).json({ error: 'Esta nota (ou uma dentro dela) está travada; destrave antes de apagar' });
  tx(() => {
    const drop = (id) => {
      q.childNotes.all(id, sid).forEach((c) => drop(c.id));
      dropFiles(q.fileIdsOfMessage, q.deleteFilesOfMessage, `note:${id}`);
      q.deleteNote.run(id, sid);
    };
    drop(req.params.id);
  });
  req.ctx.emit({ type: 'notes', id: req.params.id, deleted: true, from: req.user.login });
  res.json({});
});

// ---------- ponto de leitura (EPUB) ----------
const FID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const limitReading = rateLimit({ windowMs: MIN, max: 120, key: (req) => req.user.id });
const MAX_READING_ROWS = 500;
app.get('/api/reading/:fid', auth, limitReading, (req, res) => {
  if (!FID_RE.test(req.params.fid)) return res.status(400).json({ error: 'Arquivo inválido' });
  const r = db.prepare('SELECT chapter, frac, ts FROM reading_pos WHERE user_id = ? AND fid = ?').get(req.user.id, req.params.fid);
  res.json(r ? { chapter: Number(r.chapter), frac: Number(r.frac), ts: Number(r.ts) } : {});
});
app.put('/api/reading/:fid', auth, limitReading, (req, res) => {
  const { chapter, frac, ts } = req.body ?? {};
  if (!FID_RE.test(req.params.fid)) return res.status(400).json({ error: 'Arquivo inválido' });
  if (!Number.isInteger(chapter) || chapter < 0 || chapter > 100000 || typeof frac !== 'number' || !(frac >= 0 && frac <= 1)) return res.status(400).json({ error: 'Posição inválida' });
  const when = Number.isFinite(ts) ? Math.min(Math.floor(ts), Date.now() + 60_000) : Date.now();
  db.prepare('INSERT INTO reading_pos (user_id, fid, chapter, frac, ts) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, fid) DO UPDATE SET chapter = excluded.chapter, frac = excluded.frac, ts = excluded.ts WHERE excluded.ts >= reading_pos.ts')
    .run(req.user.id, req.params.fid, chapter, frac, when);
  db.prepare('DELETE FROM reading_pos WHERE user_id = ? AND fid NOT IN (SELECT fid FROM reading_pos WHERE user_id = ? ORDER BY ts DESC LIMIT ?)').run(req.user.id, req.user.id, MAX_READING_ROWS);
  res.json({ ok: true });
});

// ---------- acesso ao Claude (claude-interceptor) ----------
// O navegador fala direto com o claude-interceptor, e quem decide se a pessoa pode é o JWT: aqui ele é emitido (HS256, vale
// 10 min) com o e-mail JÁ CONFIRMADO da conta; o interceptor confere a assinatura e só aceita se esse e-mail estiver na lista
// dele. Sem CLAUDE_JWT_SECRET (mín. 32 caracteres) o recurso fica desligado.
const CLAUDE_JWT_SECRET = process.env.CLAUDE_JWT_SECRET || '';
const CLAUDE_JWT_TTL = 10 * 60;
const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function signJwt(payload) {
  const data = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u(payload)}`;
  return `${data}.${crypto.createHmac('sha256', CLAUDE_JWT_SECRET).update(data).digest('base64url')}`;
}
app.post('/api/claude/token', auth, rateLimit({ windowMs: MIN, max: 60, key: (req) => req.user.id }), (req, res) => {
  if (CLAUDE_JWT_SECRET.length < 32) return res.status(503).json({ error: 'Claude indisponível' });
  const { email, email_verified_at: verified } = req.user;
  if (req.user.guest || !email || !verified) return res.status(403).json({ error: 'Sem e-mail confirmado' });
  const iat = Math.floor(Date.now() / 1000);
  res.json({ token: signJwt({ iss: 'anonymous-messenger', aud: 'claude-interceptor', sub: req.user.login, email, email_verified: true, iat, exp: iat + CLAUDE_JWT_TTL }), exp: iat + CLAUDE_JWT_TTL });
});

// ---------- xadrez ----------
// Convite entre amigos, partida em tempo real (cada jogada é validada aqui) e fim por mate, afogamento, desistência
// ou empate. O estado vai aos dois jogadores pelo WebSocket ({type:'chess', game}); quem reconecta busca a lista.
const limitChess = rateLimit({ windowMs: MIN, max: 240, key: (req) => req.user.id });
const MAX_OPEN_GAMES = 10;
const loginOf = (id) => q.userById.get(id)?.login;

const GAMES = ['chess', 'checkers', 'fight', 'tetris']; // fight e tetris = tempo real: o servidor só guarda convite e resultado
const REALTIME = new Set(['fight', 'tetris']);
function chessView(row) {
  const checkers = row.game === 'checkers', fight = REALTIME.has(row.game), g = fight ? { sans: [] } : checkers ? ck.replay(row.moves) : replay(row.moves);
  const out = {
    id: row.id, game: fight ? row.game : checkers ? 'checkers' : 'chess', white: loginOf(row.white_id), black: loginOf(row.black_id), inviter: loginOf(row.inviter_id), status: row.status,
    result: row.result, reason: row.reason, drawOffer: row.draw_offer ? loginOf(row.draw_offer) : null, moves: g.sans, ts: row.updated_at, created: row.created_at,
  };
  if (fight) return out;
  if (checkers) { // damas: tabuleiro em 64 letras e a lista das jogadas legais (caminho completo, ex.: "c3e5g7")
    if (row.status === 'active' || row.status === 'finished') {
      out.board = g.state.board; out.turn = g.state.turn;
      out.last = g.last ? g.last.path.map(ck.sqName) : null;
      if (row.status === 'active') out.legal = ck.legalMoves(g.state).map(ck.moveStr);
    }
    return out;
  }
  if (row.status === 'active' || row.status === 'finished') {
    out.fen = toFen(g.state); out.turn = g.state.turn; out.check = inCheck(g.state);
    out.last = g.last ? [sqName(g.last.from), sqName(g.last.to)] : null;
    if (row.status === 'active') out.legal = legalMap(g.state);
  }
  return out;
}
function chessEmit(id) {
  const row = q.chessById.get(id), view = chessView(row);
  for (const uid of [row.white_id, row.black_id]) { const l = loginOf(uid); if (l) push(l, { type: 'chess', game: view }); }
  return view;
}
function chessDropBetween(a, b) { // amizade desfeita ou bloqueio: as partidas somem para os dois
  const ids = q.chessIdsBetween.all(a.id, b.id, b.id, a.id).map((r) => r.id);
  if (!ids.length) return;
  q.chessDeleteBetween.run(a.id, b.id, b.id, a.id);
  for (const id of ids) for (const l of [a.login, b.login]) push(l, { type: 'chess', game: { id, status: 'gone' } });
}
function chessGame(req, res) {
  const row = UUID_RE.test(req.params.id) ? q.chessById.get(req.params.id) : null;
  if (!row || (row.white_id !== req.user.id && row.black_id !== req.user.id)) { res.status(404).json({ error: 'Partida não encontrada' }); return null; }
  return row;
}
const chessErr = (res, code, error) => res.status(code).json({ error });

app.get('/api/chess/games', auth, (req, res) => res.json(q.chessOfUser.all(req.user.id, req.user.id, Date.now() - CHESS_KEEP_MS).map(chessView)));

app.post('/api/chess/invite/:login', auth, limitChess, (req, res) => {
  const friend = otherUser(req, res);
  if (!friend) return;
  if (!q.areFriends.get(req.user.id, friend.id)) return chessErr(res, 403, 'Só dá para convidar amigos');
  if (q.chessOpenBetween.get(req.user.id, friend.id, friend.id, req.user.id)) return chessErr(res, 409, 'Já existe uma partida em andamento com essa pessoa');
  if (q.chessCountOpen.get(req.user.id, req.user.id).n >= MAX_OPEN_GAMES || q.chessCountOpen.get(friend.id, friend.id).n >= MAX_OPEN_GAMES) {
    return chessErr(res, 400, 'Partidas em aberto demais');
  }
  const game = req.body?.game ?? 'chess';
  if (!GAMES.includes(game)) return chessErr(res, 400, 'Jogo desconhecido');
  const meWhite = crypto.randomInt(2) === 0, id = crypto.randomUUID(), now = Date.now();
  q.chessInsert.run(id, meWhite ? req.user.id : friend.id, meWhite ? friend.id : req.user.id, req.user.id, 'invited', now, now, game);
  const view = chessEmit(id);
  pushNotify(friend.id, { type: 'chess', from: req.user.login, game }, { ttl: 3600 });
  res.json(view);
});

// convidado aceita ou recusa; quem convidou cancela enquanto ninguém respondeu
for (const [action, who, status] of [['accept', 'invitee', 'active'], ['decline', 'invitee', 'declined'], ['cancel', 'inviter', 'cancelled']]) {
  app.post(`/api/chess/games/:id/${action}`, auth, limitChess, (req, res) => {
    const row = chessGame(req, res);
    if (!row) return;
    if (row.status !== 'invited') return chessErr(res, 409, 'O convite não está mais aberto');
    if ((row.inviter_id === req.user.id) !== (who === 'inviter')) return chessErr(res, 403, who === 'inviter' ? 'Só quem convidou pode cancelar' : 'Só quem foi convidado pode responder');
    q.chessSetStatus.run(status, Date.now(), row.id);
    res.json(chessEmit(row.id));
  });
}

app.post('/api/chess/games/:id/move', auth, limitChess, (req, res) => {
  const row = chessGame(req, res);
  if (!row) return;
  if (row.status !== 'active') return chessErr(res, 409, 'A partida não está em andamento');
  if (REALTIME.has(row.game)) return chessErr(res, 400, 'Este jogo não usa jogadas');
  if (row.game === 'checkers') {
    const g = ck.replay(row.moves);
    if ((g.state.turn === 'w' ? row.white_id : row.black_id) !== req.user.id) return chessErr(res, 409, 'Não é a sua vez');
    const text = req.body?.move, m = ck.validMoveText(text) ? ck.findMove(g.state, text) : null;
    if (!m) return chessErr(res, 400, 'Jogada ilegal');
    const moves = row.moves ? `${row.moves} ${text}` : text, g2 = ck.replay(moves), end = ck.outcome(g2.state, g2.keys), now = Date.now();
    if (end) q.chessFinish.run(moves, end.result, end.reason, now, row.id);
    else q.chessSetMoves.run(moves, now, row.id);
    return res.json(chessEmit(row.id));
  }
  const g = replay(row.moves);
  if ((g.state.turn === 'w' ? row.white_id : row.black_id) !== req.user.id) return chessErr(res, 409, 'Não é a sua vez');
  const m = findMove(g.state, req.body?.move);
  if (!m) return chessErr(res, 400, 'Jogada ilegal');
  const uci = req.body.move, moves = row.moves ? `${row.moves} ${uci}` : uci, g2 = replay(moves), end = outcome(g2.state, g2.keys), now = Date.now();
  if (end) q.chessFinish.run(moves, end.result, end.reason, now, row.id);
  else q.chessSetMoves.run(moves, now, row.id);
  res.json(chessEmit(row.id));
});

app.post('/api/chess/games/:id/resign', auth, limitChess, (req, res) => {
  const row = chessGame(req, res);
  if (!row) return;
  if (row.status !== 'active') return chessErr(res, 409, 'A partida não está em andamento');
  // luta: o fim da partida (nocaute) é informado por quem a viu terminar; qualquer um dos dois pode apontar quem perdeu
  let loser = req.user.id, reason = 'resign';
  if (REALTIME.has(row.game) && req.body?.ko) { // tetris: o primeiro a lotar o tabuleiro perde ('topout')
    const l = q.userByLogin.get(String(req.body.loser ?? ''));
    if (l && (l.id === row.white_id || l.id === row.black_id)) { loser = l.id; reason = row.game === 'tetris' ? 'topout' : 'ko'; }
  }
  q.chessFinish.run(row.moves, row.white_id === loser ? '0-1' : '1-0', reason, Date.now(), row.id);
  res.json(chessEmit(row.id));
});

// empate: propor, aceitar ou recusar a proposta do outro
app.post('/api/chess/games/:id/draw', auth, limitChess, (req, res) => {
  const row = chessGame(req, res);
  if (!row) return;
  if (row.status !== 'active') return chessErr(res, 409, 'A partida não está em andamento');
  const action = req.body?.action, theirs = row.draw_offer && row.draw_offer !== req.user.id, now = Date.now();
  if (action === 'offer' && !theirs) {
    if (row.draw_offer === req.user.id) return chessErr(res, 409, 'Você já propôs empate');
    q.chessSetDrawOffer.run(req.user.id, now, row.id);
  } else if (action === 'accept' || (action === 'offer' && theirs)) { // propor quando o outro já propôs = aceitar
    if (!theirs) return chessErr(res, 409, 'Não há proposta de empate');
    q.chessFinish.run(row.moves, '1/2-1/2', 'agreement', now, row.id);
  } else if (action === 'decline') {
    if (!theirs) return chessErr(res, 409, 'Não há proposta de empate');
    q.chessSetDrawOffer.run(null, now, row.id);
  } else return chessErr(res, 400, 'Ação inválida');
  res.json(chessEmit(row.id));
});

// ---------- GIFs (Klipy) ----------
// Busca e imagens passam pelo servidor: a chave não vai ao navegador e o Klipy nunca vê o IP nem
// o que cada pessoa pesquisa. O GIF escolhido volta ao navegador, que o cifra como qualquer mídia.
const limitGifs = rateLimit({ windowMs: MIN, max: 600, key: (req) => req.user.id });
const gifUser = (id) => crypto.createHash('sha256').update(`${id}:${VAPID_PUBLIC}`).digest('hex').slice(0, 16);

app.get('/api/gifs', auth, limitGifs, ah(async (req, res) => {
  if (!KLIPY_KEY) return res.status(503).json({ error: 'GIFs indisponíveis' });
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 50);
  const url = new URL(`https://api.klipy.com/api/v1/${KLIPY_KEY}/gifs/${query ? 'search' : 'trending'}`);
  if (query) url.searchParams.set('q', query);
  url.searchParams.set('page', page);
  url.searchParams.set('per_page', 24);
  url.searchParams.set('customer_id', gifUser(req.user.id));
  let json;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`klipy ${r.status}`);
    json = await r.json();
  } catch (err) {
    console.error(err.message);
    return res.status(502).json({ error: 'Não foi possível buscar GIFs' });
  }
  // Os GIFs podem ter dezenas de MB; manda o maior tamanho que cabe no limite de uma mensagem.
  const items = (json.data?.data ?? []).flatMap((i) => {
    const file = i.file ?? {};
    const pick = ['md', 'sm', 'xs'].map((s) => file[s]?.gif).find((g) => g?.url && g.size <= MAX_SEND_GIF_BYTES);
    const sm = file.sm?.webp ?? file.sm?.gif ?? file.xs?.gif;
    if (i.type !== 'gif' || !pick || !sm?.url) return [];
    return [{ id: String(i.id), title: String(i.title ?? ''), w: sm.width, h: sm.height, preview: sm.url, src: pick.url }];
  });
  res.json({ items, hasNext: !!json.data?.has_next });
}));

app.get('/api/gifs/media', auth, limitGifs, ah(async (req, res) => {
  let u;
  try { u = new URL(req.query.u); } catch { return res.status(400).json({ error: 'URL inválida' }); }
  if (u.protocol !== 'https:' || u.hostname !== 'static.klipy.com') return res.status(400).json({ error: 'URL inválida' });
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
    const type = r.headers.get('content-type')?.split(';')[0];
    if (!r.ok || !['image/gif', 'image/webp'].includes(type)) throw new Error('mídia inválida');
    if (Number(r.headers.get('content-length')) > MAX_GIF_BYTES) return res.status(413).json({ error: 'GIF grande demais' });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_GIF_BYTES) return res.status(413).json({ error: 'GIF grande demais' });
    res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' });
    res.send(buf);
  } catch (err) {
    console.error(err.message);
    res.status(502).json({ error: 'Não foi possível baixar o GIF' });
  }
}));

// Sinalização de chamadas de áudio (WebRTC). O áudio vai direto entre os navegadores; aqui só
// repassamos convite/oferta/resposta/ICE entre amigos, sem guardar nada.
const CALL_SIGNALS = new Set(['invite', 'accept', 'reject', 'busy', 'end', 'offer', 'answer', 'ice']);
const MAX_SIGNAL = 64 * 1024; // SDP com vídeo pode passar de 10 KB

app.post('/api/call/:friend', auth, limitCall, (req, res) => {
  const friend = friendOf(req, res);
  if (!friend) return;
  const { type, data } = req.body ?? {};
  if (!CALL_SIGNALS.has(type) || (data !== undefined && JSON.stringify(data).length > MAX_SIGNAL)) {
    return res.status(400).json({ error: 'Sinal inválido' });
  }
  push(friend.login, { type: 'call', from: req.user.login, signal: { type, data } });
  if (type === 'invite') pushNotify(friend.id, { type: 'call', from: req.user.login }, { ttl: 30, urgency: 'high' });
  res.json({});
});

// ---------- baixar vídeo/áudio do YouTube pelo link ----------
// É assim que os sites "baixar do YouTube" funcionam: um programa no servidor (yt-dlp) abre o vídeo como um navegador faria, acha o arquivo
// de vídeo/áudio, junta as partes (ffmpeg) e entrega o resultado. Aqui: o pedido cria uma tarefa, o navegador acompanha o andamento e,
// quando termina, baixa o arquivo (que é apagado em seguida). Só links do YouTube, 1 tarefa por pessoa e poucas ao mesmo tempo.
// Se o YouTube bloquear o IP do servidor ("confirme que você não é um robô"), dá para configurar YTDL_COOKIES (arquivo cookies.txt) e/ou YTDL_PROXY.
const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be']);
const YT_ID = /^[\w-]{11}$/;
function ytUrlOf(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== 'https:' || !YT_HOSTS.has(u.hostname.toLowerCase())) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const id = u.hostname.toLowerCase().endsWith('youtu.be') ? parts[0] : u.pathname === '/watch' ? u.searchParams.get('v') : ['shorts', 'embed', 'live', 'v'].includes(parts[0]) ? parts[1] : null;
  return id && YT_ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : null; // sempre a URL canônica: nada do que vem do link é repassado ao programa
}
// Também X/Twitter e Instagram (o yt-dlp entende os três). Sempre se reconstrói a URL canônica a partir dos identificadores validados.
const TW_HOSTS = new Set(['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com']);
const IG_HOSTS = new Set(['instagram.com', 'www.instagram.com']);
function dlUrlOf(raw) {
  const yt = ytUrlOf(raw);
  if (yt) return yt;
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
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
const YTDL_DIR = path.join(os.tmpdir(), 'ytdl');
const YTDL_MAX_ACTIVE = 2, YTDL_TIMEOUT_MS = 12 * 60_000, YTDL_KEEP_MS = 20 * 60_000;
// no início, diz nos logs se o arquivo de cookies está visível dentro do container (só a contagem de linhas; nunca o conteúdo)
if (process.env.YTDL_COOKIES) {
  try { console.log(`downloads: cookies do yt-dlp em ${process.env.YTDL_COOKIES} (${fs.readFileSync(process.env.YTDL_COOKIES, 'utf8').split('\n').filter((l) => l && !l.startsWith('# ')).length} linhas)`); }
  catch (e) { console.log(`downloads: cookies configurados (${process.env.YTDL_COOKIES}) mas ilegíveis: ${e.code ?? e.message}`); }
} else console.log('downloads: sem cookies do yt-dlp (YTDL_COOKIES vazio)');
const ytJobs = new Map(); // id -> { userId, dir, status: 'working'|'done'|'error', file, name, size, error, createdAt, child }
const limitYtdl = rateLimit({ windowMs: 60 * MIN, max: 12, key: (req) => req.user.id });
const ytCleanup = (job) => { try { job.child?.kill('SIGKILL'); } catch {} fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {}); ytJobs.delete(job.id); };
setInterval(() => { const now = Date.now(); for (const j of ytJobs.values()) if (now - j.createdAt > YTDL_KEEP_MS) ytCleanup(j); }, 60_000).unref();

function ytError(stderr) {
  if (/instagram/i.test(stderr) && /login|rate-limit|not available|cookies/i.test(stderr)) return 'O Instagram exige login para este conteúdo. O administrador precisa configurar cookies no servidor.';
  if (/no video|no media|There is no video/i.test(stderr)) return 'Este post não tem vídeo para baixar (só vídeos e áudios podem ser baixados).';
  if (/twitter|x\.com/i.test(stderr) && /protected|sign in|log in|nsfw|age|authorization|guest/i.test(stderr)) return 'O X/Twitter exige login para este post. O administrador precisa configurar cookies no servidor.';
  if (/not a bot|Sign in to confirm/i.test(stderr)) return 'O YouTube bloqueou este servidor (verificação anti-robô). O administrador precisa configurar cookies ou um proxy para o download.';
  if (/Private video|members-only|Join this channel/i.test(stderr)) return 'Este vídeo é privado ou exclusivo para membros.';
  if (/age|confirm your age|inappropriate/i.test(stderr)) return 'Este vídeo exige login por restrição de idade.';
  if (/unavailable|removed|does not exist|not available/i.test(stderr)) return 'Este vídeo não está disponível.';
  if (/does not pass filter|too large|larger than/i.test(stderr)) return 'Vídeo longo ou grande demais (limite: 2 h e 500 MB).';
  return 'Não foi possível baixar este vídeo agora.';
}

app.post('/api/ytdl', auth, notGuest, limitYtdl, (req, res) => {
  const url = dlUrlOf(req.body?.url);
  const kind = req.body?.kind === 'audio' ? 'audio' : 'video';
  if (!url) return res.status(400).json({ error: 'Link inválido (só YouTube, X/Twitter e Instagram)' });
  const mine = [...ytJobs.values()].filter((j) => j.userId === req.user.id && j.status === 'working');
  if (mine.length) return res.status(409).json({ error: 'Você já tem um download em andamento' });
  if ([...ytJobs.values()].filter((j) => j.status === 'working').length >= YTDL_MAX_ACTIVE) return res.status(503).json({ error: 'Servidor ocupado com outros downloads. Tente em instantes.' });
  const id = crypto.randomUUID();
  const dir = path.join(YTDL_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const job = { id, userId: req.user.id, dir, status: 'working', createdAt: Date.now(), kind };
  ytJobs.set(id, job);
  const args = ['--js-runtimes', 'node', '--remote-components', 'ejs:github', '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '20', '--max-filesize', '500M',
    '--match-filter', 'duration<=7200', '--restrict-filenames', '-o', path.join(dir, '%(title).60B.%(ext)s'), '--print', 'after_move:filepath'];
  if (kind === 'audio') args.push('-x', '--audio-format', 'mp3', '--audio-quality', '5');
  // prefere H.264 + AAC (toca em qualquer aparelho); se não houver, o melhor disponível até 720p
  else args.push('-f', 'bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720]+ba/b[height<=720]/b', '--merge-output-format', 'mp4');
  if (process.env.YTDL_COOKIES && fs.existsSync(process.env.YTDL_COOKIES)) {
    // o yt-dlp regrava o arquivo de cookies ao terminar: usa uma cópia (apagada junto com a pasta da tarefa) e deixa o original intacto/somente leitura
    const copy = path.join(dir, 'cookies.txt');
    fs.copyFileSync(process.env.YTDL_COOKIES, copy);
    fs.chmodSync(copy, 0o600);
    args.push('--cookies', copy);
  }
  if (process.env.YTDL_PROXY) args.push('--proxy', process.env.YTDL_PROXY);
  args.push('--', url);
  let out = '', err = '';
  const child = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: dir } });
  job.child = child;
  const timer = setTimeout(() => child.kill('SIGKILL'), YTDL_TIMEOUT_MS);
  child.stdout.on('data', (d) => { out += d; if (out.length > 8192) out = out.slice(-8192); });
  child.stderr.on('data', (d) => { err += d; if (err.length > 16384) err = err.slice(-16384); });
  child.on('error', () => { clearTimeout(timer); job.status = 'error'; job.error = 'O recurso de download não está instalado neste servidor.'; });
  child.on('close', async (code) => {
    clearTimeout(timer);
    const file = out.trim().split('\n').filter(Boolean).pop();
    try {
      if (code !== 0 || !file || !path.resolve(file).startsWith(path.resolve(dir) + path.sep)) throw new Error('falhou');
      const st = await fsp.stat(file);
      job.file = file; job.size = st.size; job.name = path.basename(file); job.status = 'done';
    } catch {
      if (code !== 0) console.error('yt-dlp falhou:', err.split('\n').slice(-3).join(' | ').slice(0, 300));
      job.status = 'error'; job.error = ytError(err);
    }
  });
  res.status(202).json({ id });
});

app.get('/api/ytdl/:id', auth, (req, res) => {
  const job = ytJobs.get(req.params.id);
  if (!job || job.userId !== req.user.id) return res.status(404).json({ error: 'Download não encontrado' });
  res.json({ status: job.status, ...(job.status === 'done' && { name: job.name, size: job.size }), ...(job.status === 'error' && { error: job.error }) });
});

app.get('/api/ytdl/:id/file', auth, (req, res) => {
  const job = ytJobs.get(req.params.id);
  if (!job || job.userId !== req.user.id || job.status !== 'done') return res.status(404).json({ error: 'Arquivo não disponível' });
  const type = job.kind === 'audio' ? 'audio/mpeg' : 'video/mp4';
  res.set({ 'Content-Type': type, 'Content-Length': job.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  const stream = fs.createReadStream(job.file);
  stream.on('error', () => res.destroy());
  res.on('close', () => { if (res.writableFinished) ytCleanup(job); }); // entregue: apaga o arquivo do servidor
  stream.pipe(res);
});

// Sinalização da transmissão de tela ao vivo (WebRTC): o vídeo vai direto do navegador de quem transmite para o de quem assiste; aqui só
// repassamos o pedido, a oferta/resposta e o ICE, sem guardar nada. Em conversa direta só entre amigos; em servidor, só entre membros dele.
const LIVE_SIGNALS = new Set(['req', 'offer', 'answer', 'ice', 'end', 'full']);
app.post('/api/live', auth, limitCall, (req, res) => {
  const { to, server: sid, type, id, vid, data } = req.body ?? {};
  const okStr = (v, n) => typeof v === 'string' && v.length > 0 && v.length <= n;
  if (!LIVE_SIGNALS.has(type) || !okStr(id, 64) || !okStr(to, 100) || (vid !== undefined && !okStr(vid, 64))
      || (sid !== undefined && !okStr(sid, 64)) || (data !== undefined && JSON.stringify(data).length > MAX_SIGNAL)) {
    return res.status(400).json({ error: 'Sinal inválido' });
  }
  const target = q.userByLogin.get(to);
  if (!target || target.id === req.user.id) return res.status(404).json({ error: 'Pessoa não encontrada' });
  const allowed = sid !== undefined ? q.isMember.get(sid, req.user.id) && q.isMember.get(sid, target.id) : q.areFriends.get(req.user.id, target.id);
  if (!allowed) return res.status(403).json({ error: 'Sem permissão' });
  push(target.login, { type: 'live', from: req.user.login, ...(sid !== undefined && { server: sid }), signal: { type, id, ...(vid && { vid }), ...(data !== undefined && { data }) } });
  res.json({});
});

// Sinalização das transferências de arquivo P2P (WebRTC DataChannel). O servidor só repassa a oferta,
// o aceite, o SDP e os candidatos ICE; o arquivo vai direto entre os navegadores e nunca passa por aqui.
// Para "Minhas notas" (friend = você) o sinal chega a todos os seus outros aparelhos/abas.
const P2P_SIGNALS = new Set(['offer', 'accept', 'reject', 'cancel', 'sdp', 'ice', 'fsdp', 'fice']); // fsdp/fice: canal direto do jogo de luta
app.post('/api/p2p/:friend', auth, limitCall, (req, res) => {
  const friend = friendOf(req, res);
  if (!friend) return;
  const { type, id, dev, to, data } = req.body ?? {};
  const okStr = (v, n) => typeof v === 'string' && v.length > 0 && v.length <= n;
  if (!P2P_SIGNALS.has(type) || !okStr(id, 64) || !okStr(dev, 64) || (to !== undefined && !okStr(to, 64))
      || (data !== undefined && JSON.stringify(data).length > MAX_SIGNAL)) {
    return res.status(400).json({ error: 'Sinal inválido' });
  }
  push(friend.login, { type: 'p2p', from: req.user.login, signal: { type, id, dev, ...(to && { to }), ...(data !== undefined && { data }) } });
  res.json({});
});

// Só serviços de push conhecidos: o servidor faz requisições ao endpoint informado.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|jmt17\.google\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;
const MAX_PUSH_SUBS = 10;

app.get('/api/push/key', auth, (req, res) => res.json({ key: VAPID_PUBLIC }));

app.post('/api/push/subscribe', auth, limitRead, (req, res) => {
  const { endpoint, keys } = req.body ?? {};
  let host = '';
  try {
    const u = new URL(endpoint);
    if (u.protocol === 'https:') host = u.hostname;
  } catch {}
  if (
    typeof endpoint !== 'string' || endpoint.length > 1024 || !PUSH_HOSTS.test(host) ||
    typeof keys?.p256dh !== 'string' || keys.p256dh.length > 200 ||
    typeof keys?.auth !== 'string' || keys.auth.length > 100
  ) {
    return res.status(400).json({ error: `Inscrição inválida${host ? ` (${host})` : ''}` });
  }
  if (q.countPushSubs.get(req.user.id).n >= MAX_PUSH_SUBS) q.dropOldestPushSub.run(req.user.id);
  q.upsertPushSub.run(endpoint, req.user.id, keys.p256dh, keys.auth);
  res.json({});
});

app.post('/api/push/unsubscribe', auth, limitRead, (req, res) => {
  if (typeof req.body?.endpoint === 'string') q.deletePushSub.run(req.body.endpoint, req.user.id);
  res.json({});
});

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Requisição grande demais' });
  console.error(err);
  res.status(500).json({ error: 'Erro interno' });
});

// ---------- mascote sincronizado ----------
// Cada pessoa controla o próprio mascote e o navegador manda o estado dele ~15x/s; aqui só validamos
// (amizade/participação no servidor), limpamos os campos e repassamos aos outros. Nada é guardado.
const MASCOT_MODES = new Set(['i', 'r', 'a', 'c', 'd', 'u', 'h', 'x']);
const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
const shortStr = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 64 ? v : null);

function cleanMascot(s) {
  if (!s || typeof s !== 'object') return undefined;
  const x = num(s.x, 0, 1), h = num(s.h, -5000, 5000);
  if (x === null || h === null || !MASCOT_MODES.has(s.m)) return undefined;
  let a = null;
  if (Array.isArray(s.a)) {
    const id = shortStr(s.a[0]), off = num(s.a[1], -5000, 5000);
    if (id && off !== null) a = [id, off];
  }
  return { x, h, m: s.m, v: s.v ? 1 : 0, d: s.d === -1 ? -1 : 1, a, k: s.k === 't' ? 't' : 's' }; // k: personagem (s = Sonic, t = Tails)
}

function relayMascot(user, ws, m) {
  const now = Date.now();
  const channel = shortStr(m.channel);
  if (!channel) return;
  const ev = { type: 'mascot', from: user.login, channel };
  if (m.s === null) ev.s = null; // saiu da conversa
  else if (m.s !== undefined) {
    const s = cleanMascot(m.s);
    if (!s) return;
    ev.s = s;
  }
  const smash = shortStr(m.smash);
  if (smash) ev.smash = smash;
  const r = m.rs; // rings soltas: ids sequenciais, quantidade, posição e semente (todos geram as mesmas rings)
  if (r && typeof r === 'object') {
    const n = num(r.n, 0, 1e9), c = num(r.c, 1, 60), x = num(r.x, 0, 1), y = num(r.y, -3000, 3000), z = num(r.z, 0, 2 ** 31);
    if ([n, c, x, y, z].every((v) => v !== null)) ev.rs = { n: Math.floor(n), c: Math.floor(c), x, y, z: Math.floor(z) };
  }
  if (Array.isArray(m.rt)) { // rings recolhidas (n*100+i)
    const ids = m.rt.slice(0, 20).map((v) => num(v, 0, 1e11)).filter((v) => v !== null).map(Math.floor);
    if (ids.length) ev.rt = ids;
    const ro = shortStr(m.ro); // dono das rings (quem as soltou); sem isso, são de quem enviou
    if (ro) ev.ro = ro;
  }
  const tvm = m.tv; // a TV do palco: id e posição (fração da largura)
  if (tvm && typeof tvm === 'object') { const i = shortStr(tvm.i), x = num(tvm.x, 0, 1); if (i && x !== null) ev.tv = { i, x }; }
  const lt = m.lt; // raio: posição (fração da largura) e semente do desenho
  if (lt && typeof lt === 'object') { const x = num(lt.x, 0, 1), z = num(lt.z, 0, 2 ** 31); if (x !== null && z !== null) ev.lt = { x, z: Math.floor(z) }; }
  const ab = m.ab; // bolinha quicando: posição de saída (fração da largura) e ângulo
  if (ab && typeof ab === 'object') { const x = num(ab.x, 0, 1), a = num(ab.a, 0, 7); if (x !== null && a !== null) ev.ab = { x, a }; }
  const tvd = shortStr(m.tvd); // id da TV destruída
  if (tvd) ev.tvd = tvd;
  const hit = shortStr(m.hit); // login de quem levou a pisada na cabeça (as rings saem dele)
  if (hit) ev.hit = hit;
  if (ev.s === undefined && !ev.smash && !ev.hit && !ev.rs && !ev.rt && !ev.tv && !ev.tvd && !ev.lt && !ev.ab) return;
  // Dois limites separados: posição (~40/s) e eventos pontuais (pisada, quebra, saída; ~10/s). Assim uma pisada
  // enviada logo depois de uma posição não é descartada.
  const pontual = ev.s === null || ev.smash || ev.hit || ev.rs || ev.rt || ev.tv || ev.tvd || ev.lt || ev.ab;
  if (pontual) {
    if (now - (ws.mascotEventAt ?? 0) < 100) return;
    ws.mascotEventAt = now;
  } else {
    if (now - (ws.mascotAt ?? 0) < 25) return;
    ws.mascotAt = now;
  }
  if (typeof m.friend === 'string') {
    const f = q.userByLogin.get(m.friend);
    if (f && f.id !== user.id && q.areFriends.get(user.id, f.id)) push(f.login, { ...ev, with: user.login });
  } else if (typeof m.server === 'string') {
    if (!q.isMember.get(m.server, user.id)) return;
    for (const mem of q.membersOf.all(m.server)) if (mem.login !== user.login) push(mem.login, { ...ev, server: m.server });
  }
}

// ---------- jogo de luta: reserva pelo WebSocket ----------
// O estado dos lutadores vai direto de um navegador ao outro (WebRTC). Se o canal direto não abrir (rede restritiva),
// o estado passa por aqui: só repassamos a quem está na mesma partida ativa, com campos limpos e sem guardar nada.
function relayFight(user, ws, m) {
  const now = Date.now();
  if (now - (ws.fightAt ?? 0) < 15) return;
  const gid = typeof m.game === 'string' && UUID_RE.test(m.game) ? m.game : null;
  if (!gid || !m.d || typeof m.d !== 'object' || Array.isArray(m.d)) return;
  let c = ws.fightGame;
  if (!c || c.id !== gid || now > c.until) {
    const row = q.chessById.get(gid);
    if (!row || !REALTIME.has(row.game) || row.status !== 'active' || (row.white_id !== user.id && row.black_id !== user.id)) return;
    c = ws.fightGame = { id: gid, peer: loginOf(row.white_id === user.id ? row.black_id : row.white_id), until: now + 5000 };
  }
  const d = {};
  let n = 0;
  for (const [k, v] of Object.entries(m.d)) {
    if (++n > 16 || k.length > 4) return;
    if (typeof v === 'number' && Number.isFinite(v)) d[k] = v;
    else if (typeof v === 'boolean') d[k] = v;
    else if (typeof v === 'string' && v.length <= 12) d[k] = v;
    else if (Array.isArray(v) && v.length <= 24 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) d[k] = v; // tetris manda o tabuleiro (20 linhas)
    else return;
  }
  ws.fightAt = now;
  if (c.peer) push(c.peer, { type: 'fight', from: user.login, game: gid, d });
}

// ---------- WebSocket (autenticado pelo cookie da sessão, sem token na URL) ----------
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

server.on('upgrade', (req, socket, head) => {
  const reject = (status) => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };
  if (new URL(req.url, 'http://x').pathname !== '/ws') return reject('404 Not Found');
  if (!sameOrigin(req)) return reject('403 Forbidden');
  const session = sessionFrom(req.headers.cookie);
  if (!session) return reject('401 Unauthorized');
  if ((sockets.get(session.user.login)?.size ?? 0) >= MAX_SOCKETS_PER_USER) return reject('429 Too Many Requests');
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.sid = session.sid;
    ws.platform = new URL(req.url, 'http://x').searchParams.get('p') === 'mobile' ? 'mobile' : 'desktop';
    ws.alive = true;
    const { login } = session.user;
    if (!sockets.has(login)) sockets.set(login, new Set());
    const wasOnline = sockets.get(login).size > 0;
    sockets.get(login).add(ws);
    updatePlatform(session.user);
    if (offlineTimers.has(login)) { clearTimeout(offlineTimers.get(login)); offlineTimers.delete(login); }
    else if (!wasOnline) announcePresence(session.user, true);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw) => { // o cliente informa se está ausente e o estado do mascote (efêmero)
      if (raw.length > 800) return;
      try {
        const m = JSON.parse(raw);
        if (raw.length > 400 && m?.type !== 'fight') return; // só o estado dos jogos (tetris leva o tabuleiro) passa de 400 bytes
        if (m?.type === 'idle' && typeof m.idle === 'boolean') { ws.idle = m.idle; updateIdle(session.user); }
        else if (m?.type === 'busy' && typeof m.busy === 'boolean') {
          // ao conectar, o aparelho manda o que tinha salvo (init); se a pessoa já está online em outro aparelho, vale o estado do servidor
          if (m.init && (sockets.get(login)?.size ?? 0) > 1) ws.send(JSON.stringify({ type: 'busy', login, busy: busyNow.has(login) }));
          else setBusy(session.user, m.busy);
        }
        else if (m?.type === 'viewing') setViewing(session.user, ws, m.with);
        else if (m?.type === 'mascot') relayMascot(session.user, ws, m);
        else if (m?.type === 'fight') relayFight(session.user, ws, m);
        else if (m?.type === 'noteview') setNoteView(session.user, ws, m);
      } catch {}
    });
    ws.on('close', () => {
      const wasViewing = ws.viewing;
      if (ws.noteView) { const sid = ws.noteView.sid; ws.noteView = null; emitNoteViewers(sid); }
      const set = sockets.get(login);
      set.delete(ws);
      if (wasViewing) refreshViewing(session.user, wasViewing);
      if (set.size > 0) { updatePlatform(session.user); return updateIdle(session.user); }
      sockets.delete(login);
      idleNow.delete(login);
      busyNow.delete(login);
      mobileNow.delete(login);
      offlineTimers.set(login, setTimeout(() => {
        offlineTimers.delete(login);
        if (!sockets.has(login)) announcePresence(session.user, false);
      }, 5000));
    });
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30_000).unref();

server.listen(PORT, () => console.log(`backend on :${PORT}`));
