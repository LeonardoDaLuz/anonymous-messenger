import { useEffect, useRef, useState } from 'react';

// Editor de imagem do chat: pincel redondo (tamanho ajustável), paleta curta e formas (seta, círculo, quadrado).
// Tudo acontece neste navegador; "Enviar" manda o resultado como uma nova imagem na conversa (a original não muda).
const COLORS = ['#e5484d', '#ffd23f', '#3fb950', '#2f6feb', '#ffffff', '#000000'];
const TOOLS = [['brush', 'Pincel'], ['arrow', 'Seta'], ['ellipse', 'Círculo'], ['rect', 'Quadrado']];
const MAX_SIDE = 2000;

function drawOp(ctx, op) {
  ctx.save();
  ctx.strokeStyle = op.color; ctx.fillStyle = op.color; ctx.lineWidth = op.size; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (op.tool === 'brush') {
    const p = op.points;
    if (p.length === 1) { ctx.beginPath(); ctx.arc(p[0][0], p[0][1], op.size / 2, 0, Math.PI * 2); ctx.fill(); }
    else { ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]); ctx.stroke(); }
  } else {
    const [x0, y0, x1, y1] = op.box;
    if (op.tool === 'rect') ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    else if (op.tool === 'ellipse') { ctx.beginPath(); ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2); ctx.stroke(); }
    else if (op.tool === 'arrow') {
      const ang = Math.atan2(y1 - y0, x1 - x0), head = Math.max(14, op.size * 3.2);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - Math.cos(ang) * head * 0.6, y1 - Math.sin(ang) * head * 0.6); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - head * Math.cos(ang - 0.45), y1 - head * Math.sin(ang - 0.45));
      ctx.lineTo(x1 - head * Math.cos(ang + 0.45), y1 - head * Math.sin(ang + 0.45));
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}

export default function ImageEditor({ src, onCancel, onSend, saveLabel = 'Enviar ➤' }) {
  const view = useRef(null), base = useRef(null), committed = useRef(null), cur = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [ops, setOps] = useState([]);
  const [tool, setTool] = useState('brush');
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(8);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, MAX_SIDE / Math.max(im.naturalWidth, im.naturalHeight));
      const w = Math.max(1, Math.round(im.naturalWidth * k)), h = Math.max(1, Math.round(im.naturalHeight * k));
      base.current = im;
      for (const c of [view.current, committed.current = document.createElement('canvas')]) { c.width = w; c.height = h; }
      setReady(true);
    };
    im.onerror = () => setError('Não foi possível abrir a imagem');
    im.src = src;
  }, [src]);

  // o que já foi confirmado (imagem + traços) fica num canvas à parte; o traço em andamento é desenhado por cima na tela
  const paint = (extra) => {
    const v = view.current;
    if (!v || !ready) return;
    v.getContext('2d').drawImage(committed.current, 0, 0);
    if (extra) drawOp(v.getContext('2d'), extra);
  };
  useEffect(() => {
    if (!ready) return;
    const c = committed.current, ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(base.current, 0, 0, c.width, c.height);
    ops.forEach((op) => drawOp(ctx, op));
    paint();
  }, [ready, ops]);

  const at = (e) => {
    const r = view.current.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * view.current.width, ((e.clientY - r.top) / r.height) * view.current.height];
  };
  // espessura em pixels da imagem (o controle é relativo ao tamanho exibido, para o traço parecer o mesmo em qualquer foto)
  const px = () => size * (view.current.width / Math.max(1, view.current.getBoundingClientRect().width));
  const down = (e) => {
    if (e.button > 0 || !ready) return;
    e.preventDefault();
    view.current.setPointerCapture(e.pointerId);
    const p = at(e);
    cur.current = tool === 'brush' ? { tool, color, size: px(), points: [p] } : { tool, color, size: px(), box: [p[0], p[1], p[0], p[1]] };
    paint(cur.current);
  };
  const move = (e) => {
    const o = cur.current;
    if (!o) return;
    const p = at(e);
    if (o.tool === 'brush') o.points.push(p);
    else { o.box[2] = p[0]; o.box[3] = p[1]; if (e.shiftKey && o.tool !== 'arrow') { const d = Math.max(Math.abs(o.box[2] - o.box[0]), Math.abs(o.box[3] - o.box[1])); o.box[2] = o.box[0] + Math.sign(o.box[2] - o.box[0] || 1) * d; o.box[3] = o.box[1] + Math.sign(o.box[3] - o.box[1] || 1) * d; } }
    paint(o);
  };
  const up = () => {
    const o = cur.current;
    cur.current = null;
    if (!o) return;
    if (o.tool !== 'brush' && Math.hypot(o.box[2] - o.box[0], o.box[3] - o.box[1]) < 4) return paint();
    setOps((l) => [...l, o]);
  };
  const undo = () => setOps((l) => l.slice(0, -1));

  const send = async () => {
    setBusy(true); setError('');
    try {
      const blob = await new Promise((resolve, reject) => committed.current.toBlob((b) => (b ? resolve(b) : reject(new Error('Não foi possível gerar a imagem'))), 'image/png'));
      await onSend(new File([blob], 'editada.png', { type: 'image/png' }));
    } catch (e) {
      setError(e.message); setBusy(false);
    }
  };

  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') onCancel();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div className="imged" role="dialog" aria-label="Editar imagem">
      <div className="imged-bar">
        <div className="imged-group" role="radiogroup" aria-label="Ferramenta">
          {TOOLS.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={tool === id} className={`imged-tool${tool === id ? ' on' : ''}`} title={label} aria-label={label} onClick={() => setTool(id)}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {id === 'brush' && <path d="M3 21c3 0 5-1 5-4 0-2 1-3 3-3l9-9a2.1 2.1 0 00-3-3l-9 9c0 2-1 3-3 3-2 0-2 3-2 7z" />}
                {id === 'arrow' && <path d="M5 19L19 5M9 5h10v10" />}
                {id === 'ellipse' && <circle cx="12" cy="12" r="8" />}
                {id === 'rect' && <rect x="4" y="5" width="16" height="14" rx="1" />}
              </svg>
            </button>
          ))}
        </div>
        <div className="imged-group" role="radiogroup" aria-label="Cor">
          {COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={color === c} className={`imged-color${color === c ? ' on' : ''}`} style={{ background: c }} title={c} aria-label={`Cor ${c}`} onClick={() => setColor(c)} />)}
        </div>
        <label className="imged-size" title="Espessura">
          <i style={{ width: Math.max(4, size), height: Math.max(4, size), background: color }} />
          <input type="range" min="2" max="48" value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="Espessura do traço" />
        </label>
        <button type="button" className="secondary" disabled={!ops.length} onClick={undo} title="Desfazer (Ctrl+Z)">↶ Desfazer</button>
        <span className="imged-spacer" />
        <button type="button" className="secondary" onClick={onCancel} disabled={busy}>Cancelar</button>
        <button type="button" onClick={send} disabled={!ready || busy}>{busy ? 'Salvando…' : saveLabel}</button>
      </div>
      {error && <p className="error imged-error">{error}</p>}
      <div className="imged-stage">
        <canvas ref={view} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()} />
      </div>
    </div>
  );
}
