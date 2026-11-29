import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { openEpub, countWords } from './epubBook.js';
import { openMarkdown } from './mdBook.js';
import { api } from './api.js';
import PdfViewer from './PdfViewer.jsx';

// Leitor de EPUB em tela cheia. O livro é aberto e preparado aqui (epubBook.js); cada capítulo é mostrado dentro de um
// iframe isolado (public/reader.html). ← / Esc / botão voltar do aparelho fecham; ☾ liga o modo noturno.
// Livros já abertos (e, no caso do PDF, já convertidos) ficam só na memória desta aba: reabrir é instantâneo, mas nada é gravado
// em disco/localStorage/servidor. Recarregar a página ou fechar a aba descarta tudo. Guarda os 3 mais recentes.
const opened = new Map();
const remember = (key, book) => { opened.delete(key); opened.set(key, book); while (opened.size > 3) opened.delete(opened.keys().next().value); };

const NIGHT_KEY = 'am:epub:night', SIZE_KEY = 'am:epub:size';
const readNum = (k, d) => { const n = Number(localStorage.getItem(k)); return Number.isFinite(n) && n > 0 ? n : d; };

// O leitor vive no topo do app (ReaderHost), não dentro da mensagem: assim dá para MINIMIZAR, responder em qualquer conversa e voltar
// pelo botão flutuante, no mesmo ponto. Só há um leitor aberto por vez (abrir outro livro fecha o anterior, salvando o ponto).
let current = null; // { blob, name, id, kind, minimized }
const subs = new Set();
const setCurrent = (c) => { current = c; subs.forEach((f) => f()); };
export const readerStore = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => current,
  open: (p) => setCurrent(current && current.id === p.id && current.kind === p.kind ? { ...current, minimized: false } : { ...p, minimized: false }),
  minimize: () => current && setCurrent({ ...current, minimized: true }),
  restore: () => current && setCurrent({ ...current, minimized: false }),
  close: () => setCurrent(null),
};
export function ReaderHost() {
  const st = useSyncExternalStore(readerStore.subscribe, readerStore.get);
  if (!st) return null;
  return (
    <>
      {st.kind === 'pdfview'
        ? <PdfViewer key={`pdfview:${st.id}`} blob={st.blob} name={st.name} id={st.id} minimized={st.minimized} onMinimize={readerStore.minimize} onClose={readerStore.close} />
        : <EpubReader key={`${st.kind}:${st.id}`} blob={st.blob} name={st.name} id={st.id} kind={st.kind} minimized={st.minimized} onMinimize={readerStore.minimize} onClose={readerStore.close} />}
      {st.minimized && (
        <div className="epub-chip" role="group" aria-label="Minimized reader">
          <button type="button" className="epub-chip-open" onClick={readerStore.restore} title="Back to reading"><span aria-hidden="true">📖</span> <span className="epub-chip-name">{st.name}</span>  · back</button>
          <button type="button" className="epub-chip-close" onClick={readerStore.close} title="Close the reader" aria-label="Close the reader">✕</button>
        </div>
      )}
    </>
  );
}

export default function EpubReader({ blob, name, id, kind = 'epub', minimized = false, onMinimize, onClose }) {
  const frame = useRef(null), book = useRef(null), ready = useRef(false);
  const [info, setInfo] = useState(null); // { title, count, toc }
  const localPos = () => { try { const v = JSON.parse(localStorage.getItem(`am:epub:pos2:${id}`)); return v && Number.isInteger(v.chapter) ? v : null; } catch { return null; } };
  const [index, setIndex] = useState(() => localPos()?.chapter ?? 0);
  const [start, setStart] = useState(null); // posição de partida { chapter, frac } já decidida (servidor x local); null = ainda buscando
  const startFrac = useRef(null);
  const [night, setNight] = useState(() => (localStorage.getItem(NIGHT_KEY) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? '1' : '0')) === '1');
  const [size, setSize] = useState(() => readNum(SIZE_KEY, 100));
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [counts, setCounts] = useState(null); // palavras de cada capítulo (null enquanto conta)
  const frag = useRef(''), at = useRef('');
  const [pg, setPg] = useState({ page: 0, total: 1 });

  // fechar: o botão voltar do aparelho/navegador também fecha (entra no histórico ao abrir)
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    if (history.state?.epub) history.back(); // o popstate abaixo chama onClose
    else onClose();
  };
  // histórico e trava de rolagem só valem enquanto o leitor está visível (minimizado, o "voltar" do aparelho volta a ser do app)
  const minimizing = useRef(false);
  useEffect(() => {
    if (minimized) return undefined;
    history.pushState({ ...(history.state || {}), epub: true }, '');
    const pop = () => {
      if (minimizing.current) { minimizing.current = false; return; }
      closing.current = true; onClose();
    };
    window.addEventListener('popstate', pop);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('popstate', pop); document.body.style.overflow = prevOverflow; };
  }, [minimized]);
  const minimize = () => {
    save(true); // guarda o ponto de leitura agora
    if (history.state?.epub) { minimizing.current = true; history.back(); }
    onMinimize?.();
  };

  // ponto de leitura guardado na conta (vale em qualquer aparelho); vence o mais recente entre o do servidor e o deste navegador
  useEffect(() => {
    let dead = false;
    const local = localPos();
    const fin = (remote) => {
      if (dead) return;
      const best = remote && (!local || (remote.ts || 0) >= (local.ts || 0)) ? remote : local;
      startFrac.current = best ? best.frac : null;
      if (best) setIndex(best.chapter);
      setStart(best || {});
    };
    const t = setTimeout(() => fin(null), 3000); // sem rede/servidor lento: abre pelo que há neste navegador
    api.readingGet(id).then((r) => { clearTimeout(t); fin(Number.isInteger(r?.chapter) ? r : null); }).catch(() => { clearTimeout(t); fin(null); });
    return () => { dead = true; clearTimeout(t); };
  }, []);

  useEffect(() => {
    let dead = false;
    const cacheKey = `${kind}:${id}`;
    (opened.has(cacheKey) ? Promise.resolve(opened.get(cacheKey)) : (kind === 'md' ? openMarkdown(blob, name) : kind === 'pdf' ? import('./pdfBook.js').then((m) => m.openPdf(blob, name, (p) => !dead && setProgress(p))) : openEpub(blob))).then((b) => {
      remember(cacheKey, b);
      if (dead) return;
      book.current = b;
      setInfo({ title: b.title, count: b.count, toc: b.toc });
      setIndex((i) => Math.min(Math.max(i, 0), b.count - 1));
    }).catch((e) => !dead && setError(e.message || 'Could not open the file'));
    return () => { dead = true; };
  }, [blob]);

  // conta as palavras de todos os capítulos aos poucos (sem travar a leitura)
  useEffect(() => {
    const b = book.current;
    if (!info || !b) return undefined;
    let dead = false;
    const out = [];
    const step = () => {
      if (dead) return;
      const t0 = performance.now();
      while (out.length < b.count && performance.now() - t0 < 25) {
        const i = out.length;
        out.push(b.words ? b.words(i) : countWords(b.chapter(i).replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<img[^>]*>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ')));
      }
      if (out.length >= b.count) setCounts(out); else setTimeout(step, 0);
    };
    step();
    return () => { dead = true; };
  }, [info]);

  const post = (m) => frame.current?.contentWindow?.postMessage(m, '*');
  const show = () => {
    if (!ready.current || !book.current || !start) return;
    post({ k: 'theme', night, size });
    try { post({ k: 'doc', html: book.current.chapter(index), frag: frag.current, at: at.current, frac: !frag.current && !at.current ? startFrac.current : null }); } catch (e) { setError(e.message); }
    frag.current = ''; at.current = ''; // startFrac fica até a pessoa navegar: o 'show' pode rodar 2x ao abrir (carga do quadro + 'ready') e a 2ª não pode perder o ponto
  };
  useEffect(show, [index, info, start]);
  useEffect(() => { post({ k: 'theme', night, size }); localStorage.setItem(NIGHT_KEY, night ? '1' : '0'); localStorage.setItem(SIZE_KEY, String(size)); }, [night, size]);
  // salvar: só depois que a pessoa mexeu (virou página, mudou de capítulo...), com um pequeno atraso; ao fechar salva na hora
  const dirty = useRef(false), saved = useRef(''), saveTimer = useRef(0), latest = useRef({});
  latest.current = { index, pg, count: info?.count };
  const save = (keepalive = false) => {
    clearTimeout(saveTimer.current);
    const { index: chapter, pg: p, count } = latest.current;
    if (!dirty.current || !count) return;
    const pos = { chapter, frac: p.total > 1 ? Math.min(1, p.page / p.total) : 0, ts: Date.now() };
    const sig = `${pos.chapter}:${pos.frac.toFixed(4)}`;
    if (sig === saved.current) return;
    saved.current = sig;
    try { localStorage.setItem(`am:epub:pos2:${id}`, JSON.stringify(pos)); } catch {}
    api.readingPut(id, pos, keepalive).catch(() => { saved.current = ''; });
  };
  useEffect(() => { if (dirty.current) { clearTimeout(saveTimer.current); saveTimer.current = setTimeout(() => save(), 1200); } }, [index, pg.page, pg.total]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') save(true); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', () => save(true));
    return () => { document.removeEventListener('visibilitychange', hide); save(true); };
  }, []);

  const go = (i, last = false) => { dirty.current = true; startFrac.current = null; if (info && i >= 0 && i < info.count) { frag.current = ''; at.current = last ? 'last' : ''; setIndex(i); } };
  const flip = (dir) => { dirty.current = true; startFrac.current = null; post({ k: 'page', dir }); };
  const goRef = useRef(); goRef.current = (key) => { if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') flip('next'); else if (key === 'ArrowLeft' || key === 'PageUp') flip('prev'); else if (key === 'Escape') close(); };
  useEffect(() => {
    const onMsg = (e) => {
      if (e.source !== frame.current?.contentWindow || !e.data) return;
      const d = e.data;
      if (d.k === 'ready') { ready.current = true; show(); }
      else if (d.k === 'key') goRef.current(d.key);
      else if (d.k === 'open' && typeof d.url === 'string') { try { const u = new URL(d.url); if (u.protocol === 'http:' || u.protocol === 'https:') window.open(u.href, '_blank', 'noopener,noreferrer'); } catch {} }
      else if (d.k === 'pages') { if (d.user) { dirty.current = true; startFrac.current = null; } setPg({ page: d.page, total: d.total }); }
      else if (d.k === 'edge') { if (d.dir === 'next') go(index + 1); else go(index - 1, true); }
      else if (d.k === 'go' && typeof d.href === 'string') { dirty.current = true; startFrac.current = null; const [i, f] = d.href.split('#'); frag.current = f || ''; if (Number(i) === index) show(); else setIndex(Number(i)); }
    };
    const onKey = (e) => { if (!minimized && e.target.tagName !== 'SELECT' && ['ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) goRef.current(e.key); };
    window.addEventListener('message', onMsg);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('keydown', onKey); };
  });

  // estatísticas de leitura: 300 palavras = 1 página; a página atual é sempre um número inteiro
  const WORDS_PER_PAGE = 300;
  const stats = (() => {
    if (!counts || !info) return null;
    const total = counts.reduce((a, b) => a + b, 0);
    if (!total) return null;
    const before = counts.slice(0, index).reduce((a, b) => a + b, 0);
    const frac = pg.total > 0 ? pg.page / pg.total : 0;
    const startWords = before + counts[index] * frac; // palavras antes desta página da tela
    const read = Math.min(total, Math.round(before + counts[index] * Math.min(1, (pg.page + 1) / Math.max(1, pg.total)))); // até o fim da página da tela
    const pages = Math.max(1, Math.ceil(total / WORDS_PER_PAGE));
    return { total, read, percent: (read / total) * 100, pages, page: Math.min(pages, Math.floor(startWords / WORDS_PER_PAGE) + 1), pagesRead: read / WORDS_PER_PAGE };
  })();
  const tocIndex = info?.toc.reduce((cur, t, n) => (t.index <= index ? n : cur), -1) ?? -1;
  const heading = info?.toc[tocIndex]?.title;
  return (
    <div className={`epub${night ? ' night' : ''}${minimized ? ' minimized' : ''}`} role="dialog" aria-hidden={minimized} aria-label={`Reader: ${name}`}>
      <header className="epub-bar">
        <button type="button" className="epub-btn" onClick={close} title="Close (Esc)" aria-label="Close the reader">←</button>
        <strong className="epub-title" title={name}>{info?.title || name}</strong>
        {info && info.toc.length > 1 && (
          <select className="epub-toc" aria-label="Contents" value={tocIndex} onChange={(e) => { const t = info.toc[Number(e.target.value)]; if (t) { dirty.current = true; startFrac.current = null; frag.current = t.frag; if (t.index === index) show(); else setIndex(t.index); } }}>
            {tocIndex < 0 && <option value={-1}>Contents</option>}
            {info.toc.map((t, n) => <option key={n} value={n}>{t.title.slice(0, 80)}</option>)}
          </select>
        )}
        <button type="button" className="epub-btn" onClick={minimize} title="Minimize: reply to someone and come back to the same spot later" aria-label="Minimize the reader">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M5 19h14" /></svg>
        </button>
        <button type="button" className="epub-btn" onClick={() => setSize((s) => Math.max(70, s - 10))} title="Decrease font size" aria-label="Decrease font size">A−</button>
        <button type="button" className="epub-btn" onClick={() => setSize((s) => Math.min(200, s + 10))} title="Increase font size" aria-label="Increase font size">A+</button>
        <button type="button" className={`epub-btn${night ? ' on' : ''}`} onClick={() => setNight((n) => !n)} title={night ? 'Light mode' : 'Night mode'} aria-pressed={night} aria-label="Night mode">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">{night ? <path d="M12 7a5 5 0 100 10 5 5 0 000-10zM2 13h2v-2H2v2zm18 0h2v-2h-2v2zM11 2v2h2V2h-2zm0 18v2h2v-2h-2zM5.64 17.66l-1.41 1.41 1.42 1.42 1.41-1.42-1.42-1.41zM18.36 6.34l1.41-1.41-1.42-1.42-1.41 1.42 1.42 1.41zM4.22 5.64L5.64 4.22 4.22 2.8 2.8 4.22l1.42 1.42zm15.56 12.72l-1.42 1.42 1.42 1.41 1.41-1.41-1.41-1.42z" /> : <path d="M9.37 5.51A7.35 7.35 0 009.1 7.5c0 4.08 3.32 7.4 7.4 7.4.68 0 1.35-.09 1.99-.27A7.014 7.014 0 0112 19c-3.86 0-7-3.14-7-7 0-2.93 1.81-5.45 4.37-6.49zM12 3a9 9 0 109 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 01-4.4 2.26 5.403 5.403 0 01-3.14-9.8c-.44-.06-.9-.1-1.36-.1z" />}</svg>
        </button>
      </header>
      <div className="epub-body">
        {error ? <p className="epub-msg">{error}</p> : !info || !start ? <p className="epub-msg">{kind === 'pdf' ? `Converting the PDF… ${Math.round(progress * 100)}%` : 'Opening the book…'}</p> : null}
        <iframe ref={frame} title={name} sandbox="allow-scripts" referrerPolicy="no-referrer" src={`${import.meta.env.BASE_URL}reader.html`} style={{ visibility: info ? 'visible' : 'hidden' }} onLoad={() => { ready.current = true; show(); }} />
      </div>
      {info && (
        <footer className="epub-bar epub-foot">
          <button type="button" className="epub-btn" disabled={index <= 0 && pg.page <= 0} onClick={() => flip('prev')} aria-label="Previous page">‹ Previous</button>
          <span className="epub-pos">
            <span>{heading ? `${heading.slice(0, 40)} · ` : ''}cap. {index + 1}/{info.count}</span>
            {stats ? (
              <span title={`${stats.read.toLocaleString('en-US')} of ${stats.total.toLocaleString('en-US')} words`}>
                page {stats.page} of {stats.pages} ({stats.pagesRead.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} lidas) · {stats.read.toLocaleString('en-US')} / {stats.total.toLocaleString('en-US')} palavras · {stats.percent.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%
              </span>
            ) : <span>counting words…</span>}
          </span>
          <button type="button" className="epub-btn" disabled={index >= info.count - 1 && pg.page >= pg.total - 1} onClick={() => flip('next')} aria-label="Next page">Next ›</button>
        </footer>
      )}
    </div>
  );
}
