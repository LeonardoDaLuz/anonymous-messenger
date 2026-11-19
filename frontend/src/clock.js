// Relógio alinhado ao do servidor: o horário de criação de cada mensagem (cts) é medido no navegador, mas corrigido pela diferença
// entre o relógio do aparelho e o do servidor, para que aparelhos com a hora errada não embaralhem a ordem da conversa.
let offset = 0;
export const nowTs = () => Date.now() + offset;
export function syncClock(serverNow, sentAt, receivedAt) {
  if (!Number.isFinite(serverNow)) return;
  offset = Math.round(serverNow - (sentAt + receivedAt) / 2); // desconta metade do tempo de ida e volta
}
