import { useEffect, useRef, useState } from 'react';

// Câmera do app (como a do WhatsApp): abre a câmera, tira foto ou grava vídeo, mostra o resultado e só envia se a pessoa confirmar.
// Devolve um File (JPEG, MP4 ou WebM) que segue o mesmo caminho de qualquer imagem/vídeo anexado.
const MAX_SECONDS = 60;
const VIDEO_TYPES = [['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'mp4'], ['video/mp4', 'video/mp4', 'mp4'], ['video/webm;codecs=vp9,opus', 'video/webm', 'webm'], ['video/webm;codecs=vp8,opus', 'video/webm', 'webm'], ['video/webm', 'video/webm', 'webm']];

export default function CameraCapture({ onCapture, onClose }) {
  const video = useRef(null), stream = useRef(null), rec = useRef(null);
  const [facing, setFacing] = useState('environment'); // câmera traseira primeiro (cai para a que houver, como a do notebook)
  const [mirror, setMirror] = useState(false);
  const [mode, setMode] = useState('photo'); // photo | video
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState(null); // null | { seconds }
  const [shot, setShot] = useState(null); // { file, url, kind }
  const [hasAudio, setHasAudio] = useState(true);

  const stop = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; };
  useEffect(() => {
    if (shot) return undefined;
    let dead = false;
    setReady(false); setError('');
    (async () => {
      let s;
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: { echoCancellation: true, noiseSuppression: true } });
        if (!dead) setHasAudio(true);
      } catch (e) {
        if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
          try { s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } }); if (!dead) setHasAudio(false); } catch (e2) { e = e2; }
        }
        if (!s) { if (!dead) setError(e?.name === 'NotAllowedError' ? 'Permissão da câmera negada' : 'Não foi possível abrir a câmera'); return; }
      }
      if (dead) { s.getTracks().forEach((t) => t.stop()); return; }
      setMirror(s.getVideoTracks()[0]?.getSettings?.().facingMode !== 'environment'); // só a traseira não é espelhada (webcam de notebook não informa e é espelhada)
      stop(); stream.current = s;
      if (video.current) { video.current.srcObject = s; video.current.play().catch(() => {}); }
      setReady(true);
    })();
    return () => { dead = true; stop(); };
  }, [facing, !!shot]);
  useEffect(() => () => { stop(); const r = rec.current; if (r) { r.cancelled = true; try { r.mr.stop(); } catch {} } }, []);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const photo = () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    c.toBlob((b) => {
      if (!b) return setError('Não foi possível tirar a foto');
      const file = new File([b], 'foto.jpg', { type: 'image/jpeg' });
      setShot({ file, url: URL.createObjectURL(file), kind: 'photo' });
    }, 'image/jpeg', 0.9);
  };

  const startVideo = () => {
    if (!stream.current || rec.current) return;
    const pick = VIDEO_TYPES.find(([t]) => MediaRecorder.isTypeSupported(t));
    if (!pick) return setError('Este navegador não grava vídeo');
    const mr = new MediaRecorder(stream.current, { mimeType: pick[0], videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 64_000 });
    const r = { mr, chunks: [], started: Date.now(), cancelled: false, timer: null };
    rec.current = r;
    mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
    mr.onstop = () => {
      clearInterval(r.timer); rec.current = null; setRecording(null);
      if (r.cancelled || !r.chunks.length) return;
      const file = new File(r.chunks, `video.${pick[2]}`, { type: pick[1] }); // tipo sem ";codecs=", como o app espera
      setShot({ file, url: URL.createObjectURL(file), kind: 'video' });
    };
    mr.start(500);
    setRecording({ seconds: 0 });
    r.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - r.started) / 1000);
      setRecording({ seconds });
      if (seconds >= MAX_SECONDS) mr.stop();
    }, 300);
  };
  const stopVideo = () => { try { rec.current?.mr.stop(); } catch {} };
  const shutter = () => (mode === 'photo' ? photo() : recording ? stopVideo() : startVideo());
  const close = () => { const r = rec.current; if (r) { r.cancelled = true; try { r.mr.stop(); } catch {} } stop(); onClose(); };
  const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  return (
    <div className="camera" role="dialog" aria-label="Câmera">
      <div className="camera-stage">
        {shot ? (
          shot.kind === 'photo' ? <img src={shot.url} alt="Foto tirada" /> : <video src={shot.url} controls playsInline autoPlay loop />
        ) : (
          <video ref={video} className={mirror ? 'mirror' : ''} muted playsInline autoPlay />
        )}
        {error && <p className="camera-error">{error}</p>}
        {recording && <span className="camera-rec"><i /> {fmt(recording.seconds)}</span>}
        {!shot && !hasAudio && mode === 'video' && <span className="camera-warn">Sem microfone: o vídeo vai sem som</span>}
      </div>
      {shot ? (
        <div className="camera-bar">
          <button type="button" className="secondary" onClick={() => setShot(null)}>↺ Refazer</button>
          <button type="button" onClick={() => onCapture(shot.file)}>Enviar ➤</button>
        </div>
      ) : (
        <div className="camera-bar">
          <button type="button" className="secondary" onClick={close}>✕</button>
          <div className="camera-modes" role="tablist">
            <button type="button" role="tab" aria-selected={mode === 'photo'} className={mode === 'photo' ? 'on' : ''} disabled={!!recording} onClick={() => setMode('photo')}>Foto</button>
            <button type="button" role="tab" aria-selected={mode === 'video'} className={mode === 'video' ? 'on' : ''} disabled={!!recording} onClick={() => setMode('video')}>Vídeo</button>
          </div>
          <button type="button" className={`camera-shutter${mode === 'video' ? ' video' : ''}${recording ? ' on' : ''}`} aria-label={mode === 'photo' ? 'Tirar foto' : recording ? 'Parar gravação' : 'Gravar vídeo'} disabled={!ready} onClick={shutter} />
          <button type="button" className="secondary" title="Trocar de câmera" aria-label="Trocar de câmera" disabled={!!recording} onClick={() => setFacing((f) => (f === 'user' ? 'environment' : 'user'))}>🔄</button>
        </div>
      )}
    </div>
  );
}
