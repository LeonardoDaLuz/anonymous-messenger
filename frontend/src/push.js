import { api } from './api.js';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let pushActive = false; // com Web Push ativo, quem avisa é o service worker (vale também com o app fechado)

const toBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '=')), (c) => c.charCodeAt(0));

// Pede a permissão de notificação se ainda não foi dada (a inscrição é feita por syncPush). Devolve a permissão.
export async function enablePush() {
  if (!('Notification' in window)) return 'denied';
  return Notification.permission === 'default' ? Notification.requestPermission() : Notification.permission;
}

// Garante que a inscrição do navegador existe e pertence ao usuário logado.
// Devolve '' se o push está ativo, ou o motivo de não estar (o aviso com o app fechado depende dele).
export async function syncPush() {
  pushActive = false;
  if (!('Notification' in window)) return 'This browser does not support notifications.';
  if (!supported) {
    return /iPhone|iPad/.test(navigator.userAgent)
      ? 'On iPhone/iPad, install the app on the Home Screen to receive alerts while it is closed.'
      : 'This browser does not support alerts while the app is closed.';
  }
  if (Notification.permission !== 'granted') return '';
  try {
    const key = toBytes((await api.pushKey()).key);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // inscrição criada com outra chave VAPID (ex.: servidor recriado) não recebe nada: refaz
    const old = sub?.options?.applicationServerKey;
    if (sub && old && (old.byteLength !== key.length || new Uint8Array(old).some((v, i) => v !== key[i]))) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api.pushSubscribe(sub.toJSON());
    pushActive = true;
    return '';
  } catch (err) {
    return `Could not enable alerts while the app is closed (${err?.message || err?.name || 'error'}).`;
  }
}

// Ao sair, o aparelho deixa de receber os avisos deste usuário.
export async function disablePush() {
  pushActive = false;
  if (!supported) return;
  try {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) await api.pushUnsubscribe(sub.endpoint);
  } catch {}
}

// Aviso gerado pela própria página (sem push). `new Notification` não funciona no Android,
// então passa pelo service worker.
// Aviso gerado aqui no app (não veio de um push do servidor): aparece mesmo com o push ativo.
export async function notifyLocal(title, options) { // true se o aviso foi exibido
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, { icon: 'icon-192.png', ...options });
    return true;
  } catch {
    try { new Notification(title, options); return true; } catch { return false; }
  }
}

export async function notify(title, options) {
  if (pushActive || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, { icon: 'icon-192.png', ...options });
  } catch {
    try { new Notification(title, options); } catch {}
  }
}
