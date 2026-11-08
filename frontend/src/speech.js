// Leitura em voz alta das mensagens que chegam, com o sintetizador de voz do sistema (Web Speech).
// Cada amigo ganha uma voz sorteada na primeira vez que fala e a mantém depois (fica neste navegador).
export const speechSupported = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';

const storeKey = (me) => `am:voices:${me}`;
const load = (me) => { try { return JSON.parse(localStorage.getItem(storeKey(me))) || {}; } catch { return {}; } };
const save = (me, v) => { try { localStorage.setItem(storeKey(me), JSON.stringify(v)); } catch {} };

// Comportamento por conversa (amigo ou servidor), desligado por padrão: { speak, audio }.
const behaviorKey = (me) => `am:behavior:${me}`;
export const loadBehavior = (me) => { try { return JSON.parse(localStorage.getItem(behaviorKey(me))) || {}; } catch { return {}; } };
export const saveBehavior = (me, all) => { try { localStorage.setItem(behaviorKey(me), JSON.stringify(all)); } catch {} };

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function voiceFor(me, friend) {
  const voices = speechSynthesis.getVoices();
  const all = load(me);
  let v = all[friend];
  const found = v && voices.find((x) => x.voiceURI === v.uri);
  if (found) return { voice: found, pitch: v.pitch, rate: v.rate };
  if (!voices.length) return { voice: null, pitch: 1, rate: 1 };
  const pt = voices.filter((x) => /^pt/i.test(x.lang));
  const voice = pick(pt.length ? pt : voices);
  // poucas vozes no sistema: o tom/velocidade sorteados ajudam a diferenciar os amigos
  v = { uri: voice.voiceURI, pitch: +(0.8 + Math.random() * 0.5).toFixed(2), rate: +(0.95 + Math.random() * 0.2).toFixed(2) };
  all[friend] = v;
  save(me, all);
  return { voice, pitch: v.pitch, rate: v.rate };
}

// Fala e áudios entram na mesma fila, para nunca tocarem um por cima do outro.
let queue = Promise.resolve();
let epoch = 0; // stopSpeaking() invalida o que ainda estava na fila
const enqueue = (task) => {
  const mine = epoch;
  queue = queue.then(() => (mine === epoch ? task() : undefined)).catch(() => {});
};

const live = new Set();
export function speak(me, friend, text) {
  if (!speechSupported || !text) return;
  const clean = text.replace(/https?:\/\/\S+/g, ' link ').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!clean) return;
  enqueue(() => new Promise((resolve) => {
    const { voice, pitch, rate } = voiceFor(me, friend);
    const u = new SpeechSynthesisUtterance(clean);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'pt-BR';
    u.pitch = pitch;
    u.rate = rate;
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(guard); resolve(); } };
    // alguns navegadores às vezes não disparam onend; sem isto a fila inteira travaria
    const guard = setTimeout(finish, 5000 + clean.length * 150);
    u.onend = u.onerror = finish;
    live.add(u); // o navegador pode coletar a fala (e perder o onend) se ninguém a referenciar
    u.addEventListener('end', () => live.delete(u));
    u.addEventListener('error', () => live.delete(u));
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
  }));
}

// Toca o áudio recebido (data URL). Só vale com a tela ligada; se o navegador bloquear o autoplay, desiste.
export function playAudio(src) {
  enqueue(() => new Promise((resolve) => {
    const a = new Audio(src);
    a.onended = a.onerror = resolve;
    a.play().catch(resolve);
  }));
}

export const stopSpeaking = () => { epoch++; if (speechSupported) speechSynthesis.cancel(); };
