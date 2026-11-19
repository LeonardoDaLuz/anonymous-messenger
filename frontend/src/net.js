// Estado da conexão: sem internet no aparelho (navigator.onLine) ou sem o WebSocket do servidor. Só o que o servidor responder como
// "sessão inválida" (HTTP 401) leva à tela de login; estar offline NUNCA desloga.
import { useSyncExternalStore } from 'react';

let state = { browser: typeof navigator === 'undefined' ? true : navigator.onLine, ws: null }; // ws: null = ainda conectando
const subs = new Set();
const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => set({ browser: true }));
  window.addEventListener('offline', () => set({ browser: false }));
}
export const net = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => state,
  setWs: (up) => set({ ws: up }),
};
export const useNet = () => useSyncExternalStore(net.subscribe, net.get);
