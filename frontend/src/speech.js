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

// Fala e áudios entram numa só fila, para nunca tocarem um por cima do outro. A fila é agrupada por pessoa:
// enquanto houver itens de quem está "com a palavra", só os dele tocam (na ordem em que chegaram); só quando
// acabam passa para a pessoa que chegou primeiro na fila. Assim as vozes não se misturam.
const items = []; // { user, run(setCancel) => Promise }
let running = false;
let activeUser = null;
let cancelCurrent = null;
let manual = null; // áudio tocado à mão num balão do chat: a fila espera ele acabar

const manualBusy = () => !!manual && !manual.paused && !manual.ended;
function pump() {
  if (running || quiet.on || manualBusy()) return;
  if (!items.length) { activeUser = null; return; }
  let i = activeUser == null ? -1 : items.findIndex((x) => x.user === activeUser);
  if (i < 0) i = 0;
  const [it] = items.splice(i, 1);
  activeUser = it.user;
  running = true;
  Promise.resolve()
    .then(() => it.run((c) => { cancelCurrent = c; }))
    .catch(() => {})
    .finally(() => { running = false; cancelCurrent = null; pump(); });
}
const enqueue = (user, run) => { items.push({ user: user ?? '', run }); pump(); };
// corta o que a fila está tocando agora (o item é descartado)
const interruptCurrent = () => { try { cancelCurrent?.(); } catch {} };

// Áudio tocado à mão: para qualquer outro (da fila ou de outro balão) e a fila só volta quando ele acabar.
export function claimManual(a) {
  if (manual && manual !== a) manual.pause();
  manual = a;
  interruptCurrent();
}
export function releaseManual(a) {
  if (manual === a) manual = null;
  pump();
}

const live = new Set();
// Gravando uma mensagem de voz: nada toca (fala, áudios recebidos, sons do mascote) para não vazar no microfone.
export const quiet = { on: false };
let playingNow = null;

export function speak(me, friend, text, max = 300) {
  if (quiet.on || !speechSupported || !text) return;
  const clean = text.replace(/https?:\/\/\S+/g, ' link ').replace(/\s+/g, ' ').trim().slice(0, max);
  if (!clean) return;
  enqueue(friend, (setCancel) => new Promise((resolve) => {
    const { voice, pitch, rate } = voiceFor(me, friend);
    const u = new SpeechSynthesisUtterance(clean);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'en-US';
    u.pitch = pitch;
    u.rate = rate;
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(guard); resolve(); } };
    setCancel(() => { speechSynthesis.cancel(); finish(); });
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
export function playAudio(src, user) {
  if (quiet.on) return;
  enqueue(user, (setCancel) => new Promise((resolve) => {
    const a = new Audio(src);
    playingNow = a;
    setCancel(() => { a.pause(); resolve(); });
    a.onended = a.onerror = resolve;
    a.play().catch(resolve);
  }));
}

export const stopSpeaking = () => { items.length = 0; interruptCurrent(); if (speechSupported) speechSynthesis.cancel(); };
// Liga/desliga o silêncio e, ao ligar, corta tudo o que está tocando agora.
export function setQuiet(on) {
  quiet.on = on;
  if (!on) return;
  stopSpeaking();
  try { playingNow?.pause(); } catch {}
  document.querySelectorAll('.voice audio').forEach((a) => a.pause());
}
