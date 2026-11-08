// "Chamar atenção" estilo MSN: balança a tela e toca um zumbido (sintetizado, sem arquivo de áudio).
import { quiet } from './speech.js';

export function shakeScreen() {
  const root = document.getElementById('root');
  if (root && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.remove('nudge');
    void root.offsetWidth; // reinicia a animação se já estava balançando
    root.classList.add('nudge');
    setTimeout(() => root.classList.remove('nudge'), 900);
  }
  try { navigator.vibrate?.([200, 100, 200, 100, 200, 100, 300]); } catch {} // não pede permissão; só Android/Chrome e depois de o usuário já ter tocado na página
  if (quiet.on) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const t0 = ctx.currentTime;
    for (let i = 0; i < 4; i++) { // quatro "bzzt" curtos
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.value = 110 + (i % 2) * 40;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.18 + 0.14);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + i * 0.18);
      o.stop(t0 + i * 0.18 + 0.16);
    }
    setTimeout(() => ctx.close().catch(() => {}), 1200);
  } catch {}
}
