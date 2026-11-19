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
