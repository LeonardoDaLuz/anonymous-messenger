// Ponte entre o WebSocket do App e o mascote. Os eventos chegam ~15x/s, então ficam fora do estado do React:
// o App chama `emit` com o que chega e põe em `send` a função que escreve no socket (null = desconectado).
const listeners = new Set();

export const mascotBus = {
  send: null,
  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  emit(ev) { listeners.forEach((fn) => fn(ev)); },
};
