import { useEffect, useRef, useState } from 'react';

// Visualizador de imagem em tela cheia: pinça com dois dedos (até 10x), arrastar, toque duplo (alterna 1x / 3x), roda do mouse no computador,
// botão de baixar e de fechar. Um toque simples fora do gesto (sem arrastar, com zoom 1x) fecha. Funciona com blob:, data: e https:.
const MAX = 10;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export default function ImageViewer({ src, name = 'image', onClose }) {
  const [t, setT] = useState({ s: 1, x: 0, y: 0 });
  const box = useRef(null), img = useRef(null);
  const pts = useRef(new Map()), g = useRef(null), moved = useRef(false), lastTap = useRef(0), cur = useRef(t);
  cur.current = t;

  const limit = (s, x, y) => { // não deixa a imagem sair toda da tela
    const b = box.current, i = img.current;
    if (!b || !i) return { s, x, y };
    const w = i.offsetWidth * s, h = i.offsetHeight * s;
    const mx = Math.max(0, (w - b.clientWidth) / 2 + 40), my = Math.max(0, (h - b.clientHeight) / 2 + 40);
    return { s, x: clamp(x, -mx, mx), y: clamp(y, -my, my) };
  };
  const zoomAt = (ns, cx, cy) => { // mantém o ponto (cx, cy) da tela parado enquanto muda a escala
    const b = box.current.getBoundingClientRect(), { s, x, y } = cur.current;
    ns = clamp(ns, 1, MAX);
    const px = cx - (b.left + b.width / 2), py = cy - (b.top + b.height / 2);
    const k = ns / s;
    setT(ns === 1 ? { s: 1, x: 0, y: 0 } : limit(ns, px - (px - x) * k, py - (py - y) * k));
  };

  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onClose(); else if (e.key === '+' || e.key === '=') zoomAt(cur.current.s * 1.5, innerWidth / 2, innerHeight / 2); else if (e.key === '-') zoomAt(cur.current.s / 1.5, innerWidth / 2, innerHeight / 2); };
    window.addEventListener('keydown', key);
    const el = box.current;
    const wheel = (e) => { e.preventDefault(); zoomAt(cur.current.s * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); };
    el.addEventListener('wheel', wheel, { passive: false }); // precisa ser não passivo para impedir a rolagem da página
    return () => { window.removeEventListener('keydown', key); el.removeEventListener('wheel', wheel); };
  }, []);

  const down = (e) => {
    if (e.target.closest('.iv-bar')) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved.current = false;
    const [a, b] = [...pts.current.values()];
    g.current = pts.current.size === 2
      ? { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), s: cur.current.s }
      : { kind: 'pan', x: e.clientX, y: e.clientY, tx: cur.current.x, ty: cur.current.y };
  };
  const move = (e) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const gg = g.current;
    if (!gg) return;
    if (gg.kind === 'pinch' && pts.current.size >= 2) {
      const [a, b] = [...pts.current.values()];
      moved.current = true;
      zoomAt(gg.s * (Math.hypot(a.x - b.x, a.y - b.y) / (gg.d || 1)), (a.x + b.x) / 2, (a.y + b.y) / 2);
    } else if (gg.kind === 'pan') {
      const dx = e.clientX - gg.x, dy = e.clientY - gg.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) moved.current = true;
      if (cur.current.s > 1) setT(limit(cur.current.s, gg.tx + dx, gg.ty + dy));
    }
  };
  const up = (e) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size === 1) { const [p] = [...pts.current.values()]; g.current = { kind: 'pan', x: p.x, y: p.y, tx: cur.current.x, ty: cur.current.y }; return; }
    if (pts.current.size > 0) return;
    g.current = null;
    if (moved.current) return;
    const now = Date.now();
    if (now - lastTap.current < 300) { lastTap.current = 0; zoomAt(cur.current.s > 1.05 ? 1 : 3, e.clientX, e.clientY); } // toque duplo
    else {
      lastTap.current = now;
      setTimeout(() => { if (lastTap.current === now && cur.current.s <= 1.05) onClose(); }, 320); // toque simples com zoom 1x fecha
    }
  };

  const download = async () => {
    try {
      const blob = await (await fetch(src)).blob();
      const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    } catch {
      window.open(src, '_blank', 'noopener');
    }
  };

  return (
    <div className="lightbox imgv" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <img ref={img} src={src} alt={name} draggable={false} style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})` }} />
      <div className="iv-bar">
        <button type="button" onClick={download} title="Download" aria-label="Download">⬇</button>
        <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close">✕</button>
      </div>
      {t.s > 1 && <span className="iv-zoom">{Math.round(t.s * 100)}%</span>}
    </div>
  );
}
