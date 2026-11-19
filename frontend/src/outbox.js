// Caixa de saída: toda mensagem (texto, áudio, imagem pequena, sticker...) entra aqui antes de ir ao servidor. Ela aparece na conversa
// na hora (com o status de envio) e, se o envio falhar, é reenviada sozinha até chegar. O envio é idempotente (o `cid` da mensagem
// identifica a tentativa), então reenviar nunca duplica. A fila fica guardada no IndexedDB: sobrevive a fechar a aba e recarregar.
//
// Intervalos entre tentativas: 3 s, 10 s, 30 s, 2 min, 5 min e depois sempre 5 min, até 7 dias; depois disso a mensagem é marcada como
// não enviada. Quando a internet volta (evento "online") ou o WebSocket reconecta, a espera é pulada e tenta de novo na hora.
import { convApi } from './api.js';
import { nowTs } from './clock.js';

const DB = 'am-outbox', STORE = 'items';
const WAITS = [3_000, 10_000, 30_000, 120_000, 300_000];
const MAX_AGE_MS = 7 * 24 * 3600_000;
const RETRIABLE = new Set([401, 408, 425, 429, 500, 502, 503, 504]);

const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'cid' }).createIndex('me', 'me');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const out = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(out?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
const persist = (it) => run('readwrite', (s) => s.put({ ...it })).catch(() => {});
const forget = (cid) => run('readwrite', (s) => s.delete(cid)).catch(() => {});

let me = null, timer = 0, busy = false;
const items = new Map(); // cid -> item
const waiters = new Map(); // cid -> { resolve, reject } (só enquanto a página que enviou está aberta)
const subs = new Set();
let snap = [];
const emit = () => { snap = [...items.values()].sort((a, b) => a.cts - b.cts); subs.forEach((f) => f()); };

function schedule() {
  clearTimeout(timer);
  if (!me) return;
  const due = [...items.values()].filter((i) => i.state !== 'failed' && i.state !== 'sending').map((i) => i.nextAt);
  if (!due.length) return;
  timer = setTimeout(pump, Math.max(0, Math.min(...due) - Date.now()));
}

async function pump() {
  if (busy || !me) return;
  busy = true;
  try {
    for (;;) {
      const next = [...items.values()].filter((i) => i.me === me && i.state !== 'failed' && i.nextAt <= Date.now()).sort((a, b) => a.cts - b.cts)[0];
      if (!next) break;
      await attempt(next);
    }
  } finally { busy = false; schedule(); }
}

async function attempt(it) {
  it.state = 'sending';
  emit();
  try {
    const msg = await convApi(it.target).send(it.channel, it.data, undefined, { cid: it.cid, cts: it.cts });
    items.delete(it.cid);
    forget(it.cid);
    emit();
    waiters.get(it.cid)?.resolve(msg); waiters.delete(it.cid);
  } catch (err) {
    it.attempts += 1;
    const expired = Date.now() - it.createdAt > MAX_AGE_MS;
    if ((err.status && !RETRIABLE.has(err.status)) || expired) {
      it.state = 'failed';
      it.error = expired ? 'Não foi possível enviar em 7 dias' : err.message;
      waiters.get(it.cid)?.reject(err); waiters.delete(it.cid);
    } else {
      it.state = 'waiting';
      it.nextAt = Date.now() + WAITS[Math.min(it.attempts - 1, WAITS.length - 1)];
    }
    persist(it);
    emit();
  }
}

const retryAll = () => { for (const i of items.values()) if (i.state === 'waiting') i.nextAt = Date.now(); schedule(); };
window.addEventListener('online', retryAll);

export const outbox = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => snap,
  // chamado ao entrar na conta: retoma o que ficou pendente desde a última vez
  async start(login) {
    me = login;
    items.clear();
    let saved = [];
    try { saved = (await run('readonly', (s) => s.index('me').getAll(login))) || []; } catch {}
    if (me !== login) return;
    for (const it of saved) {
      if (Date.now() - it.createdAt > MAX_AGE_MS && it.state !== 'failed') { it.state = 'failed'; it.error = 'Não foi possível enviar em 7 dias'; persist(it); }
      if (it.state === 'sending' || it.state === 'queued') { it.state = 'waiting'; it.nextAt = Date.now(); }
      items.set(it.cid, it);
    }
    emit();
    schedule();
  },
  stop() { me = null; clearTimeout(timer); items.clear(); emit(); },
  // devolve na hora: { cid, cts, delivered } (delivered resolve com a mensagem do servidor quando chegar lá)
  enqueue({ target, channel, data }) {
    const cid = crypto.randomUUID();
    const now = Date.now();
    const it = { cid, me, target, channel, data, cts: nowTs(), createdAt: now, attempts: 0, nextAt: now, state: 'queued' };
    items.set(cid, it);
    persist(it);
    const delivered = new Promise((resolve, reject) => waiters.set(cid, { resolve, reject }));
    delivered.catch(() => {});
    emit();
    schedule();
    return { cid, cts: it.cts, delivered };
  },
  retryNow(cid) {
    const it = items.get(cid);
    if (!it || it.state === 'sending') return;
    if (it.state === 'failed') { it.createdAt = Date.now(); it.attempts = 0; } // "tentar de novo" manual recomeça a contagem dos 7 dias
    it.state = 'waiting'; it.nextAt = Date.now(); it.error = undefined;
    persist(it);
    schedule();
    emit();
  },
  cancel(cid) {
    if (!items.delete(cid)) return;
    forget(cid);
    waiters.get(cid)?.reject(new Error('cancelada')); waiters.delete(cid);
    emit();
  },
  // a mensagem chegou pelo WebSocket (por exemplo, o pedido passou mas a resposta se perdeu): já está entregue
  confirm(msg) {
    const it = items.get(msg?.cid);
    if (!it) return;
    items.delete(it.cid);
    forget(it.cid);
    emit();
    waiters.get(it.cid)?.resolve(msg); waiters.delete(it.cid);
  },
  retryAll,
};
