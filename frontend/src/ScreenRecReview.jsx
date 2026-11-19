import { useEffect, useMemo, useRef, useState } from 'react';
import { screenRec, useScreenRec } from './screenRecorder.js';

// Tela que abre depois de parar a gravação de tela: mostra o vídeo, deixa escolher a área (crop) e envia (cortado ou inteiro).
const MIN = 0.06; // tamanho mínimo da área (fração do vídeo)
const PRESETS = [['Livre', null], ['16:9', 16 / 9], ['4:3', 4 / 3], ['1:1', 1], ['9:16', 9 / 16]];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export default function ScreenRecReview({ label }) {
  const r = useScreenRec();
  if (!r || r.phase !== 'review' || !r.file) return null;
  return <Review r={r} label={label} />;
}

function Review({ r, label }) {
  const url = useMemo(() => URL.createObjectURL(r.file), [r.file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const [crop, setCrop] = useState({ x: 0, y: 0, w: 1, h: 1 }); // frações do vídeo
  const [dim, setDim] = useState({ w: 16, h: 9 });
  const [error, setError] = useState('');
  const wrap = useRef(null), drag = useRef(null);
  const full = crop.x < 0.005 && crop.y < 0.005 && crop.w > 0.99 && crop.h > 0.99;

  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') screenRec.cancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const down = (e, mode) => {
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, x: e.clientX, y: e.clientY, c: { ...crop }, rect: wrap.current.getBoundingClientRect() };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / d.rect.width, dy = (e.clientY - d.y) / d.rect.height, c = d.c;
    let { x, y, w, h } = c;
    if (d.mode === 'move') { x = clamp(c.x + dx, 0, 1 - c.w); y = clamp(c.y + dy, 0, 1 - c.h); }
    else {
      if (d.mode.includes('w')) { x = clamp(c.x + dx, 0, c.x + c.w - MIN); w = c.x + c.w - x; }
      if (d.mode.includes('e')) w = clamp(c.w + dx, MIN, 1 - c.x);
      if (d.mode.includes('n')) { y = clamp(c.y + dy, 0, c.y + c.h - MIN); h = c.y + c.h - y; }
      if (d.mode.includes('s')) h = clamp(c.h + dy, MIN, 1 - c.y);
    }
    setCrop({ x, y, w, h });
  };
  const up = () => { drag.current = null; };

  // formato pronto: a maior área centralizada com aquela proporção (em pixels do vídeo)
  const preset = (a) => {
    if (!a) return setCrop({ x: 0, y: 0, w: 1, h: 1 });
    const va = dim.w / dim.h;
    const w = a >= va ? 1 : a / va, h = a >= va ? va / a : 1;
    setCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
  };

  const go = async () => {
    setError('');
    try { await screenRec.confirm(full ? null : crop); } catch (e) { setError(e.message || 'Não foi possível cortar o vídeo'); }
  };

  return (
    <div className="screrev" role="dialog" aria-label="Cortar a gravação de tela">
      <div className="screrev-top">
        <strong>Gravação de tela</strong> <span className="screrev-to">será enviada para {label(r.key)}</span>
      </div>
      <div className="screrev-stage">
        <div className="crop-wrap" ref={wrap}>
          <video
            src={url} autoPlay muted loop playsInline
            onLoadedMetadata={(e) => setDim({ w: e.currentTarget.videoWidth || 16, h: e.currentTarget.videoHeight || 9 })}
          />
          <div
            className="crop-box"
            style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}
            onPointerDown={(e) => down(e, 'move')} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          >
            {HANDLES.map((h) => <i key={h} className={`crop-h ${h}`} onPointerDown={(e) => down(e, h)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />)}
          </div>
        </div>
      </div>
      <div className="screrev-bar">
        <div className="screrev-presets" role="group" aria-label="Formato do corte">
          {PRESETS.map(([name, a]) => <button key={name} type="button" className="secondary" onClick={() => preset(a)}>{name}</button>)}
        </div>
        <span className="screrev-size">{Math.round(crop.w * dim.w)}×{Math.round(crop.h * dim.h)} px</span>
        <span className="spacer" />
        <button type="button" className="secondary" onClick={() => screenRec.cancel()}>Descartar</button>
        <button type="button" onClick={go}>{full ? 'Enviar ➤' : 'Cortar e enviar ➤'}</button>
      </div>
      {!full && <p className="screrev-hint">O corte é refeito em tempo real: leva o mesmo tempo do vídeo e a aba precisa ficar aberta e visível.</p>}
      {error && <p className="error screrev-error">{error}</p>}
    </div>
  );
}
