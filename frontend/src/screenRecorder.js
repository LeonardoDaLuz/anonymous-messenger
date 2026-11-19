// Gravação da tela (do próprio usuário, sempre com a janela de permissão do navegador). O navegador pergunta o que gravar (aba, janela ou
// tela inteira) e mostra o aviso de "compartilhando a tela" enquanto durar; o site não consegue gravar nada escondido.
const TYPES = [
  ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'mp4'], ['video/mp4', 'video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'video/webm', 'webm'], ['video/webm;codecs=vp8,opus', 'video/webm', 'webm'], ['video/webm', 'video/webm', 'webm'],
];
export const screenRecordingSupported = () => !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined';
export const MAX_SCREEN_SECONDS = 10 * 60; // ~1,5 Mbps: 10 min ≈ 110 MB (cabe no limite de 200 MB para tocar no app)

// Captura da tela (e do microfone, se pedido). Devolve um MediaStream com o vídeo da tela e UM áudio: o da aba/sistema (se o navegador deu),
// o do microfone, ou os dois misturados. `cleanup()` solta tela, microfone e o mixador de áudio.
// surface: 'browser' (aba) | 'window' (janela) | 'monitor' (tela inteira): dica para o navegador já abrir naquela aba da janela de escolha
export async function captureDisplay(surface, mic) {
  const display = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: surface, frameRate: 30 }, audio: true });
  let micStream = null, ac = null, micDenied = false, audio = display.getAudioTracks();
  if (mic) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch { micDenied = true; } // sem permissão do microfone: segue só com o que a tela tem
    if (micStream) {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ac.createMediaStreamDestination();
      if (audio.length) ac.createMediaStreamSource(new MediaStream(audio)).connect(dest);
      ac.createMediaStreamSource(micStream).connect(dest);
      audio = dest.stream.getAudioTracks();
    }
  }
  const stream = new MediaStream([...display.getVideoTracks(), ...audio]);
  const cleanup = () => {
    display.getTracks().forEach((t) => t.stop());
    micStream?.getTracks().forEach((t) => t.stop());
    try { ac?.close(); } catch {}
  };
  return { stream, display, cleanup, micDenied };
}

export async function startScreenRecording(surface, onEnded, { mic = false } = {}) {
  const cap = await captureDisplay(surface, mic);
  const pick = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t));
  if (!pick) { cap.cleanup(); throw new Error('Este navegador não grava vídeo'); }
  const mr = new MediaRecorder(cap.stream, { mimeType: pick[0], videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 64_000 });
  const chunks = [];
  let cancelled = false, done = null;
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const finished = new Promise((resolve) => {
    mr.onstop = () => {
      cap.cleanup();
      resolve(cancelled || !chunks.length ? null : new File(chunks, `gravacao-de-tela.${pick[2]}`, { type: pick[1] })); // tipo sem ";codecs=", como o app espera
    };
  });
  // o usuário clicou em "Parar de compartilhar" no aviso do navegador: encerra e envia o que foi gravado
  cap.display.getVideoTracks()[0].addEventListener('ended', () => { if (mr.state !== 'inactive') { mr.stop(); onEnded?.(); } });
  mr.start(1000);
  return {
    started: Date.now(),
    micDenied: cap.micDenied,
    stop() { if (mr.state !== 'inactive') mr.stop(); return (done ||= finished); },
    cancel() { cancelled = true; if (mr.state !== 'inactive') mr.stop(); else cap.cleanup(); },
    finished,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Corte (crop) do vídeo gravado: o vídeo é tocado de novo, só a área escolhida é desenhada num canvas e esse canvas (mais o áudio) é
// regravado. Acontece em tempo real: um vídeo de 2 min leva uns 2 min para cortar, e a aba precisa ficar aberta e visível.
// rect: { x, y, w, h } em frações (0 a 1) do vídeo.
export async function cropVideo(file, rect, durationHint, onProgress, signal) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.playsInline = true; v.preload = 'auto'; v.src = url;
  let ac = null;
  const cleanup = () => { URL.revokeObjectURL(url); try { ac?.close(); } catch {} };
  try {
    await new Promise((resolve, reject) => { v.onloadedmetadata = resolve; v.onerror = () => reject(new Error('Não foi possível abrir o vídeo para cortar')); });
    const W = v.videoWidth, H = v.videoHeight;
    const even = (n) => Math.max(2, Math.round(n / 2) * 2); // codecs de vídeo gostam de tamanhos pares
    const sx = Math.min(W - 2, Math.max(0, Math.round(rect.x * W))), sy = Math.min(H - 2, Math.max(0, Math.round(rect.y * H)));
    const sw = Math.min(W - sx, even(rect.w * W)), sh = Math.min(H - sy, even(rect.h * H));
    const k = Math.min(1, 1280 / sw);
    const canvas = document.createElement('canvas');
    canvas.width = even(sw * k); canvas.height = even(sh * k);
    const ctx = canvas.getContext('2d');
    const out = canvas.captureStream(30);
    try { // o áudio do vídeo entra na gravação sem tocar no alto-falante (não vai para o destino do AudioContext)
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ac.createMediaStreamDestination();
      ac.createMediaElementSource(v).connect(dest);
      dest.stream.getAudioTracks().forEach((t) => out.addTrack(t));
      await ac.resume();
    } catch { /* sem áudio no corte */ }
    const pick = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t));
    if (!pick) throw new Error('Este navegador não grava vídeo');
    const mr = new MediaRecorder(out, { mimeType: pick[0], videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 64_000 });
    const chunks = [];
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    let aborted = false;
    const done = new Promise((resolve) => {
      mr.onstop = () => resolve(aborted || !chunks.length ? null : new File(chunks, `gravacao-de-tela-cortada.${pick[2]}`, { type: pick[1] }));
    });
    const total = () => (Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationHint || 0);
    const draw = () => {
      if (aborted || v.ended) return;
      ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      if (total()) onProgress?.(Math.min(99, Math.floor((v.currentTime / total()) * 100)));
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(draw); else requestAnimationFrame(draw);
    };
    signal?.addEventListener('abort', () => { aborted = true; v.pause(); if (mr.state !== 'inactive') mr.stop(); });
    v.onended = () => { ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height); setTimeout(() => { if (mr.state !== 'inactive') mr.stop(); }, 300); };
    mr.start(500);
    await v.play();
    draw();
    return await done;
  } finally {
    cleanup();
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Estado global da gravação: continua mesmo se a pessoa sair da conversa. Ao parar, abre a tela de corte (revisão); depois o vídeo vai para
// a conversa em que a gravação COMEÇOU (o App registra a função que envia, com a chave dessa conversa).
import { useSyncExternalStore } from 'react';

let state = null; // null | { key, channel, phase: 'rec'|'review'|'cropping'|'sending', seconds, pct, file? }
let rec = null, timer = 0, handler = null, abortCrop = null;
const subs = new Set();
const set = (s) => { state = s; subs.forEach((f) => f()); };

export const screenRec = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => state,
  setHandler: (fn) => { handler = fn; }, // async (key, channel, file, onProgress) => void (não lança: mostra os próprios erros)
  async start({ key, channel, surface, mic }) {
    if (state) return;
    const r = await startScreenRecording(surface, () => screenRec.finish(), { mic });
    rec = r;
    set({ key, channel, phase: 'rec', seconds: 0, pct: 0, micDenied: r.micDenied });
    timer = setInterval(() => {
      if (state?.phase !== 'rec') return;
      const seconds = Math.floor((Date.now() - r.started) / 1000);
      set({ ...state, seconds });
      if (seconds >= MAX_SCREEN_SECONDS) screenRec.finish();
    }, 500);
  },
  // Parar: finaliza a gravação e abre a tela de corte
  async finish() {
    if (!state || state.phase !== 'rec' || !rec) return;
    const r = rec;
    rec = null;
    clearInterval(timer);
    const seconds = state.seconds;
    set({ ...state, phase: 'review' });
    const file = await r.stop();
    if (!file) return set(null);
    set({ ...state, phase: 'review', file, seconds });
  },
  // Da tela de corte: rect = área escolhida (frações) ou null para enviar o vídeo inteiro
  async confirm(rect) {
    if (!state || state.phase !== 'review' || !state.file) return;
    let file = state.file;
    const { key, channel, seconds } = state;
    const full = !rect || (rect.x < 0.005 && rect.y < 0.005 && rect.w > 0.99 && rect.h > 0.99);
    if (!full) {
      const ctl = new AbortController();
      abortCrop = ctl;
      set({ ...state, phase: 'cropping', pct: 0 });
      try {
        file = await cropVideo(file, rect, seconds, (pct) => state?.phase === 'cropping' && set({ ...state, pct }), ctl.signal);
      } catch (err) {
        abortCrop = null;
        set({ ...state, phase: 'review', pct: 0 });
        throw err;
      }
      abortCrop = null;
      if (!file) return set(null); // cancelado durante o corte
    }
    set({ ...state, phase: 'sending', pct: 0, file: undefined });
    if (handler) await handler(key, channel, file, (pct) => set({ ...state, pct }));
    set(null);
  },
  // Cancelar/descartar: apaga tudo, sem enviar (durante o envio já não dá)
  cancel() {
    if (state?.phase === 'sending') return;
    abortCrop?.abort(); abortCrop = null;
    rec?.cancel();
    rec = null;
    clearInterval(timer);
    set(null);
  },
};
export const useScreenRec = () => useSyncExternalStore(screenRec.subscribe, screenRec.get);
