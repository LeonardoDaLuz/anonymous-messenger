// Gravação da tela (do próprio usuário, sempre com a janela de permissão do navegador). O navegador pergunta o que gravar (aba, janela ou
// tela inteira) e mostra o aviso de "compartilhando a tela" enquanto durar; o site não consegue gravar nada escondido.
const TYPES = [
  ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'mp4'], ['video/mp4', 'video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'video/webm', 'webm'], ['video/webm;codecs=vp8,opus', 'video/webm', 'webm'], ['video/webm', 'video/webm', 'webm'],
];
export const screenRecordingSupported = () => !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined';
export const MAX_SCREEN_SECONDS = 10 * 60; // ~1,5 Mbps: 10 min ≈ 110 MB (cabe no limite de 200 MB para tocar no app)

// surface: 'browser' (aba) | 'window' (janela) | 'monitor' (tela inteira): dica para o navegador já abrir naquela aba da janela de escolha
export async function startScreenRecording(surface, onEnded) {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: surface, frameRate: 15 }, audio: true });
  const pick = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t));
  if (!pick) { stream.getTracks().forEach((t) => t.stop()); throw new Error('Este navegador não grava vídeo'); }
  const mr = new MediaRecorder(stream, { mimeType: pick[0], videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 64_000 });
  const chunks = [];
  let cancelled = false, done = null;
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const finished = new Promise((resolve) => {
    mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      resolve(cancelled || !chunks.length ? null : new File(chunks, `gravacao-de-tela.${pick[2]}`, { type: pick[1] })); // tipo sem ";codecs=", como o app espera
    };
  });
  // o usuário clicou em "Parar de compartilhar" no aviso do navegador: encerra e envia o que foi gravado
  stream.getVideoTracks()[0].addEventListener('ended', () => { if (mr.state !== 'inactive') { mr.stop(); onEnded?.(); } });
  mr.start(1000);
  return {
    started: Date.now(),
    stop() { if (mr.state !== 'inactive') mr.stop(); return (done ||= finished); },
    cancel() { cancelled = true; if (mr.state !== 'inactive') mr.stop(); else stream.getTracks().forEach((t) => t.stop()); },
    finished,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Estado global da gravação: continua mesmo se a pessoa sair da conversa. Ao terminar, o vídeo vai para a conversa em que a gravação
// COMEÇOU (o App registra a função que envia, com a chave dessa conversa).
import { useSyncExternalStore } from 'react';

let state = null; // null | { key, channel, phase: 'rec'|'sending', seconds, pct }
let rec = null, timer = 0, handler = null;
const subs = new Set();
const set = (s) => { state = s; subs.forEach((f) => f()); };

export const screenRec = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => state,
  setHandler: (fn) => { handler = fn; }, // async (key, channel, file, onProgress) => void
  async start({ key, channel, surface }) {
    if (state) return;
    const r = await startScreenRecording(surface, () => screenRec.finish());
    rec = r;
    set({ key, channel, phase: 'rec', seconds: 0, pct: 0 });
    timer = setInterval(() => {
      if (state?.phase !== 'rec') return;
      const seconds = Math.floor((Date.now() - r.started) / 1000);
      set({ ...state, seconds });
      if (seconds >= MAX_SCREEN_SECONDS) screenRec.finish();
    }, 500);
  },
  // Parar: finaliza o vídeo e envia
  async finish() {
    if (!state || state.phase !== 'rec' || !rec) return;
    const { key, channel } = state, r = rec;
    rec = null;
    clearInterval(timer);
    set({ ...state, phase: 'sending', pct: 0 });
    let error = null;
    try {
      const file = await r.stop();
      if (file && handler) await handler(key, channel, file, (pct) => set({ ...state, pct }));
    } catch (e) { error = e; }
    set(null);
    if (error) throw error;
  },
  // Cancelar: descarta tudo, sem enviar
  cancel() {
    if (state?.phase === 'sending') return;
    rec?.cancel();
    rec = null;
    clearInterval(timer);
    set(null);
  },
};
export const useScreenRec = () => useSyncExternalStore(screenRec.subscribe, screenRec.get);
