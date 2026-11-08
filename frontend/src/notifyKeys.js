// Chaves para o service worker decifrar o texto das notificações com o app fechado.
// Guardamos só a chave AES derivada (CryptoKey não extraível) no IndexedDB, nunca a senha digitada;
// ela não sai do navegador. O servidor só repassa o texto cifrado no push e nunca o vê decifrado.
import { deriveKey } from './crypto.js';

const DB = 'am-keys';
const STORE = 'keys';

const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = resolve;
  tx.onerror = tx.onabort = () => reject(tx.error);
});

// `secrets` é o mapa da tela: login do amigo ou "\u0001<id do servidor>" -> senha da conversa.
export async function syncNotifyKeys(me, secrets) {
  try {
    const entries = [];
    for (const [k, secret] of Object.entries(secrets)) {
      if (!secret) continue;
      if (k.startsWith('\u0001')) {
        const salt = `server:${k.slice(1)}`;
        entries.push([salt, await deriveKey(secret, salt, salt)]);
      } else {
        entries.push([`dm:${k}`, await deriveKey(secret, me, k)]);
      }
    }
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    for (const [id, key] of entries) tx.objectStore(STORE).put(key, id);
    await done(tx);
    db.close();
  } catch {}
}

export const clearNotifyKeys = () => syncNotifyKeys('', {});
