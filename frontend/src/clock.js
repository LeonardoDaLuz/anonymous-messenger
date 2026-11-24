// Relógio alinhado ao do servidor: o horário de criação de cada mensagem (cts) é medido no navegador, mas corrigido pela diferença
// entre o relógio do aparelho e o do servidor, para que aparelhos com a hora errada não embaralhem a ordem da conversa.
// O ajuste é refeito várias vezes (ao entrar, a cada poucos minutos, ao voltar para a aba ou à internet): vários pedidos curtos e vale o de menor
// tempo de ida e volta, que é o mais preciso. O horário das mensagens é sempre `nowTs()`, nunca o relógio cru do aparelho.
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
let offset = 0, synced = false, running = false, started = false, last = 0;
export const nowTs = () => Date.now() + offset;
export const clockSynced = () => synced;

// uma amostra: { rtt, off } (off = servidor - aparelho)
async function sample() {
  const p0 = performance.now(), w0 = Date.now();
  const res = await fetch(`${basePath}/api/time`, { cache: 'no-store' });
  const j = await res.json();
  const rtt = performance.now() - p0;
  if (!res.ok || !Number.isFinite(j.now)) throw new Error('time');
  return { rtt, off: Math.round(j.now - (w0 + rtt / 2)) }; // o servidor leu o relógio mais ou menos no meio da ida e volta
}

// várias amostras; fica com a mais rápida (menos erro por atraso de rede)
export async function syncNow(n = 5) {
  if (running) return;
  running = true;
  try {
    let best = null;
    for (let i = 0; i < n; i++) {
      try { const s = await sample(); if (!best || s.rtt < best.rtt) best = s; } catch { break; }
      if (best && best.rtt < 40) break; // já está bom
    }
    if (best && best.rtt < 5000) { offset = best.off; synced = true; last = Date.now(); }
  } finally { running = false; }
}

// chamada pelo login: sincroniza já e mantém sincronizado
export function startClockSync() {
  if (started) return;
  started = true;
  syncNow();
  const again = () => { if (Date.now() - last > 20_000) syncNow(3); };
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(3); }, 5 * 60_000);
  window.addEventListener('online', () => syncNow(3));
  window.addEventListener('focus', again);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') again(); });
}

// compatível com o /me (primeira estimativa, antes da primeira rodada de amostras)
export function syncClock(serverNow, sentAt, receivedAt) {
  if (!Number.isFinite(serverNow) || synced) return;
  offset = Math.round(serverNow - (sentAt + receivedAt) / 2);
}
