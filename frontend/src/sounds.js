// Sons prontos (risada, efeitos...) de cada usuário, guardados neste navegador (IndexedDB).
// Enviar um som manda uma mensagem de áudio normal, cifrada como as outras.
export const MAX_SOUND_BYTES = 2 * 1024 * 1024;
export const MAX_SOUND_SECONDS = 30;
const ALLOWED = /^audio\/(webm|ogg|mp4|mpeg|wav|aac|x-m4a)$/;

const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open('am-sounds', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('sounds', { keyPath: 'id' }).createIndex('me', 'me');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const run = async (mode, fn) => {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('sounds', mode);
      const out = fn(tx.objectStore('sounds'));
      tx.oncomplete = () => resolve(out?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
};

export const listSounds = (me) => run('readonly', (s) => s.index('me').getAll(me)).then((l) => (l || []).sort((a, b) => a.ts - b.ts));
export const removeSound = (id) => run('readwrite', (s) => s.delete(id));

const durationOf = (blob) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(blob);
  const a = new Audio();
  a.preload = 'metadata';
  a.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(a.duration); };
  a.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não foi possível ler este áudio')); };
  a.src = url;
});

export async function addSound(me, file) {
  const type = file.type === 'audio/x-wav' ? 'audio/wav' : file.type === 'audio/mp3' ? 'audio/mpeg' : file.type;
  if (!ALLOWED.test(type)) throw new Error('Formato não suportado (use mp3, wav, ogg, m4a ou webm)');
  if (file.size > MAX_SOUND_BYTES) throw new Error('Som grande demais (máximo 2 MB)');
  const blob = new Blob([file], { type });
  const duration = await durationOf(blob);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Não foi possível ler este áudio');
  if (duration > MAX_SOUND_SECONDS) throw new Error(`Som longo demais (máximo ${MAX_SOUND_SECONDS}s)`);
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 30) || 'som';
  const sound = { id: crypto.randomUUID(), me, name, blob, duration, ts: Date.now() };
  await run('readwrite', (s) => s.put(sound));
  return sound;
}
