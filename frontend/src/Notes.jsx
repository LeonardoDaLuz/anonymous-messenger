import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, convApi } from './api.js';
import { decryptText, deriveKey, encryptText, fetchDecryptedBlob, playMime, uploadFile, PLAY_LIMIT } from './crypto.js';
import { InlineMd, hasInline } from './markdown.jsx';
import { htmlToMarkdown } from './htmlToMd.js';
import { mascotBus } from './mascotBus.js';
import { appTitles } from './embeds.js';
import ImageViewer from './ImageViewer.jsx';
import { blocksToMd, mdToBlocks } from './docMd.js';

// Notas do servidor, no estilo do Notion: páginas em árvore (arrasta uma para dentro da outra) e, dentro de cada
// página, um editor de blocos. As páginas (kind 'note') são arquivos .md no servidor (docs.js): o título é o nome do
// arquivo, a hierarquia é a das pastas e o conteúdo vira markdown (docMd.js); anexos ficam em assets/.
// Os cartões do Todo List (kind 'card') continuam cifrados com a chave do servidor:
// head = {t: título} · body = {v: 1, t: título, b: [bloco]}
// bloco = {id, type, text, checked?, indent?, ref? (página), rows? (tabela), fid/mime/size/name/w/h? (anexo cifrado) ou src/name (anexo do .md)}

export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/-/g, '').slice(0, 12);
const emptyBlock = (type = 'text', extra = {}) => ({ id: newId(), type, text: '', ...extra });
export const noteRoute = (id) => `note:${id}`;
export const noteIdOf = (ch) => (typeof ch === 'string' && ch.startsWith('note:') ? ch.slice(5) : null);
const UNTITLED = 'Untitled';
const fmtSize = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const TYPES = [
  { type: 'text', label: 'Text', icon: '¶', hint: 'Plain paragraph' },
  { type: 'h1', label: 'Heading 1', icon: 'H1', hint: '#' },
  { type: 'h2', label: 'Heading 2', icon: 'H2', hint: '##' },
  { type: 'h3', label: 'Heading 3', icon: 'H3', hint: '###' },
  { type: 'h4', label: 'Heading 4', icon: 'H4', hint: '####' },
  { type: 'h5', label: 'Heading 5', icon: 'H5', hint: '#####' },
  { type: 'bullet', label: 'List', icon: '•', hint: '-' },
  { type: 'number', label: 'Numbered list', icon: '1.', hint: '1.' },
  { type: 'todo', label: 'Task', icon: '☐', hint: '[]' },
  { type: 'quote', label: 'Quote', icon: '❝', hint: '>' },
  { type: 'callout', label: 'Callout', icon: '💡', hint: '!' },
  { type: 'code', label: 'Code', icon: '</>', hint: '```' },
  { type: 'table', label: 'Table', icon: '▦', hint: 'or paste one' },
  { type: 'divider', label: 'Divider', icon: '—', hint: '---' },
  { type: 'image', label: 'Image', icon: '🖼', hint: 'or paste a screenshot' },
  { type: 'video', label: 'Video', icon: '🎬', hint: 'or paste/drag' },
  { type: 'file', label: 'File', icon: '📎', hint: 'or paste/drag' },
  { type: 'page', label: 'Page', icon: '📄', hint: 'Note inside this one' },
];
const TYPE_SET = new Set(TYPES.map((t) => t.type));
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5']);
const LIST_TYPES = new Set(['bullet', 'number', 'todo']);
const MEDIA = new Set(['image', 'video', 'file']);
const NO_TEXT = new Set(['divider', 'page', 'table', ...MEDIA]); // blocos sem campo de texto próprio
// atalhos de markdown digitados no começo de um bloco de texto
const SHORTCUTS = [
  [/^#\s/, 'h1'], [/^##\s/, 'h2'], [/^###\s/, 'h3'], [/^####\s/, 'h4'], [/^#####\s/, 'h5'],
  [/^[-*+•]\s/, 'bullet'], [/^1[.)]\s/, 'number'],
  [/^\[\s?\]\s/, 'todo'], [/^\[x\]\s/i, 'todo', { checked: true }], [/^>\s/, 'quote'], [/^!\s/, 'callout'], [/^```$/, 'code'],
];

// ---------- colar: texto/markdown -> blocos ----------
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const mdCells = (ln) => ln.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
function lineToBlock(line) {
  if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) return emptyBlock('divider');
  const sp = /^[ \t]*/.exec(line)[0].replace(/\t/g, '  ').length, indent = Math.min(4, Math.floor(sp / 2)), t = line.trimStart();
  const extra = indent ? { indent } : {};
  let m;
  if ((m = /^(#{1,6})\s+(.*)$/.exec(t))) return { ...emptyBlock(`h${Math.min(5, m[1].length)}`), text: m[2] };
  if ((m = /^[-*+•◦▪▫·‣–]\s+\[( |x)\]\s+(.*)$/i.exec(t))) return { ...emptyBlock('todo', { ...extra, ...(m[1] !== ' ' && { checked: true }) }), text: m[2] };
  if ((m = /^\[( |x)?\]\s+(.*)$/i.exec(t))) return { ...emptyBlock('todo', { ...extra, ...(m[1] && m[1] !== ' ' && { checked: true }) }), text: m[2] };
  if ((m = /^[-*+•◦▪▫·‣–]\s+(.*)$/.exec(t))) return { ...emptyBlock('bullet', extra), text: m[1] };
  if ((m = /^(\d+|[a-z])[.)]\s+(.*)$/i.exec(t))) return { ...emptyBlock('number', extra), text: m[2] };
  if ((m = /^>\s?(.*)$/.exec(t))) return { ...emptyBlock('quote'), text: m[1] };
  return { ...emptyBlock(), text: line };
}
function textToBlocks(text) {
  const out = [], lines = text.replace(/\r\n?/g, '\n').replace(/ /g, ' ').split('\n');
  // planilha (Excel/Sheets) colada como texto: colunas separadas por tab
  const filled = lines.filter((l) => l.trim());
  if (filled.length > 1 && filled.every((l) => l.includes('\t'))) {
    const rows = filled.map((l) => l.split('\t'));
    const cols = Math.max(...rows.map((r) => r.length));
    return [emptyBlock('table', { rows: rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? '')) })];
  }
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^```/.test(ln)) { // bloco de código inteiro vira um bloco só
      const code = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      out.push({ ...emptyBlock('code'), text: code.join('\n') });
    } else if (ln.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) { // tabela markdown
      const rows = [mdCells(ln)];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(mdCells(lines[i]));
      i--;
      const cols = Math.max(...rows.map((r) => r.length));
      out.push(emptyBlock('table', { rows: rows.map((r) => Array.from({ length: cols }, (_, k) => r[k] ?? '')) }));
    } else if (ln.trim() !== '') out.push(lineToBlock(ln));
  }
  return out;
}

const str = (v, max = 1e6) => (typeof v === 'string' ? v.slice(0, max) : '');
const cleanBlocks = (b) => (Array.isArray(b) ? b : []).filter((x) => x && typeof x === 'object' && TYPE_SET.has(x.type)).map((x) => ({
  id: typeof x.id === 'string' ? x.id : newId(), type: x.type, text: str(x.text),
  ...(x.checked && { checked: true }), ...(x.indent > 0 && { indent: Math.min(4, x.indent | 0) }), ...(typeof x.ref === 'string' && { ref: x.ref }),
  ...(x.type === 'table' && { rows: (Array.isArray(x.rows) && x.rows.length ? x.rows : [['', ''], ['', '']]).slice(0, 200).map((r) => (Array.isArray(r) ? r : []).slice(0, 30).map((c) => str(c, 10000))) }),
  ...(MEDIA.has(x.type) && typeof x.fid === 'string' && { fid: x.fid, mime: str(x.mime, 100), size: Number(x.size) || 0, name: str(x.name, 200), w: Number(x.w) || 0, h: Number(x.h) || 0 }),
}));

// ---------- lista de notas (títulos decifrados) ----------
export function useNotes(sid, secret, ev) {
  const [notes, setNotes] = useState(null);
  const salt = `server:${sid}`;
  const reload = useCallback(async () => {
    if (!sid) return setNotes(null);
    const [list, docs] = await Promise.all([api.notes(sid), api.docs(sid).catch(() => [])]);
    const out = await Promise.all(list.filter((n) => n.kind && n.kind !== 'note').map(async (n) => { // quadros e cartões (cifrados)
      const raw = await decryptText(n.head, secret, salt, salt);
      let h = {};
      try { h = raw === null ? {} : JSON.parse(raw) ?? {}; } catch {}
      const cols = Array.isArray(h.cols) ? h.cols.filter((c) => c && typeof c.id === 'string').map((c) => ({ id: c.id, t: String(c.t ?? '') })) : [];
      const ck = Array.isArray(h.ck) && h.ck.length === 2 ? h.ck.map((x) => Number(x) || 0) : null;
      return { ...n, kind: n.kind || 'note', locked: !!n.locked, title: raw === null ? null : String(h.t ?? ''), cols, ck, noKey: raw === null };
    }));
    const files = docs.map((d, i) => ({ id: d.id, parent: d.parent, pos: i, kind: 'note', folder: d.folder, locked: !!d.locked, ts: d.ts, title: d.title, cols: [], ck: null, noKey: false }));
    out.forEach((n) => { if (!n.noKey) appTitles.set(`${sid}|${n.id}`, n.title || UNTITLED); });
    files.forEach((n) => { if (!n.folder) appTitles.set(`${sid}|${n.id}`, n.title); });
    setNotes([...files, ...out]);
  }, [sid, secret]);
  useEffect(() => { setNotes(null); reload().catch(() => setNotes([])); }, [reload]);
  useEffect(() => { if (ev && ev.server === sid) reload().catch(() => {}); }, [ev]);
  return [notes, reload, setNotes];
}

export const titleOf = (n) => (n?.noKey ? '🔒 Different key' : n?.title || UNTITLED);
export const childrenOf = (notes, parent) => (notes ?? []).filter((n) => (n.parent ?? null) === parent).sort((a, b) => a.pos - b.pos);
const isInside = (notes, id, ancestor) => { // id está dentro de ancestor (ou é ele)?
  const by = new Map((notes ?? []).map((n) => [n.id, n]));
  for (let p = id, k = 0; p && k < 1000; p = by.get(p)?.parent, k++) if (p === ancestor) return true;
  return false;
};

// kind: 'note' | 'board' (headExtra.cols = colunas) | 'card' (col = coluna, pos = posição na coluna)
export async function createNote(sid, secret, parent, title = '', { kind = 'note', col, pos, headExtra = {} } = {}) {
  if (kind === 'note') return api.createDoc(sid, parent, title); // página = arquivo .md
  const salt = `server:${sid}`;
  const head = await encryptText(JSON.stringify({ t: title, ...headExtra }), secret, salt, salt);
  const body = await encryptText(JSON.stringify({ v: 1, t: title, b: [emptyBlock()] }), secret, salt, salt);
  return api.createNote(sid, parent, head, body, { kind, ...(col && { col }), ...(pos !== undefined && { pos }) });
}
export const shareUrl = (sid, route) => `${location.origin}${location.pathname}#/@s/${encodeURIComponent(sid)}/${encodeURIComponent(route)}`;
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy'); ta.remove(); return ok;
}

// ---------- árvore na lateral ----------
const openKey = (sid) => `notes-open:${sid}`;
export function NotesTree({ sid, notes, activeId, onOpen, onCreate, onError, onDeleted, viewers = {} }) {
  const [open, setOpen] = useState(() => { try { return new Set(JSON.parse(localStorage.getItem(openKey(sid)) || '[]')); } catch { return new Set(); } });
  const [hint, setHint] = useState(null); // { id, where: 'before' | 'inside' | 'after' } ou { id: null } (raiz)
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const pages = useMemo(() => notes?.filter((n) => n.kind === 'note') ?? null, [notes]); // quadros e cartões ficam no Todo List
  const save = (s) => { setOpen(s); try { localStorage.setItem(openKey(sid), JSON.stringify([...s])); } catch {} };
  const toggle = (id, on) => { const s = new Set(open); if (on ?? !s.has(id)) s.add(id); else s.delete(id); save(s); };
  // a nota aberta sempre aparece: abre as pastas acima dela
  useEffect(() => {
    if (!activeId || !notes) return;
    const by = new Map(notes.map((n) => [n.id, n])), s = new Set(open);
    let changed = false;
    for (let p = by.get(activeId)?.parent, k = 0; p && k < 1000; p = by.get(p)?.parent, k++) if (!s.has(p)) { s.add(p); changed = true; }
    if (changed) save(s);
  }, [activeId, notes]);

  // apagar uma pasta (ou nota) direto da árvore: leva junto tudo o que está dentro
  const remove = async (n) => {
    const inside = (notes ?? []).filter((x) => x.id !== n.id && isInside(notes, x.id, n.id) && !x.folder).length;
    if (!window.confirm(`Delete ${n.folder ? 'the folder' : 'the note'} "${n.title}"${inside ? ` and the ${inside} note(s) inside it` : ''}? This cannot be undone.`)) return;
    try {
      await api.deleteDoc(sid, n.id);
      if (activeId && (activeId === n.id || activeId.startsWith(`${n.id}/`))) onDeleted?.(n.parent ?? null);
    } catch (err) { onError?.(err.message); }
  };
  const move = async (id, parent) => {
    try {
      const r = await api.moveDoc(sid, id, { parent });
      if (activeId && (activeId === id || activeId.startsWith(`${id}/`))) onOpen(r.id + activeId.slice(id.length)); // a nota aberta mudou de caminho
    } catch (err) { onError?.(err.message); }
  };
  const drop = (e, target, where) => {
    e.preventDefault(); e.stopPropagation();
    const id = drag.current; drag.current = null; setHint(null); setDragging(false);
    if (!id || (target && isInside(notes, target.id, id))) return; // não entra nela mesma nem numa filha
    if (!target) return move(id, null);
    if (where === 'inside') { toggle(target.id, true); return move(id, target.id); }
    return move(id, target.parent ?? null); // a ordem é alfabética (nome do arquivo): antes/depois só muda a pasta
  };
  const over = (e, n) => {
    if (!drag.current) return;
    e.preventDefault(); e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect(), f = (e.clientY - r.top) / r.height;
    const where = f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'inside';
    if (hint?.id !== n.id || hint.where !== where) setHint({ id: n.id, where });
  };

  const render = (parent, depth) => childrenOf(pages, parent).map((n) => {
    const kids = childrenOf(pages, n.id), isOpen = open.has(n.id);
    const h = hint?.id === n.id ? hint.where : '';
    return (
      <li key={n.id} className="note-node">
        <div
          className={`note-row${activeId === n.id ? ' active' : ''}${h ? ` drop-${h}` : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          draggable
          onDragStart={(e) => { drag.current = n.id; setTimeout(() => setDragging(true), 0); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', titleOf(n)); }}
          onDragEnd={() => { drag.current = null; setHint(null); setDragging(false); }}
          onDragOver={(e) => over(e, n)}
          onDrop={(e) => drop(e, n, h || 'inside')}
          onClick={() => (n.folder ? toggle(n.id) : onOpen(n.id))}
          title={titleOf(n)}
        >
          <button type="button" className="note-caret" aria-label={isOpen ? 'Recolher' : 'Expandir'} onClick={(e) => { e.stopPropagation(); toggle(n.id); }}>
            {kids.length ? (isOpen ? '▾' : '▸') : '·'}
          </button>
          <span className="note-title">{n.folder ? '📁' : '📄'} {titleOf(n)}</span>
          {viewers[n.id]?.length > 0 && <span className="note-viewers-dot" title={`Viewing now: ${viewers[n.id].join(', ')}`}>👁 {viewers[n.id].length}</span>}
          {n.locked && <span className="note-lock" title="Locked (read-only)">🔒</span>}
          <button type="button" className="note-add" title="New note inside this one" onClick={(e) => { e.stopPropagation(); toggle(n.id, true); onCreate(n.id); }}>+</button>
          <button type="button" className="note-del" title={n.folder ? 'Delete folder' : 'Delete note'} aria-label={n.folder ? 'Delete folder' : 'Delete note'} onClick={(e) => { e.stopPropagation(); remove(n); }}>🗑</button>
        </div>
        {isOpen && kids.length > 0 && <ul>{render(n.id, depth + 1)}</ul>}
      </li>
    );
  });

  return (
    <div
      className={`notes-tree${hint?.id === null ? ' drop-root' : ''}${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => { if (drag.current) { e.preventDefault(); if (hint?.id !== null) setHint({ id: null }); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setHint(null); }}
      onDrop={(e) => drop(e, null)}
    >
      {pages === null ? <p className="hint">Loading…</p> : pages.length === 0 ? <p className="hint">No notes yet.</p> : <ul>{render(null, 0)}</ul>}
      {pages?.length > 0 && <p className="notes-root-hint">Drop here to move to the root</p>}
    </div>
  );
}


// ---------- pesquisa nas notas (título e conteúdo dos .md) ----------
export function NotesSearch({ sid, onOpen }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null); // null = não pesquisou
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setRes(null); setBusy(false); return undefined; }
    let alive = true;
    setBusy(true);
    const h = setTimeout(() => {
      api.searchDocs(sid, t).then((r) => alive && setRes(r), () => alive && setRes([])).finally(() => alive && setBusy(false));
    }, 300);
    return () => { alive = false; clearTimeout(h); };
  }, [q, sid]);
  return (
    <div className="notes-search">
      <input type="search" value={q} placeholder="Search the notes…" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }} />
      {res && (
        <ul className="notes-search-res">
          {res.length === 0 && !busy && <li className="hint">Nada encontrado.</li>}
          {res.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => { onOpen(r.id); }} title={r.id}>
                <b>📄 {r.title}</b>
                {r.parent && <small className="path">{r.parent}</small>}
                {r.snippets.map((sn, i) => <small key={i}>{sn}</small>)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- anexos (print, vídeo, arquivo): cifrados com a chave do servidor ----------
const blobUrls = new Map(); // fid -> Promise<url> (cada anexo é baixado e decifrado uma vez só)
function mediaUrl(sid, secret, b) {
  const k = `${b.fid}|${secret}`;
  if (!blobUrls.has(k)) {
    const salt = `server:${sid}`;
    const p = deriveKey(secret, salt, salt)
      .then((key) => fetchDecryptedBlob({ url: convApi({ server: sid }).fileUrl(b.fid), fid: b.fid, key, size: b.size, mime: playMime(b.mime) || 'application/octet-stream' }))
      .then((blob) => URL.createObjectURL(blob));
    p.catch(() => blobUrls.delete(k));
    blobUrls.set(k, p);
  }
  return blobUrls.get(k);
}
const imageSize = async (file) => { try { const bm = await createImageBitmap(file); const r = { w: bm.width, h: bm.height }; bm.close?.(); return r; } catch { return {}; } };

function NoteMedia({ sid, secret, b, onZoom }) {
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState('');
  const auto = b.type === 'image' || (b.type === 'video' && b.size <= PLAY_LIMIT);
  const load = () => { setErr(''); mediaUrl(sid, secret, b).then(setUrl, (e) => setErr(e.message)); };
  useEffect(() => { if (auto && b.fid && !b.pending) load(); }, [b.fid, b.pending, secret]); // só depois que terminou de subir
  if (b.pending) return <div className="nb-media nb-file-card">⏳ Uploading {b.name}… {b.progress ?? 0}%</div>;
  if (err) return <div className="nb-media nb-file-card">⚠️ {err} <button type="button" className="link" onClick={load}>try again</button></div>;
  if (b.type === 'image') {
    return url
      ? <img className="nb-media" src={url} alt={b.name} onClick={() => onZoom(url)} />
      : <div className="nb-media nb-placeholder" style={b.w && b.h ? { aspectRatio: `${b.w} / ${b.h}`, width: Math.min(b.w, 720) } : undefined}>Loading image…</div>;
  }
  const download = async () => {
    try {
      const u = url ?? await mediaUrl(sid, secret, b);
      const a = document.createElement('a'); a.href = u; a.download = b.name || 'file'; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { setErr(e.message); }
  };
  if (b.type === 'video' && auto) {
    return url
      ? <div className="nb-video"><video className="nb-media" src={url} controls playsInline preload="metadata" /><button type="button" className="link" onClick={download}>⬇ Download video</button></div>
      : <div className="nb-media nb-placeholder">Loading video…</div>;
  }
  return (
    <div className="nb-media nb-file-card">
      <span>{b.type === 'video' ? '🎬' : '📎'} {b.name || 'file'} · {fmtSize(b.size)}</span>
      <button type="button" className="secondary" onClick={download}>⬇ Download</button>
    </div>
  );
}

// anexo de uma nota .md: arquivo em assets/ servido pelo backend
function DocMedia({ sid, noteId, b, onZoom }) {
  if (b.pending) return <div className="nb-media nb-file-card">⏳ Uploading {b.name}… {b.progress ?? 0}%</div>;
  const url = api.docAssetUrl(sid, noteId, b.src);
  if (b.type === 'image') return <img className="nb-media" src={url} alt={b.name} loading="lazy" onClick={() => onZoom(url)} />;
  if (b.type === 'video') return <div className="nb-video"><video className="nb-media" src={url} controls playsInline preload="metadata" /><a className="link" href={url} download={b.name}>⬇ Download video</a></div>;
  return <div className="nb-media nb-file-card"><span>📎 {b.name || 'file'}{b.size ? ` · ${fmtSize(b.size)}` : ''}</span><a className="secondary" href={url} download={b.name}>⬇ Download</a></div>;
}

// ---------- tabela ----------
function NoteTable({ b, ro, onChange, onRemove }) {
  const rows = b.rows;
  const [cur, setCur] = useState(null); // célula em edição ("r:c"); as outras mostram o texto formatado
  const set = (r, c, v) => onChange(rows.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)));
  const cols = rows[0]?.length ?? 0;
  return (
    <div className="nb-table-wrap">
      <table className="nb-table">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => {
                const Tag = r === 0 ? 'th' : 'td';
                return (
                  <Tag key={c}>
                    {ro || (cur !== `${r}:${c}` && hasInline(cell)) ? (
                      <div className="nb-cell-view" tabIndex={ro ? undefined : 0} onFocus={() => !ro && setCur(`${r}:${c}`)} onMouseDown={(e) => { if (ro || e.target.closest('a')) return; e.preventDefault(); setCur(`${r}:${c}`); }}><InlineMd text={cell} /></div>
                    ) : (
                      <AutoText value={cell} autoFocus={cur === `${r}:${c}` && hasInline(cell)} onFocus={() => setCur(`${r}:${c}`)} onBlur={() => setCur((x) => (x === `${r}:${c}` ? null : x))} placeholder={r === 0 ? `Column ${c + 1}` : ''} onChange={(e) => set(r, c, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) { // Enter desce para a linha de baixo (cria uma no fim)
                            e.preventDefault();
                            const td = e.currentTarget.closest('table');
                            if (r === rows.length - 1) { onChange([...rows, Array(cols).fill('')]); setTimeout(() => td?.querySelectorAll('tr')[r + 1]?.children[c]?.querySelector('textarea')?.focus(), 0); }
                            else td?.querySelectorAll('tr')[r + 1]?.children[c]?.querySelector('textarea')?.focus();
                          }
                        }} />
                    )}
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {!ro && (
        <div className="nb-table-tools">
          <button type="button" className="link" onClick={() => onChange([...rows, Array(cols).fill('')])}>+ linha</button>
          <button type="button" className="link" onClick={() => onChange(rows.map((row) => [...row, '']))}>+ column</button>
          <button type="button" className="link" disabled={rows.length < 2} onClick={() => onChange(rows.slice(0, -1))}>− linha</button>
          <button type="button" className="link" disabled={cols < 2} onClick={() => onChange(rows.map((row) => row.slice(0, -1)))}>− column</button>
          <button type="button" className="link danger" onClick={onRemove}>delete table</button>
        </div>
      )}
    </div>
  );
}

// ---------- página da nota (editor de blocos) ----------
const UNTITLED_RE = /^(Untitled|Sem título)( \d+)?$/;
const cleanTitle = (t) => t.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/\.md$/i, '').trim().slice(0, 100).trim();

export function NotePage({ sid, noteId, secret, me, notes, ev, viewers = [], Avatar, onOpen, onCreate, onDeleted, onRenamed, onBack, kind = 'note', route }) {
  const isCard = kind === 'card';
  const isDoc = kind === 'note'; // página = arquivo .md no servidor
  const salt = `server:${sid}`;
  const [errMsg, setErrMsg] = useState('');
  const [state, setState] = useState('loading'); // loading | ready | missing | nokey | error
  const [title, setTitle] = useState('');
  const [blocks, setBlocks] = useState([]);
  const [meta, setMeta] = useState(null); // { by, ts }
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState('');
  const [focus, setFocus] = useState(null); // { id, pos } para aplicar depois do render
  const [editing, setEditing] = useState(null); // bloco com o cursor (mostra o texto cru)
  const [slash, setSlash] = useState(null); // { id, q, i }
  const [dragOver, setDragOver] = useState(null); // índice onde o bloco arrastado vai entrar
  const [zoom, setZoom] = useState(null);
  const [fileDrop, setFileDrop] = useState(false);
  const dirty = useRef(false), timer = useRef(0), latest = useRef({ title, blocks }), dragBlock = useRef(null), titleRef = useRef(null);
  const wantTitle = useRef(false);
  const [source, setSource] = useState(null); // texto do .md quando a nota está no modo "fonte" (null = editor de blocos)
  const rawMd = useRef(null); // markdown cru digitado no modo fonte (é gravado exatamente como está)
  const titleDirty = useRef(false), fileTitle = useRef(''), inflight = useRef(null), notesRef = useRef(null);
  notesRef.current = notes;
  const titleFor = (ref) => notesRef.current?.find((n) => n.id === ref)?.title ?? '';
  const picker = useRef(null), pickFor = useRef(null); // seletor de arquivo do /imagem, /vídeo, /arquivo
  latest.current = { title, blocks };
  const ro = locked;

  const load = useCallback(async (first = false) => {
    try {
      if (isDoc) {
        const d = await api.doc(sid, noteId);
        const b = mdToBlocks(d.md, noteId), untitled = UNTITLED_RE.test(d.title);
        fileTitle.current = d.title;
        setSource((cur) => (cur === null ? null : d.md));
        rawMd.current = d.md; // o que está no arquivo (o modo fonte mostra e grava isto enquanto os blocos não forem editados)
        setTitle(untitled ? '' : d.title);
        setBlocks((cur) => [...(b.length ? b : [emptyBlock()]), ...cur.filter((x) => x.pending)]);
        setMeta({ by: null, ts: d.ts });
        setLocked(!!d.locked);
        setState('ready');
        if (first && untitled && !d.locked) wantTitle.current = true; // nota nova: já começa no título
        return;
      }
      const n = await api.note(sid, noteId);
      const raw = await decryptText(n.body, secret, salt, salt);
      if (raw === null) return setState('nokey');
      let o = {};
      try { o = JSON.parse(raw); } catch {}
      const b = cleanBlocks(o.b), t = typeof o.t === 'string' ? o.t : '';
      setTitle(t);
      setBlocks((cur) => [...(b.length ? b : [emptyBlock()]), ...cur.filter((x) => x.pending)]); // envios em andamento continuam
      setMeta({ by: n.by, ts: n.ts });
      setLocked(!!n.locked);
      setState('ready');
      if (first && !t && !n.locked) wantTitle.current = true; // nota nova: já começa no título (focado depois do render)
    } catch (err) {
      setErrMsg(err.message || '');
      setState(/not found/i.test(err.message) ? 'missing' : 'error');
    }
  }, [sid, noteId, secret, isDoc]);
  useEffect(() => { load(true); }, [load]);
  // avisa que você está vendo esta nota (e repete de tempos em tempos, para valer de novo depois de reconectar)
  useEffect(() => {
    const send = () => mascotBus.send?.({ type: 'noteview', server: sid, note: noteId });
    send();
    const iv = setInterval(send, 15000);
    return () => { clearInterval(iv); mascotBus.send?.({ type: 'noteview', server: sid, note: null }); };
  }, [sid, noteId]);

  const flush = useCallback(() => {
    clearTimeout(timer.current); timer.current = 0;
    const prev = inflight.current;
    if (!dirty.current) return prev;
    dirty.current = false;
    const p = (async () => { try { await prev; } catch {} await save(); })(); // grava em ordem, uma de cada vez
    inflight.current = p;
    return p;
  }, [sid, noteId, secret, me, isDoc]);
  const save = async () => {
    const { title: t, blocks: bs } = latest.current;
    const b = bs.filter((x) => !x.pending).map(({ progress, ...x }) => x);
    const todos = b.filter((x) => x.type === 'todo'); // progresso do checklist (aparece no cartão do quadro)
    setSaving('Saving…');
    try {
      if (isDoc) {
        const r = await api.saveDoc(sid, noteId, rawMd.current ?? blocksToMd(b, noteId, titleFor));
        setMeta({ by: me, ts: r.ts });
        setSaving(dirty.current ? 'Saving…' : 'Saved');
        return;
      }
      const head = await encryptText(JSON.stringify({ t, ...(todos.length && { ck: [todos.filter((x) => x.checked).length, todos.length] }) }), secret, salt, salt);
      const body = await encryptText(JSON.stringify({ v: 1, t, b }), secret, salt, salt);
      const r = await api.saveNote(sid, noteId, head, body);
      setMeta({ by: me, ts: r.ts });
      setSaving(dirty.current ? 'Saving…' : 'Saved');
    } catch (err) {
      if (!/locked/i.test(err.message)) dirty.current = true;
      setSaving(`Not saved: ${err.message}`);
    }
  };

  // página .md: o título é o nome do arquivo; ao terminar de digitar, renomeia (e a pasta dos filhos vai junto)
  const commitTitle = useCallback(async (silent = false) => {
    if (!isDoc || !titleDirty.current) return;
    titleDirty.current = false;
    await flush();
    const clean = cleanTitle(latest.current.title);
    if (!clean && UNTITLED_RE.test(fileTitle.current)) return;
    const want = clean || 'Untitled';
    if (want === fileTitle.current) return;
    try {
      const r = await api.moveDoc(sid, noteId, { title: want });
      fileTitle.current = want;
      const bs = latest.current.blocks.filter((x) => !x.pending).map((x) => (x.type === 'page' && x.ref?.startsWith(`${noteId}/`) ? { ...x, ref: r.id + x.ref.slice(noteId.length) } : r.dirFrom && x.src?.startsWith(`${r.dirFrom}/`) ? { ...x, src: `${r.dirTo}/${x.src.slice(r.dirFrom.length + 1)}` } : x)); // filhas e anexos mudaram de caminho
      await api.saveDoc(sid, r.id, blocksToMd(bs, r.id, titleFor)).catch(() => {});
      if (!silent) { setTitle(want === 'Untitled' ? '' : want); onRenamed?.(noteId, r.id); }
    } catch (err) { setSaving(`Not renamed: ${err.message}`); }
  }, [sid, noteId, flush, isDoc]);
  const touch = () => { dirty.current = true; setSaving('Editing…'); clearTimeout(timer.current); timer.current = setTimeout(flush, 800); };
  useEffect(() => () => { flush(); commitTitle(true); }, [flush, commitTitle]); // saiu da nota: grava o que faltou
  useEffect(() => {
    const before = () => { if (dirty.current) flush(); };
    window.addEventListener('pagehide', before);
    return () => window.removeEventListener('pagehide', before);
  }, [flush]);

  // outra pessoa mexeu nesta nota: recarrega (se você não estiver no meio de uma edição) ou some, se apagou
  useEffect(() => {
    if (!ev || ev.server !== sid || ev.from === me) return;
    if (isDoc) {
      if (ev.from_id === noteId || (ev.deleted && (ev.id === noteId || noteId.startsWith(`${ev.id}/`)))) { setState('missing'); return; } // apagada, movida ou renomeada por outra pessoa
      if (ev.id !== noteId) return;
    } else {
      if (ev.id !== noteId) return;
      if (ev.deleted) { setState('missing'); return; }
    }
    if (!dirty.current && !timer.current) load();
  }, [ev]);

  // ----- edição -----
  const update = (fn) => { if (ro) return; rawMd.current = null; setBlocks((bs) => fn(bs)); touch(); };
  const patch = (id, p) => update((bs) => bs.map((b) => (b.id === id ? { ...b, ...p } : b)));
  const insertAfter = (id, nb, pos = 0) => {
    if (ro) return;
    const list = [].concat(nb);
    update((bs) => { const i = bs.findIndex((b) => b.id === id); return [...bs.slice(0, i + 1), ...list, ...bs.slice(i + 1)]; });
    const target = list.at(-1);
    if (!NO_TEXT.has(target.type)) setFocus({ id: target.id, pos });
  };
  const remove = (id) => {
    const i = blocks.findIndex((b) => b.id === id);
    const prev = blocks.slice(0, i).reverse().find((b) => !NO_TEXT.has(b.type));
    update((bs) => { const out = bs.filter((b) => b.id !== id); return out.length ? out : [emptyBlock()]; });
    if (prev) setFocus({ id: prev.id, pos: prev.text.length });
  };
  // troca o bloco (ex.: o "/comando" vazio) pelos novos ou os coloca logo depois dele
  const placeAt = (b, list) => update((bs) => {
    const i = bs.findIndex((x) => x.id === b.id);
    if (i < 0) return [...bs, ...list];
    const cur = bs[i], empty = cur.type === 'text' && (!cur.text || cur.text.startsWith('/'));
    return [...bs.slice(0, i), ...(empty ? [] : [cur]), ...list, ...bs.slice(i + 1)];
  });

  // anexos: sobe cifrado e vira um bloco de imagem/vídeo/arquivo
  const attachDoc = async (files, at) => {
    const made = [];
    for (const file of files) {
      const type = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'file';
      const name = file.name && file.name !== 'image.png' ? file.name : `${type === 'image' ? 'print' : 'file'}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}${type === 'image' ? `.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}` : ''}`;
      made.push([emptyBlock(type, { mime: file.type || 'application/octet-stream', size: file.size, name, pending: true, progress: 0 }), file]);
    }
    if (at) placeAt(at, made.map(([nb]) => nb)); else update((bs) => [...bs, ...made.map(([nb]) => nb)]);
    for (const [nb, file] of made) {
      try {
        const r = await api.uploadDocAsset(sid, noteId, file, (pct) => setBlocks((bs) => bs.map((x) => (x.id === nb.id ? { ...x, progress: pct } : x))), nb.name);
        setBlocks((bs) => bs.map((x) => (x.id === nb.id ? (({ pending, progress, ...rest }) => ({ ...rest, src: r.url }))(x) : x)));
        touch();
      } catch (err) {
        setBlocks((bs) => bs.filter((x) => x.id !== nb.id));
        setSaving(`Failed to upload ${nb.name}: ${err.message}`);
      }
    }
  };
  const attach = async (files, at) => {
    if (ro || source !== null || !files.length) return;
    if (sid === 'personal') { setSaving('Attachments are not available in the personal Todo List'); return; }
    if (isDoc) return attachDoc(files, at);
    const salt2 = `server:${sid}`, key = await deriveKey(secret, salt2, salt2), conv = convApi({ server: sid });
    const made = [];
    for (const file of files) {
      const type = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'file';
      const fid = crypto.randomUUID();
      const name = file.name && file.name !== 'image.png' ? file.name : `${type === 'image' ? 'print' : 'file'}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}${type === 'image' ? `.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}` : ''}`;
      const nb = emptyBlock(type, { fid, mime: file.type || 'application/octet-stream', size: file.size, name, ...(type === 'image' ? await imageSize(file) : {}), pending: true, progress: 0 });
      made.push([nb, file]);
    }
    if (at) placeAt(at, made.map(([nb]) => nb)); else update((bs) => [...bs, ...made.map(([nb]) => nb)]);
    for (const [nb, file] of made) {
      try {
        await uploadFile(file, nb.fid, key, (blob, offset, final) => conv.putFilePart(nb.fid, 'main', offset, final, blob),
          ({ enc, sent }) => setBlocks((bs) => bs.map((x) => (x.id === nb.id ? { ...x, progress: Math.round((enc + sent) / 2) } : x))));
        await api.linkNoteFile(sid, noteId, nb.fid);
        setBlocks((bs) => bs.map((x) => (x.id === nb.id ? (({ pending, progress, ...rest }) => rest)(x) : x)));
        touch();
      } catch (err) {
        setBlocks((bs) => bs.filter((x) => x.id !== nb.id));
        setSaving(`Failed to upload ${nb.name}: ${err.message}`);
      }
    }
  };

  const addPage = async (b) => {
    try {
      const r = await onCreate(noteId, false);
      if (!r) return;
      const nb = emptyBlock('page', { ref: r.id });
      if (b) placeAt(b, [nb]); else update((bs) => [...bs, nb]);
      await flush();
      onOpen(r.id);
    } catch {}
  };

  const setType = (b, type) => {
    setSlash(null);
    if (type === 'page') return addPage(b);
    if (MEDIA.has(type)) { pickFor.current = b; picker.current.accept = type === 'image' ? 'image/*' : type === 'video' ? 'video/*' : ''; picker.current.click(); return; }
    if (type === 'divider' || type === 'table') {
      const nb = type === 'table' ? emptyBlock('table', { rows: [['', '', ''], ['', '', '']] }) : emptyBlock('divider'), after = emptyBlock();
      placeAt(b, [nb, after]);
      return type === 'divider' ? setFocus({ id: after.id, pos: 0 }) : setTimeout(() => document.querySelector(`.note-page [data-table="${nb.id}"] textarea`)?.focus(), 0);
    }
    patch(b.id, { type, text: b.text.startsWith('/') ? '' : b.text, ...(type !== 'todo' && { checked: undefined }) });
    setFocus({ id: b.id, pos: b.text.startsWith('/') ? 0 : b.text.length });
  };

  const onText = (b, value, el) => {
    if (b.type === 'text') { // atalhos de markdown só valem num bloco de texto comum
      for (const [re, type, extra] of SHORTCUTS) {
        if (re.test(value)) {
          patch(b.id, { type, text: value.replace(re, ''), ...extra });
          setFocus({ id: b.id, pos: 0 });
          return;
        }
      }
      if (/^---$/.test(value)) return setType({ ...b, text: '' }, 'divider');
    }
    patch(b.id, { text: value });
    if (value.startsWith('/') && !value.includes(' ') && !value.includes('\n') && el.selectionStart === value.length) setSlash({ id: b.id, q: value.slice(1).toLowerCase(), i: 0 });
    else if (slash) setSlash(null);
  };

  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const slashItems = slash ? TYPES.filter((t) => !(isCard && t.type === 'page')).filter((t) => !slash.q || norm(t.label).includes(norm(slash.q)) || t.type.includes(slash.q)) : [];

  // Ctrl+B negrito, Ctrl+I itálico, Ctrl+E código, Ctrl+Shift+X riscado: envolve a seleção com o markdown
  const wrapSel = (b, el, mark) => {
    const s = el.selectionStart, e = el.selectionEnd, v = b.text, sel = v.slice(s, e);
    if (sel.startsWith(mark) && sel.endsWith(mark) && sel.length >= mark.length * 2) { // já formatado: tira
      patch(b.id, { text: v.slice(0, s) + sel.slice(mark.length, -mark.length) + v.slice(e) });
      return setFocus({ id: b.id, pos: e - mark.length * 2 });
    }
    patch(b.id, { text: `${v.slice(0, s)}${mark}${sel}${mark}${v.slice(e)}` });
    setFocus({ id: b.id, pos: sel ? e + mark.length * 2 : s + mark.length });
  };

  const keyDown = (e, b, i) => {
    const el = e.currentTarget, s = el.selectionStart, end = el.selectionEnd, v = b.text;
    if (slash?.id === b.id && slashItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return setSlash({ ...slash, i: (slash.i + 1) % slashItems.length }); }
      if (e.key === 'ArrowUp') { e.preventDefault(); return setSlash({ ...slash, i: (slash.i - 1 + slashItems.length) % slashItems.length }); }
      if (e.key === 'Enter') { e.preventDefault(); return setType(b, slashItems[slash.i].type); }
      if (e.key === 'Escape') { e.preventDefault(); return setSlash(null); }
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && b.type !== 'code') {
      const k = e.key.toLowerCase(), mark = k === 'b' ? '**' : k === 'i' ? '*' : k === 'e' ? '`' : k === 'x' && e.shiftKey ? '~~' : null;
      if (mark) { e.preventDefault(); return wrapSel(b, el, mark); }
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      if (b.type === 'code') { patch(b.id, { text: `${v.slice(0, s)}  ${v.slice(end)}` }); return setFocus({ id: b.id, pos: s + 2 }); }
      patch(b.id, { indent: Math.max(0, Math.min(4, (b.indent ?? 0) + (e.shiftKey ? -1 : 1))) || undefined });
      return setFocus({ id: b.id, pos: s });
    }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      if (LIST_TYPES.has(b.type) && v === '') return b.indent ? patch(b.id, { indent: b.indent - 1 || undefined }) : patch(b.id, { type: 'text', checked: undefined }); // Enter na lista vazia sai da lista
      const type = LIST_TYPES.has(b.type) ? b.type : 'text';
      const nb = { ...emptyBlock(type), text: v.slice(end), ...(b.indent && LIST_TYPES.has(b.type) && { indent: b.indent }) };
      update((bs) => bs.map((x) => (x.id === b.id ? { ...x, text: v.slice(0, s) } : x)));
      return insertAfter(b.id, nb, 0);
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && b.type === 'code') { e.preventDefault(); return insertAfter(b.id, emptyBlock(), 0); }
    if (e.key === 'Backspace' && s === 0 && end === 0) {
      if (b.indent) { e.preventDefault(); return patch(b.id, { indent: b.indent - 1 || undefined }); }
      if (b.type !== 'text') { e.preventDefault(); patch(b.id, { type: 'text', checked: undefined }); return setFocus({ id: b.id, pos: 0 }); }
      if (i === 0) return;
      e.preventDefault();
      const prev = blocks[i - 1];
      if (NO_TEXT.has(prev.type)) return v === '' ? remove(b.id) : undefined; // bloco vazio depois de imagem/tabela: some
      update((bs) => bs.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: x.text + v } : x)));
      return setFocus({ id: prev.id, pos: prev.text.length });
    }
    if (e.key === 'Delete' && s === v.length && end === v.length && i < blocks.length - 1) {
      const next = blocks[i + 1];
      if (NO_TEXT.has(next.type)) return;
      e.preventDefault();
      update((bs) => bs.filter((x) => x.id !== next.id).map((x) => (x.id === b.id ? { ...x, text: v + next.text } : x)));
      return setFocus({ id: b.id, pos: v.length });
    }
    // setas: passa para o bloco de cima/baixo quando o cursor está na primeira/última linha
    const oneLine = el.scrollHeight <= parseFloat(getComputedStyle(el).lineHeight) * 1.6;
    if (e.key === 'ArrowUp' && s === end && (s === 0 || (oneLine && !v.slice(0, s).includes('\n')))) {
      const prev = blocks.slice(0, i).reverse().find((x) => !NO_TEXT.has(x.type));
      e.preventDefault();
      if (prev) setFocus({ id: prev.id, pos: Math.min(prev.text.length, s) }); else titleRef.current?.focus();
    }
    if (e.key === 'ArrowDown' && s === end && (s === v.length || (oneLine && !v.slice(s).includes('\n')))) {
      const next = blocks.slice(i + 1).find((x) => !NO_TEXT.has(x.type));
      if (next) { e.preventDefault(); setFocus({ id: next.id, pos: Math.min(next.text.length, s) }); }
      else if (b.type === 'code' || NO_TEXT.has(blocks.at(-1).type)) { e.preventDefault(); insertAfter(blocks.at(-1).id, emptyBlock(), 0); }
    }
  };

  const paste = (e, b) => {
    if (ro) return;
    const files = [...(e.clipboardData.files ?? [])];
    if (files.length) { e.preventDefault(); return attach(files, b); } // print, vídeo ou arquivo copiado
    if (b.type === 'code') return;
    const html = e.clipboardData.getData('text/html');
    let text = e.clipboardData.getData('text/plain');
    if (html) { try { text = htmlToMarkdown(html, { maxHeading: 5 }) || text; } catch {} }
    if (!text.includes('\n') && !text.includes('\t')) return;
    e.preventDefault();
    const el = e.currentTarget, s = el.selectionStart, end = el.selectionEnd;
    const parsed = textToBlocks(text);
    if (!parsed.length) return;
    // 1ª linha cola no bloco atual (se for texto ou se o bloco estava vazio); as outras viram blocos novos
    const before = b.text.slice(0, s), after = b.text.slice(end);
    const [first, ...rest] = parsed;
    const merge = !NO_TEXT.has(first.type) && (first.type === 'text' || before === '');
    const cur = merge
      ? { ...b, type: before === '' && first.type !== 'text' ? first.type : b.type, text: before + first.text, ...(first.checked && { checked: true }), ...(first.indent && { indent: first.indent }) }
      : { ...b, text: before };
    const list = merge ? rest : parsed;
    const lastText = [...list].reverse().find((x) => !NO_TEXT.has(x.type));
    const tail = after && lastText ? list.map((x) => (x === lastText ? { ...x, text: x.text + after } : x)) : list;
    const head = after && !lastText ? { ...cur, text: cur.text + after } : cur;
    const drop = !merge && !cur.text && cur.type === 'text'; // bloco vazio que só recebeu a tabela/lista colada
    update((bs) => { const i = bs.findIndex((x) => x.id === b.id); return [...bs.slice(0, i), ...(drop ? [] : [head]), ...tail, ...bs.slice(i + 1)]; });
    const target = lastText ?? (drop ? null : head);
    if (target) setFocus({ id: target.id, pos: target.text.length - (after && lastText ? after.length : 0) });
  };

  useLayoutEffect(() => { if (state === 'ready' && wantTitle.current) { wantTitle.current = false; titleRef.current?.focus(); } }, [state]);
  // aplica o foco pedido depois do render
  useLayoutEffect(() => {
    if (!focus) return;
    const el = document.querySelector(`.note-page [data-block="${focus.id}"]`);
    if (!el) { if (editing !== focus.id) setEditing(focus.id); else setFocus(null); return; } // ainda formatado: troca pelo campo e tenta de novo
    el.focus();
    if (el.tagName === 'TEXTAREA') el.setSelectionRange(focus.pos, focus.pos);
    setFocus(null);
  }, [focus, blocks, editing]);

  // arrastar blocos para reordenar
  const blockDragOver = (e, i) => {
    if (dragBlock.current === null) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const at = e.clientY < r.top + r.height / 2 ? i : i + 1;
    if (dragOver !== at) setDragOver(at);
  };
  const blockDrop = (e) => {
    if (dragBlock.current === null) return;
    e.preventDefault(); e.stopPropagation();
    const from = dragBlock.current, to = dragOver;
    dragBlock.current = null; setDragOver(null);
    if (from === null || to === null || to === from || to === from + 1) return;
    update((bs) => { const out = [...bs], [m] = out.splice(from, 1); out.splice(to > from ? to - 1 : to, 0, m); return out; });
  };

  const byId = useMemo(() => new Map((notes ?? []).map((n) => [n.id, n])), [notes]);
  const crumbs = useMemo(() => {
    const out = [];
    if (isCard) return out; // o quadro já está atrás do cartão
    for (let p = byId.get(noteId)?.parent, k = 0; p && k < 50; p = byId.get(p)?.parent, k++) out.unshift(byId.get(p));
    return out.filter(Boolean);
  }, [byId, noteId, isCard]);
  const linked = new Set(blocks.filter((b) => b.type === 'page').map((b) => b.ref));
  const subpages = isCard ? [] : childrenOf(notes, noteId).filter((n) => n.kind === 'note' && !n.folder && !linked.has(n.id));
  const [copied, setCopied] = useState(false);
  const share = async () => { if (await copyText(shareUrl(sid, route ?? noteRoute(noteId)))) { setCopied(true); setTimeout(() => setCopied(false), 1800); } };

  const toggleSource = () => {
    if (source !== null) { setSource(null); setEditing(null); return; } // os blocos já acompanham o texto digitado
    setSource(rawMd.current ?? blocksToMd(latest.current.blocks.filter((x) => !x.pending), noteId, titleFor));
    setSlash(null); setEditing(null);
  };
  const editSource = (v) => {
    if (ro) return;
    setSource(v); rawMd.current = v;
    setBlocks(mdToBlocks(v, noteId).concat(latest.current.blocks.filter((x) => x.pending)));
    touch();
  };
  const [mdCopied, setMdCopied] = useState(false);
  const copyMd = async () => { // copia o markdown (fonte) da nota como está agora no editor
    const md = rawMd.current ?? blocksToMd(latest.current.blocks.filter((x) => !x.pending), noteId, titleFor);
    if (await copyText(md)) { setMdCopied(true); setTimeout(() => setMdCopied(false), 1800); } else setSaving('Could not copy');
  };
  const del = async () => {
    const count = (notes ?? []).filter((n) => n.id !== noteId && isInside(notes, n.id, noteId)).length;
    if (!window.confirm(`Delete "${title || UNTITLED}"${count ? ` and ${count} note(s) inside it` : ''}? This cannot be undone.`)) return;
    try {
      clearTimeout(timer.current); dirty.current = false;
      if (isDoc) await api.deleteDoc(sid, noteId); else await api.deleteNote(sid, noteId);
      onDeleted(byId.get(noteId)?.parent ?? null);
    } catch (err) { setSaving(err.message); }
  };
  const toggleLock = async () => {
    try {
      if (!locked) await flush(); // grava o que faltou antes de travar
      const r = isDoc ? await api.lockDoc(sid, noteId, !locked) : await api.lockNote(sid, noteId, !locked);
      setLocked(r.locked); setEditing(null); setSlash(null);
      setSaving(r.locked ? 'Locked: read-only' : 'Unlocked');
    } catch (err) { setSaving(err.message); }
  };

  let num = 0;
  const header = (
    <header>
      {isCard ? <button type="button" className="link note-close" title="Close" onClick={onBack}>✕</button> : <button type="button" className="link back" onClick={onBack}>←</button>}
      <strong className="note-crumbs">
        <span>
          {crumbs.map((c) => <span key={c.id}>{c.folder ? titleOf(c) : <button type="button" className="link" onClick={() => onOpen(c.id)}>{titleOf(c)}</button>} / </span>)}
          {locked && '🔒 '}{title || UNTITLED}
        </span>
        <small>{saving || (meta?.by ? `Edited by ${meta.by} · ${new Date(meta.ts).toLocaleString('en-US')}` : meta?.ts ? `Edited · ${new Date(meta.ts).toLocaleString('en-US')}` : '')}</small>
      </strong>
      {viewers.length > 0 && (
        <div className="note-viewers" title={`Viewing now: ${viewers.map((l) => (l === me ? `${l} (you)` : l)).join(', ')}`}>
          {viewers.slice(0, 6).map((l) => <span key={l} className={`note-viewer${l === me ? ' me' : ''}`}>{Avatar ? <Avatar login={l} size={26} /> : l[0]}</span>)}
          {viewers.length > 6 && <span className="note-viewer more">+{viewers.length - 6}</span>}
        </div>
      )}
      {state === 'ready' && (
        <>
          <button type="button" className="secondary" title="Copy this page link (pasted in the chat, it opens right here)" onClick={share}>{copied ? '✓ Copied' : '🔗 Link'}</button>
          {isDoc && <button type="button" className={`secondary${source !== null ? ' on' : ''}`} title={source !== null ? 'Back to the block editor' : 'Edit directly in markdown (.md)'} onClick={toggleSource}>{source !== null ? '🧱 Blocks' : '📝 Source'}</button>}
          {isDoc && <button type="button" className="secondary" title="Copy the source (.md) of this note" onClick={copyMd}>{mdCopied ? '✓ Copied' : '📋 .md'}</button>}
          <button type="button" className={`secondary note-lock-btn${locked ? ' on' : ''}`} title={locked ? 'Unlock to edit' : 'Lock: nobody edits until it is unlocked'} onClick={toggleLock}>
            {locked ? '🔒 Locked' : '🔓 Lock'}
          </button>
          <button type="button" className="secondary danger" disabled={locked} onClick={del}>Delete</button>
        </>
      )}
    </header>
  );

  if (state !== 'ready') {
    return (
      <section className="chat note-page">
        {header}
        <div className="note-scroll"><p className="note-empty">
          {state === 'loading' ? 'Loading…' : state === 'missing' ? 'This note no longer exists.' : state === 'nokey' ? '🔒 Could not open: the server key is different from the one used in this note.' : (errMsg || 'Could not open the note.')}
        </p></div>
      </section>
    );
  }

  return (
    <section className={`chat note-page${ro ? ' readonly' : ''}${isCard ? ' card-page' : ''}`}>
      {header}
      <input ref={picker} type="file" hidden multiple onChange={(e) => { const f = [...e.target.files]; e.target.value = ''; attach(f, pickFor.current); pickFor.current = null; }} />
      <div
        className={`note-scroll${fileDrop ? ' file-drop' : ''}`}
        onClick={(e) => { if (ro || source !== null || e.target !== e.currentTarget) return; const last = blocks.at(-1); if (last && last.type === 'text' && !last.text) setFocus({ id: last.id, pos: 0 }); else insertAfter(last.id, emptyBlock(), 0); }}
        onDragOver={(e) => { if (!ro && dragBlock.current === null && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setFileDrop(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFileDrop(false); }}
        onDrop={(e) => { if (dragBlock.current !== null || !e.dataTransfer.files.length) return; e.preventDefault(); setFileDrop(false); attach([...e.dataTransfer.files], null); }}
      >
        <div className="note-doc">
          {ro && <p className="note-ro-banner">🔒 Note locked: read-only. Click “Locked” at the top to edit.</p>}
          <AutoText
            inputRef={titleRef}
            className="note-title-input"
            placeholder={UNTITLED}
            value={title}
            readOnly={ro}
            onChange={(e) => { if (ro) return; setTitle(e.target.value.replace(/\n/g, ' ')); titleDirty.current = true; if (!isDoc) touch(); }}
            onBlur={() => commitTitle()}
            onKeyDown={(e) => {
              if (ro) return;
              if (e.key === 'Enter' || (e.key === 'ArrowDown' && e.currentTarget.selectionStart === title.length)) {
                e.preventDefault();
                const first = blocks.find((b) => !NO_TEXT.has(b.type));
                if (e.key === 'Enter' && blocks[0] && !(blocks[0].type === 'text' && !blocks[0].text)) { const nb = emptyBlock(); update((bs) => [nb, ...bs]); setFocus({ id: nb.id, pos: 0 }); }
                else if (first) setFocus({ id: first.id, pos: 0 });
                else { const nb = emptyBlock(); update((bs) => [nb, ...bs]); setFocus({ id: nb.id, pos: 0 }); }
              }
            }}
          />
          {source !== null && <AutoText className="note-source" value={source} readOnly={ro} spellCheck={false} placeholder="Note markdown…" onChange={(e) => editSource(e.target.value)} />}
          {source === null && <div className="note-blocks" onDragOver={(e) => dragBlock.current !== null && e.preventDefault()} onDrop={blockDrop}>
            {blocks.map((b, i) => {
              num = b.type === 'number' ? (blocks[i - 1]?.type === 'number' && (blocks[i - 1].indent ?? 0) === (b.indent ?? 0) ? num + 1 : 1) : 0;
              const showRaw = !ro && (editing === b.id || !b.text || !hasInline(b.text) || b.type === 'code');
              const page = b.type === 'page' ? byId.get(b.ref) : null;
              const label = TYPES.find((t) => t.type === b.type)?.label;
              const delKey = (e) => { if (!ro && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); remove(b.id); } };
              return (
                <div
                  key={b.id}
                  className={`nb nb-${b.type}${b.checked ? ' done' : ''}${dragOver === i ? ' drop-before' : ''}${dragOver === i + 1 && i === blocks.length - 1 ? ' drop-after' : ''}`}
                  style={b.indent ? { marginLeft: b.indent * 24 } : undefined}
                  onDragOver={(e) => blockDragOver(e, i)}
                >
                  {!ro && (
                    <div className="nb-gutter">
                      <button type="button" tabIndex={-1} title="New block below (type / to choose the type)" onClick={() => insertAfter(b.id, emptyBlock(), 0)}>+</button>
                      <span
                        className="nb-handle" title="Drag to move" draggable
                        onDragStart={(e) => { dragBlock.current = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.text); e.dataTransfer.setDragImage(e.currentTarget.parentElement.parentElement, 0, 0); }}
                        onDragEnd={() => { dragBlock.current = null; setDragOver(null); }}
                      >⋮⋮</span>
                    </div>
                  )}
                  {b.type === 'bullet' && <span className="nb-mark">{['•', '◦', '▪'][(b.indent ?? 0) % 3]}</span>}
                  {b.type === 'number' && <span className="nb-mark">{num}.</span>}
                  {b.type === 'todo' && <input type="checkbox" className="nb-check" checked={!!b.checked} disabled={ro} onChange={(e) => patch(b.id, { checked: e.target.checked || undefined })} />}
                  {b.type === 'callout' && <span className="nb-mark">💡</span>}
                  {b.type === 'divider' ? (
                    <hr data-block={b.id} tabIndex={0} onKeyDown={delKey} />
                  ) : b.type === 'page' ? (
                    <button type="button" data-block={b.id} className="nb-pagelink" onClick={() => page && onOpen(page.id)} onKeyDown={delKey}>
                      📄 {page ? titleOf(page) : 'Note deleted'}
                    </button>
                  ) : b.type === 'table' ? (
                    <div data-table={b.id} className="nb-grow"><NoteTable b={b} ro={ro} onChange={(rows) => patch(b.id, { rows })} onRemove={() => remove(b.id)} /></div>
                  ) : MEDIA.has(b.type) ? (
                    <div data-block={b.id} tabIndex={0} className="nb-grow nb-media-wrap" onKeyDown={delKey}>
                      {isDoc ? <DocMedia sid={sid} noteId={noteId} b={b} onZoom={setZoom} /> : <NoteMedia sid={sid} secret={secret} b={b} onZoom={setZoom} />}
                      {!ro && !b.pending && <button type="button" className="nb-media-del" title="Remove" onClick={() => remove(b.id)}>✕</button>}
                    </div>
                  ) : showRaw ? (
                    <AutoText
                      data-block={b.id}
                      className="nb-text"
                      value={b.text}
                      placeholder={editing === b.id ? (b.type === 'text' ? 'Type / for commands · Ctrl+B bold' : label) : HEADINGS.has(b.type) ? label : ''}
                      spellCheck={b.type !== 'code'}
                      onFocus={() => setEditing(b.id)}
                      onBlur={() => { setEditing((x) => (x === b.id ? null : x)); setTimeout(() => setSlash((sl) => (sl?.id === b.id ? null : sl)), 150); }}
                      onChange={(e) => onText(b, e.target.value, e.target)}
                      onKeyDown={(e) => keyDown(e, b, i)}
                      onPaste={(e) => paste(e, b)}
                    />
                  ) : b.type === 'code' ? (
                    <pre className="nb-text">{b.text}</pre>
                  ) : (
                    <div className="nb-text nb-view" onMouseDown={(e) => { if (ro || e.target.closest('a')) return; e.preventDefault(); setFocus({ id: b.id, pos: b.text.length }); setEditing(b.id); }}>
                      {b.text ? <InlineMd text={b.text} /> : ' '}
                    </div>
                  )}
                  {slash?.id === b.id && slashItems.length > 0 && (
                    <div className="nb-slash" onMouseDown={(e) => e.preventDefault()}>
                      {slashItems.map((t, k) => (
                        <button type="button" key={t.type} className={k === slash.i ? 'on' : ''} onMouseEnter={() => setSlash({ ...slash, i: k })} onClick={() => setType(b, t.type)}>
                          <span className="ic">{t.icon}</span><span>{t.label}</span><small>{t.hint}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>}
          {source === null && subpages.length > 0 && (
            <div className="note-sub">
              <h4>Notes inside this one</h4>
              {subpages.map((n) => <button type="button" key={n.id} className="nb-pagelink" onClick={() => onOpen(n.id)}>📄 {titleOf(n)}</button>)}
            </div>
          )}
          {source === null && !ro && !isCard && <button type="button" className="link note-new-sub" onClick={() => addPage(null)}>+ New note inside this one</button>}
        </div>
      </div>
      {zoom && <ImageViewer src={zoom} onClose={() => setZoom(null)} />}
    </section>
  );
}

// textarea que cresce com o texto (uma por bloco)
function AutoText({ inputRef, ...props }) {
  const ref = useRef(null);
  const fit = () => { const el = ref.current; if (el) { el.style.height = '0'; el.style.height = `${el.scrollHeight}px`; } };
  useLayoutEffect(fit, [props.value]);
  useEffect(() => { const ro = new ResizeObserver(() => requestAnimationFrame(fit)); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  return <textarea rows={1} ref={(el) => { ref.current = el; if (inputRef) inputRef.current = el; }} {...props} />;
}
