import { useEffect, useRef, useState } from 'react';
import { newViewerPdf } from './pdfBook.js';

// Visualizador de PDF: mostra as páginas originais (pdf.js desenha em <canvas>, funciona também no celular, onde o navegador não exibe PDF
// dentro da página). Só as páginas perto da tela são desenhadas; as distantes são liberadas para não estourar a memória.
// Zoom, página atual, baixar, minimizar e fechar. O leitor "em formato de livro" (texto convertido) é outra opção no balão.
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const pageKey = (id) => `am:pdfpage:${id}`;

export default function PdfViewer({ blob, name, id, minimized = false, onMinimize, onClose }) {
  const [pdf, setPdf] = useState(null);
  const [sizes, setSizes] = useState([]); // [{ w, h }] de cada página em escala 1
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  const scroller = useRef(null), restored = useRef(false);

  useEffect(() => {
    let dead = false, close = null;
    (async () => {
      try {
        const data = new Uint8Array(await blob.arrayBuffer());
        const opened = await newViewerPdf({ data, isEvalSupported: false }); // o CSP do app não permite eval
        close = opened.close;
        if (dead) return close();
        const doc = await opened.task.promise;
        if (dead) return;
        const first = (await doc.getPage(1)).getViewport({ scale: 1 });
        const all = Array.from({ length: doc.numPages }, () => ({ w: first.width, h: first.height })); // estimativa: corrigida ao desenhar
        setSizes(all);
        setPdf(doc);
      } catch (e) {
        if (!dead) setError(e?.name === 'PasswordException' ? 'This PDF is password-protected; download it to open.' : 'Could not open this PDF');
      }
    })();
    return () => { dead = true; close?.(); };
  }, [blob]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => { if (el.clientWidth) setWidth(el.clientWidth); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (minimized) return undefined;
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [minimized, onClose]);

  const fit = Math.max(100, Math.min(width - 16, 1000)); // largura da página com zoom 100%
  const pageEl = (n) => scroller.current?.querySelector(`[data-page="${n}"]`);
  // volta à página em que parou
  useEffect(() => {
    if (!pdf || !width || restored.current) return;
    restored.current = true;
    const saved = Number(localStorage.getItem(pageKey(id)));
    if (saved > 1 && saved <= pdf.numPages) requestAnimationFrame(() => pageEl(saved)?.scrollIntoView());
  }, [pdf, width]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const mid = el.getBoundingClientRect().top + el.clientHeight / 3;
    let cur = 1;
    for (const p of el.querySelectorAll('[data-page]')) { if (p.getBoundingClientRect().top <= mid) cur = Number(p.dataset.page); else break; }
    if (cur !== page) { setPage(cur); try { localStorage.setItem(pageKey(id), String(cur)); } catch {} }
  };
  const step = (dir) => {
    const cur = page;
    setZoom((z) => ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + dir))]);
    requestAnimationFrame(() => pageEl(cur)?.scrollIntoView()); // o zoom não perde o lugar
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name || 'document.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };

  return (
    <div className={`pdfv${minimized ? ' minimized' : ''}`} role="dialog" aria-label={`PDF: ${name}`} aria-hidden={minimized}>
      <header className="pdfv-bar">
        <button type="button" className="secondary" onClick={onClose} title="Close (Esc)" aria-label="Close">✕</button>
        <strong>{name}</strong>
        {pdf && <span className="pdfv-page">{page} / {pdf.numPages}</span>}
        <button type="button" className="secondary" onClick={() => step(-1)} disabled={zoom === ZOOMS[0]} title="Zoom out" aria-label="Zoom out">−</button>
        <span className="pdfv-page">{Math.round(zoom * 100)}%</span>
        <button type="button" className="secondary" onClick={() => step(1)} disabled={zoom === ZOOMS.at(-1)} title="Zoom in" aria-label="Zoom in">+</button>
        <button type="button" className="secondary" onClick={download} title="Download" aria-label="Download">⬇</button>
        <button type="button" className="secondary" onClick={onMinimize} title="Minimize: reply to someone and come back later" aria-label="Minimize">▁</button>
      </header>
      <div className="pdfv-scroll" ref={scroller} onScroll={onScroll}>
        {error ? <p className="pdfv-msg error">{error}</p> : !pdf ? <p className="pdfv-msg">Opening the PDF…</p> : width > 0 && sizes.map((s, i) => (
          <PdfPage key={i + 1} pdf={pdf} n={i + 1} size={s} width={fit * zoom} root={scroller} onSize={(sz) => setSizes((cur) => cur.map((x, k) => (k === i && (x.w !== sz.w || x.h !== sz.h) ? sz : x)))} />
        ))}
      </div>
    </div>
  );
}

function PdfPage({ pdf, n, size, width, root, onSize }) {
  const box = useRef(null), canvas = useRef(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: root.current, rootMargin: '800px 0px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return undefined;
    if (!near) { c.width = 0; c.height = 0; return undefined; } // longe da tela: libera a memória
    let dead = false, task = null;
    (async () => {
      try {
        const page = await pdf.getPage(n);
        if (dead) return;
        const base = page.getViewport({ scale: 1 });
        onSize({ w: base.width, h: base.height });
        let scale = (width / base.width) * Math.min(window.devicePixelRatio || 1, 2);
        scale = Math.min(scale, Math.sqrt(16_000_000 / (base.width * base.height))); // teto de pixels por página
        const view = page.getViewport({ scale });
        const off = document.createElement('canvas'); // desenha fora da tela e copia pronto (sem piscar ao trocar o zoom)
        off.width = Math.floor(view.width); off.height = Math.floor(view.height);
        task = page.render({ canvasContext: off.getContext('2d'), viewport: view });
        await task.promise;
        if (dead) return;
        c.width = off.width; c.height = off.height;
        c.getContext('2d').drawImage(off, 0, 0);
      } catch {} // desenho cancelado (rolou ou mudou o zoom)
    })();
    return () => { dead = true; task?.cancel(); };
  }, [near, width, pdf, n]);
  return (
    <div ref={box} className="pdfv-sheet" data-page={n} style={{ width, height: (width * size.h) / size.w }}>
      <canvas ref={canvas} />
    </div>
  );
}
