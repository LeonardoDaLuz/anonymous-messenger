// Só uma coisa toca por vez no chat: ao começar um áudio ou vídeo, o que estava tocando é pausado (e a leitura em voz alta também
// espera). Transmissões ao vivo (câmera, chamada, tela compartilhada) nunca são pausadas por aqui.
import { claimManual } from './speech.js';

const loose = new Set(); // Audio() criados fora da página (prévias de sons): não aparecem no document.querySelectorAll
const live = (m) => !!m.srcObject;

export function claimPlayback(cur) {
  if (!cur || live(cur)) return;
  for (const m of [...document.querySelectorAll('audio, video'), ...loose]) {
    if (m !== cur && !m.paused && !m.ended && !live(m)) m.pause();
  }
  claimManual(cur); // para a leitura em voz alta e avisa que há algo tocando
}
export function trackPlayback(el) {
  loose.add(el);
  el.addEventListener('ended', () => loose.delete(el), { once: true });
  el.addEventListener('pause', () => { if (el.ended) loose.delete(el); });
}

// o evento "play" não borbulha, mas dá para ouvi-lo na fase de captura: vale para qualquer <audio>/<video> da página
document.addEventListener('play', (e) => { if (e.target instanceof HTMLMediaElement) claimPlayback(e.target); }, true);
