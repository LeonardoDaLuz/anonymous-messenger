import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { decryptText, encryptText } from './crypto.js';
import { InlineMd, hasInline } from './markdown.jsx';
import { htmlToMarkdown } from './htmlToMd.js';

// Notas do servidor, no estilo do Notion: páginas em árvore (arrasta uma para dentro da outra) e, dentro de cada
// página, um editor de blocos. Título e conteúdo vão cifrados com a mesma chave do servidor (vale para todos os
// canais); o backend só guarda a hierarquia e a ordem.
// head = {t: título} · body = {v: 1, t: título, b: [{id, type, text, checked?, indent?, ref?}]}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/-/g, '').slice(0, 12);
const emptyBlock = (type = 'text', extra = {}) => ({ id: newId(), type, text: '', ...extra });
export const noteRoute = (id) => `note:${id}`;
export const noteIdOf = (ch) => (typeof ch === 'string' && ch.startsWith('note:') ? ch.slice(5) : null);
const UNTITLED = 'Sem título';

const TYPES = [
  { type: 'text', label: 'Texto', icon: '¶', hint: 'Parágrafo comum' },
  { type: 'h1', label: 'Título 1', icon: 'H1', hint: '#' },
  { type: 'h2', label: 'Título 2', icon: 'H2', hint: '##' },
  { type: 'h3', label: 'Título 3', icon: 'H3', hint: '###' },
  { type: 'bullet', label: 'Lista', icon: '•', hint: '-' },
  { type: 'number', label: 'Lista numerada', icon: '1.', hint: '1.' },
  { type: 'todo', label: 'Tarefa', icon: '☐', hint: '[]' },
  { type: 'quote', label: 'Citação', icon: '❝', hint: '>' },
  { type: 'callout', label: 'Destaque', icon: '💡', hint: '!' },
  { type: 'code', label: 'Código', icon: '</>', hint: '```' },
  { type: 'divider', label: 'Divisor', icon: '—', hint: '---' },
  { type: 'page', label: 'Página', icon: '📄', hint: 'Nota dentro desta' },
];
const LIST_TYPES = new Set(['bullet', 'number', 'todo']);
const NO_TEXT = new Set(['divider', 'page']);
// atalhos de markdown digitados no começo do bloco
const SHORTCUTS = [
  [/^#\s/, 'h1'], [/^##\s/, 'h2'], [/^###\s/, 'h3'], [/^[-*+]\s/, 'bullet'], [/^1[.)]\s/, 'number'],
  [/^\[\s?\]\s/, 'todo'], [/^\[x\]\s/i, 'todo', { checked: true }], [/^>\s/, 'quote'], [/^!\s/, 'callout'], [/^```$/, 'code'],
];

// linha de markdown colada -> bloco
function lineToBlock(line) {
  if (/^---+\s*$/.test(line)) return emptyBlock('divider');
  for (const [re, type, extra] of SHORTCUTS) {
    if (type !== 'code' && re.test(line)) return { ...emptyBlock(type, extra), text: line.replace(re, '') };
  }
  return { ...emptyBlock(), text: line };
}
function textToBlocks(text) {
  const out = [], lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i])) { // bloco de código inteiro vira um bloco só
      const code = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      out.push({ ...emptyBlock('code'), text: code.join('\n') });
    } else if (lines[i].trim() !== '' || (out.length && out[out.length - 1].type !== 'text')) out.push(lineToBlock(lines[i]));
  }
  return out;
}

const cleanBlocks = (b) => (Array.isArray(b) ? b : []).filter((x) => x && typeof x === 'object' && TYPES.some((t) => t.type === x.type))
  .map((x) => ({ id: typeof x.id === 'string' ? x.id : newId(), type: x.type, text: typeof x.text === 'string' ? x.text : '',
    ...(x.checked && { checked: true }), ...(x.indent > 0 && { indent: Math.min(4, x.indent | 0) }), ...(typeof x.ref === 'string' && { ref: x.ref }) }));

// ---------- lista de notas (títulos decifrados) ----------
export function useNotes(sid, secret, ev) {
  const [notes, setNotes] = useState(null);
  const salt = `server:${sid}`;
  const reload = useCallback(async () => {
    if (!sid) return setNotes(null);
    const list = await api.notes(sid);
    const out = await Promise.all(list.map(async (n) => {
      const raw = await decryptText(n.head, secret, salt, salt);
      let title = null;
      try { title = raw === null ? null : String(JSON.parse(raw).t ?? ''); } catch {}
      return { ...n, title, locked: raw === null };
    }));
    setNotes(out);
  }, [sid, secret]);
  useEffect(() => { setNotes(null); reload().catch(() => setNotes([])); }, [reload]);
  useEffect(() => { if (ev && ev.server === sid) reload().catch(() => {}); }, [ev]);
  return [notes, reload, setNotes];
}

const titleOf = (n) => (n?.locked ? '🔒 Chave diferente' : n?.title || UNTITLED);
const childrenOf = (notes, parent) => (notes ?? []).filter((n) => (n.parent ?? null) === parent).sort((a, b) => a.pos - b.pos);
const isInside = (notes, id, ancestor) => { // id está dentro de ancestor (ou é ele)?
  const by = new Map((notes ?? []).map((n) => [n.id, n]));
  for (let p = id, k = 0; p && k < 1000; p = by.get(p)?.parent, k++) if (p === ancestor) return true;
  return false;
};

export async function createNote(sid, secret, parent, title = '') {
  const salt = `server:${sid}`;
  const head = await encryptText(JSON.stringify({ t: title }), secret, salt, salt);
  const body = await encryptText(JSON.stringify({ v: 1, t: title, b: [emptyBlock()] }), secret, salt, salt);
  return api.createNote(sid, parent, head, body);
}

// ---------- árvore na lateral ----------
const openKey = (sid) => `notes-open:${sid}`;
export function NotesTree({ sid, notes, activeId, onOpen, onCreate, onError }) {
  const [open, setOpen] = useState(() => { try { return new Set(JSON.parse(localStorage.getItem(openKey(sid)) || '[]')); } catch { return new Set(); } });
  const [hint, setHint] = useState(null); // { id, where: 'before' | 'inside' | 'after' } ou { id: null } (raiz)
  const drag = useRef(null);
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

  const move = async (id, parent, pos) => {
    try { await api.moveNote(sid, id, parent, pos); } catch (err) { onError?.(err.message); }
  };
  const drop = (e, target, where) => {
    e.preventDefault(); e.stopPropagation();
    const id = drag.current; drag.current = null; setHint(null);
    if (!id || (target && isInside(notes, target.id, id))) return; // não entra nela mesma nem numa filha
    if (!target) { const sib = childrenOf(notes, null).filter((n) => n.id !== id); return move(id, null, (sib.at(-1)?.pos ?? 0) + 1); }
    if (where === 'inside') {
      const sib = childrenOf(notes, target.id).filter((n) => n.id !== id);
      toggle(target.id, true);
      return move(id, target.id, (sib.at(-1)?.pos ?? 0) + 1);
    }
    const parent = target.parent ?? null, sib = childrenOf(notes, parent).filter((n) => n.id !== id), i = sib.findIndex((n) => n.id === target.id);
    const a = where === 'before' ? sib[i - 1] : sib[i], b = where === 'before' ? sib[i] : sib[i + 1];
    const pos = a && b ? (a.pos + b.pos) / 2 : a ? a.pos + 1 : b.pos - 1;
    return move(id, parent, pos);
  };
  const over = (e, n) => {
    if (!drag.current) return;
    e.preventDefault(); e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect(), f = (e.clientY - r.top) / r.height;
    const where = f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'inside';
    if (hint?.id !== n.id || hint.where !== where) setHint({ id: n.id, where });
  };

  const render = (parent, depth) => childrenOf(notes, parent).map((n) => {
    const kids = childrenOf(notes, n.id), isOpen = open.has(n.id);
    const h = hint?.id === n.id ? hint.where : '';
    return (
      <li key={n.id} className="note-node">
        <div
          className={`note-row${activeId === n.id ? ' active' : ''}${h ? ` drop-${h}` : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          draggable
          onDragStart={(e) => { drag.current = n.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', titleOf(n)); }}
          onDragEnd={() => { drag.current = null; setHint(null); }}
          onDragOver={(e) => over(e, n)}
          onDragLeave={() => h && setHint(null)}
          onDrop={(e) => drop(e, n, h || 'inside')}
          onClick={() => onOpen(n.id)}
          title={titleOf(n)}
        >
          <button type="button" className="note-caret" aria-label={isOpen ? 'Recolher' : 'Expandir'} onClick={(e) => { e.stopPropagation(); toggle(n.id); }}>
            {kids.length ? (isOpen ? '▾' : '▸') : '·'}
          </button>
          <span className="note-title">📄 {titleOf(n)}</span>
          <button type="button" className="note-add" title="Nova nota dentro desta" onClick={(e) => { e.stopPropagation(); toggle(n.id, true); onCreate(n.id); }}>+</button>
        </div>
        {isOpen && kids.length > 0 && <ul>{render(n.id, depth + 1)}</ul>}
      </li>
    );
  });

  return (
    <div
      className={`notes-tree${hint?.id === null ? ' drop-root' : ''}`}
      onDragOver={(e) => { if (drag.current) { e.preventDefault(); if (hint?.id !== null) setHint({ id: null }); } }}
      onDrop={(e) => drop(e, null)}
    >
      {notes === null ? <p className="hint">Carregando…</p> : notes.length === 0 ? <p className="hint">Nenhuma nota ainda.</p> : <ul>{render(null, 0)}</ul>}
      {notes?.length > 0 && <p className="notes-root-hint">Solte aqui para mover para a raiz</p>}
    </div>
  );
}

// ---------- página da nota (editor de blocos) ----------
export function NotePage({ sid, noteId, secret, me, notes, ev, onOpen, onCreate, onDeleted, onBack }) {
  const salt = `server:${sid}`;
  const [state, setState] = useState('loading'); // loading | ready | missing | locked
  const [title, setTitle] = useState('');
  const [blocks, setBlocks] = useState([]);
  const [meta, setMeta] = useState(null); // { by, ts }
  const [saving, setSaving] = useState('');
  const [focus, setFocus] = useState(null); // { id, pos } para aplicar depois do render
  const [editing, setEditing] = useState(null); // bloco com o cursor (mostra o texto cru)
  const [slash, setSlash] = useState(null); // { id, q, i }
  const [dragOver, setDragOver] = useState(null); // índice onde o bloco arrastado vai entrar
  const dirty = useRef(false), timer = useRef(0), latest = useRef({ title, blocks }), dragBlock = useRef(null), titleRef = useRef(null);
  latest.current = { title, blocks };

  const load = useCallback(async () => {
    try {
      const n = await api.note(sid, noteId);
      const raw = await decryptText(n.body, secret, salt, salt);
      if (raw === null) return setState('locked');
      let o = {};
      try { o = JSON.parse(raw); } catch {}
      const b = cleanBlocks(o.b);
      setTitle(typeof o.t === 'string' ? o.t : '');
      setBlocks(b.length ? b : [emptyBlock()]);
      setMeta({ by: n.by, ts: n.ts });
      setState('ready');
    } catch (err) {
      setState(/não encontrada/i.test(err.message) ? 'missing' : 'error');
    }
  }, [sid, noteId, secret]);
  useEffect(() => { load(); }, [load]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current); timer.current = 0;
    if (!dirty.current) return;
    dirty.current = false;
    const { title: t, blocks: b } = latest.current;
    setSaving('Salvando…');
    try {
      const head = await encryptText(JSON.stringify({ t }), secret, salt, salt);
      const body = await encryptText(JSON.stringify({ v: 1, t, b }), secret, salt, salt);
      const r = await api.saveNote(sid, noteId, head, body);
      setMeta({ by: me, ts: r.ts });
      setSaving(dirty.current ? 'Salvando…' : 'Salvo');
    } catch (err) {
      dirty.current = true;
      setSaving(`Não salvou: ${err.message}`);
    }
  }, [sid, noteId, secret, me]);
  const touch = () => { dirty.current = true; setSaving('Editando…'); clearTimeout(timer.current); timer.current = setTimeout(flush, 800); };
  useEffect(() => () => { flush(); }, [flush]); // saiu da nota: grava o que faltou
  useEffect(() => {
    const before = () => { if (dirty.current) flush(); };
    window.addEventListener('beforeunload', before);
    window.addEventListener('pagehide', before);
    return () => { window.removeEventListener('beforeunload', before); window.removeEventListener('pagehide', before); };
  }, [flush]);

  // outra pessoa mexeu nesta nota: recarrega (se você não estiver no meio de uma edição) ou some, se apagou
  useEffect(() => {
    if (!ev || ev.server !== sid || ev.id !== noteId || ev.from === me) return;
    if (ev.deleted) { setState('missing'); return; }
    if (!dirty.current && !timer.current) load();
  }, [ev]);

  // ----- edição -----
  const update = (fn) => { setBlocks((bs) => fn(bs)); touch(); };
  const patch = (id, p) => update((bs) => bs.map((b) => (b.id === id ? { ...b, ...p } : b)));
  const insertAfter = (id, nb, pos = 0) => { update((bs) => { const i = bs.findIndex((b) => b.id === id); return [...bs.slice(0, i + 1), ...[].concat(nb), ...bs.slice(i + 1)]; }); setFocus({ id: [].concat(nb).at(-1).id, pos }); };
  const remove = (id, focusPrev = true) => {
    const i = blocks.findIndex((b) => b.id === id);
    const prev = blocks.slice(0, i).reverse().find((b) => !NO_TEXT.has(b.type));
    update((bs) => { const out = bs.filter((b) => b.id !== id); return out.length ? out : [emptyBlock()]; });
    if (focusPrev && prev) setFocus({ id: prev.id, pos: prev.text.length });
  };

  const addPage = async (afterId) => {
    try {
      const r = await onCreate(noteId, false);
      if (!r) return;
      const nb = emptyBlock('page', { ref: r.id });
      if (afterId) {
        update((bs) => { const i = bs.findIndex((b) => b.id === afterId), cur = bs[i];
          return cur && !cur.text && cur.type === 'text' ? [...bs.slice(0, i), nb, ...bs.slice(i + 1)] : [...bs.slice(0, i + 1), nb, ...bs.slice(i + 1)]; });
      } else update((bs) => [...bs, nb]);
      await flush();
      onOpen(r.id);
    } catch {}
  };

  const setType = (b, type) => {
    setSlash(null);
    if (type === 'page') { if (b.text.startsWith('/')) patch(b.id, { text: '' }); return addPage(b.id); }
    if (type === 'divider') {
      const nb = emptyBlock();
      update((bs) => { const i = bs.findIndex((x) => x.id === b.id); return [...bs.slice(0, i), { ...b, type: 'divider', text: '' }, nb, ...bs.slice(i + 1)]; });
      return setFocus({ id: nb.id, pos: 0 });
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

  const slashItems = slash ? TYPES.filter((t) => !slash.q || t.label.toLowerCase().includes(slash.q) || t.type.includes(slash.q)) : [];

  const keyDown = (e, b, i) => {
    const el = e.currentTarget, s = el.selectionStart, end = el.selectionEnd, v = b.text;
    if (slash?.id === b.id && slashItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return setSlash({ ...slash, i: (slash.i + 1) % slashItems.length }); }
      if (e.key === 'ArrowUp') { e.preventDefault(); return setSlash({ ...slash, i: (slash.i - 1 + slashItems.length) % slashItems.length }); }
      if (e.key === 'Enter') { e.preventDefault(); return setType(b, slashItems[slash.i].type); }
      if (e.key === 'Escape') { e.preventDefault(); return setSlash(null); }
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      if (b.type === 'code') { patch(b.id, { text: `${v.slice(0, s)}  ${v.slice(end)}` }); return setFocus({ id: b.id, pos: s + 2 }); }
      patch(b.id, { indent: Math.max(0, Math.min(4, (b.indent ?? 0) + (e.shiftKey ? -1 : 1))) || undefined });
      return setFocus({ id: b.id, pos: s });
    }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      if (LIST_TYPES.has(b.type) && v === '') return patch(b.id, { type: 'text', checked: undefined }); // Enter na lista vazia sai da lista
      const type = LIST_TYPES.has(b.type) ? b.type : 'text';
      const nb = { ...emptyBlock(type), text: v.slice(end), ...(b.indent && { indent: b.indent }) };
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
      if (NO_TEXT.has(prev.type)) return update((bs) => bs.filter((x) => x.id !== prev.id));
      update((bs) => bs.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: x.text + v } : x)));
      return setFocus({ id: prev.id, pos: prev.text.length });
    }
    if (e.key === 'Delete' && s === v.length && end === v.length && i < blocks.length - 1) {
      const next = blocks[i + 1];
      e.preventDefault();
      if (NO_TEXT.has(next.type)) return update((bs) => bs.filter((x) => x.id !== next.id));
      update((bs) => bs.filter((x) => x.id !== next.id).map((x) => (x.id === b.id ? { ...x, text: v + next.text } : x)));
      return setFocus({ id: b.id, pos: v.length });
    }
    // setas: passa para o bloco de cima/baixo quando o cursor está na primeira/última linha
    const oneLine = el.scrollHeight <= parseFloat(getComputedStyle(el).lineHeight) * 1.6;
    if (e.key === 'ArrowUp' && s === end && (s === 0 || (oneLine && !v.slice(0, s).includes('\n')))) {
      const prev = blocks.slice(0, i).reverse().find((x) => !NO_TEXT.has(x.type));
      if (prev) { e.preventDefault(); setFocus({ id: prev.id, pos: Math.min(prev.text.length, s) }); }
      else if (i === 0 || !prev) { e.preventDefault(); titleRef.current?.focus(); }
    }
    if (e.key === 'ArrowDown' && s === end && (s === v.length || (oneLine && !v.slice(s).includes('\n')))) {
      const next = blocks.slice(i + 1).find((x) => !NO_TEXT.has(x.type));
      if (next) { e.preventDefault(); setFocus({ id: next.id, pos: Math.min(next.text.length, s) }); }
      else if (b.type === 'code' || NO_TEXT.has(blocks.at(-1).type)) { e.preventDefault(); insertAfter(blocks.at(-1).id, emptyBlock(), 0); }
    }
  };

  const paste = (e, b) => {
    if (b.type === 'code') return;
    const html = e.clipboardData.getData('text/html');
    let text = e.clipboardData.getData('text/plain');
    if (html) { try { text = htmlToMarkdown(html) || text; } catch {} }
    if (!text.includes('\n')) return;
    e.preventDefault();
    const el = e.currentTarget, s = el.selectionStart, end = el.selectionEnd;
    const parsed = textToBlocks(text);
    if (!parsed.length) return;
    const before = b.text.slice(0, s), after = b.text.slice(end);
    // 1ª linha cola no bloco atual (se for texto ou se o bloco estava vazio); as outras viram blocos novos
    const [first, ...rest] = parsed;
    const merge = first.type === 'text' || before === '';
    const cur = merge
      ? { ...b, type: before === '' && first.type !== 'text' ? first.type : b.type, text: before + first.text, ...(first.checked && { checked: true }) }
      : { ...b, text: before };
    const list = merge ? rest : parsed;
    const last = list.at(-1);
    const caret = last ? last.text.length : cur.text.length;
    const tail = last ? [...list.slice(0, -1), { ...last, text: last.text + after }] : [];
    const head = last ? cur : { ...cur, text: cur.text + after };
    update((bs) => { const i = bs.findIndex((x) => x.id === b.id); return [...bs.slice(0, i), head, ...tail, ...bs.slice(i + 1)]; });
    setFocus({ id: last ? last.id : b.id, pos: caret });
  };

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
    e.preventDefault();
    const from = dragBlock.current, to = dragOver;
    dragBlock.current = null; setDragOver(null);
    if (from === null || to === null || to === from || to === from + 1) return;
    update((bs) => { const out = [...bs], [m] = out.splice(from, 1); out.splice(to > from ? to - 1 : to, 0, m); return out; });
  };

  const byId = useMemo(() => new Map((notes ?? []).map((n) => [n.id, n])), [notes]);
  const crumbs = useMemo(() => {
    const out = [];
    for (let p = byId.get(noteId)?.parent, k = 0; p && k < 50; p = byId.get(p)?.parent, k++) out.unshift(byId.get(p));
    return out.filter(Boolean);
  }, [byId, noteId]);
  const linked = new Set(blocks.filter((b) => b.type === 'page').map((b) => b.ref));
  const subpages = childrenOf(notes, noteId).filter((n) => !linked.has(n.id));

  const del = async () => {
    const count = (notes ?? []).filter((n) => n.id !== noteId && isInside(notes, n.id, noteId)).length;
    if (!window.confirm(`Apagar "${title || UNTITLED}"${count ? ` e ${count} nota(s) dentro dela` : ''}? Não dá para desfazer.`)) return;
    try {
      clearTimeout(timer.current); dirty.current = false;
      await api.deleteNote(sid, noteId);
      onDeleted(byId.get(noteId)?.parent ?? null);
    } catch (err) { setSaving(err.message); }
  };

  let num = 0;
  const header = (
    <header>
      <button type="button" className="link back" onClick={onBack}>←</button>
      <strong className="note-crumbs">
        <span>
          {crumbs.map((c) => <span key={c.id}><button type="button" className="link" onClick={() => onOpen(c.id)}>{titleOf(c)}</button> / </span>)}
          {title || UNTITLED}
        </span>
        <small>{saving || (meta?.by ? `Editado por ${meta.by} · ${new Date(meta.ts).toLocaleString()}` : '')}</small>
      </strong>
      {state === 'ready' && <button type="button" className="secondary danger" onClick={del}>Apagar</button>}
    </header>
  );

  if (state !== 'ready') {
    return (
      <section className="chat note-page">
        {header}
        <div className="note-scroll"><p className="note-empty">
          {state === 'loading' ? 'Carregando…' : state === 'missing' ? 'Esta nota não existe mais.' : state === 'locked' ? '🔒 Não foi possível abrir: a chave do servidor está diferente da usada nesta nota.' : 'Não foi possível abrir a nota.'}
        </p></div>
      </section>
    );
  }

  return (
    <section className="chat note-page">
      {header}
      <div className="note-scroll" onClick={(e) => { if (e.target === e.currentTarget) { const last = blocks.at(-1); if (last && last.type === 'text' && !last.text) setFocus({ id: last.id, pos: 0 }); else insertAfter(last.id, emptyBlock(), 0); } }}>
        <div className="note-doc">
          <AutoText
            inputRef={titleRef}
            className="note-title-input"
            placeholder={UNTITLED}
            value={title}
            onChange={(e) => { setTitle(e.target.value.replace(/\n/g, ' ')); touch(); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || (e.key === 'ArrowDown' && e.currentTarget.selectionStart === title.length)) {
                e.preventDefault();
                const first = blocks.find((b) => !NO_TEXT.has(b.type));
                if (e.key === 'Enter' || !first) { const nb = emptyBlock(); update((bs) => [nb, ...bs]); setFocus({ id: nb.id, pos: 0 }); }
                else setFocus({ id: first.id, pos: 0 });
              }
            }}
          />
          <div className="note-blocks" onDragOver={(e) => dragBlock.current !== null && e.preventDefault()} onDrop={blockDrop}>
            {blocks.map((b, i) => {
              num = b.type === 'number' ? (blocks[i - 1]?.type === 'number' && (blocks[i - 1].indent ?? 0) === (b.indent ?? 0) ? num + 1 : 1) : 0;
              const showRaw = editing === b.id || !b.text || !hasInline(b.text) || b.type === 'code';
              const page = b.type === 'page' ? byId.get(b.ref) : null;
              return (
                <div
                  key={b.id}
                  className={`nb nb-${b.type}${b.checked ? ' done' : ''}${dragOver === i ? ' drop-before' : ''}${dragOver === i + 1 && i === blocks.length - 1 ? ' drop-after' : ''}`}
                  style={b.indent ? { marginLeft: b.indent * 24 } : undefined}
                  onDragOver={(e) => blockDragOver(e, i)}
                >
                  <div className="nb-gutter">
                    <button type="button" tabIndex={-1} title="Novo bloco abaixo (digite / para escolher o tipo)" onClick={() => insertAfter(b.id, emptyBlock(), 0)}>+</button>
                    <span
                      className="nb-handle" title="Arraste para mover" draggable
                      onDragStart={(e) => { dragBlock.current = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.text); e.dataTransfer.setDragImage(e.currentTarget.parentElement.parentElement, 0, 0); }}
                      onDragEnd={() => { dragBlock.current = null; setDragOver(null); }}
                    >⋮⋮</span>
                  </div>
                  {b.type === 'bullet' && <span className="nb-mark">•</span>}
                  {b.type === 'number' && <span className="nb-mark">{num}.</span>}
                  {b.type === 'todo' && <input type="checkbox" className="nb-check" checked={!!b.checked} onChange={(e) => patch(b.id, { checked: e.target.checked || undefined })} />}
                  {b.type === 'callout' && <span className="nb-mark">💡</span>}
                  {b.type === 'divider' ? (
                    <hr data-block={b.id} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); remove(b.id); } }} />
                  ) : b.type === 'page' ? (
                    <button type="button" data-block={b.id} className="nb-pagelink" onClick={() => page && onOpen(page.id)} onKeyDown={(e) => { if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); remove(b.id); } }}>
                      📄 {page ? titleOf(page) : 'Nota apagada'}
                    </button>
                  ) : showRaw ? (
                    <AutoText
                      data-block={b.id}
                      className="nb-text"
                      value={b.text}
                      placeholder={editing === b.id ? (b.type === 'text' ? 'Digite / para comandos' : TYPES.find((t) => t.type === b.type)?.label) : b.type.startsWith('h') ? TYPES.find((t) => t.type === b.type)?.label : ''}
                      spellCheck={b.type !== 'code'}
                      onFocus={() => setEditing(b.id)}
                      onBlur={() => { setEditing((x) => (x === b.id ? null : x)); setTimeout(() => setSlash((sl) => (sl?.id === b.id ? null : sl)), 150); }}
                      onChange={(e) => onText(b, e.target.value, e.target)}
                      onKeyDown={(e) => keyDown(e, b, i)}
                      onPaste={(e) => paste(e, b)}
                    />
                  ) : (
                    <div className="nb-text nb-view" onMouseDown={(e) => { if (e.target.closest('a')) return; e.preventDefault(); setFocus({ id: b.id, pos: b.text.length }); setEditing(b.id); }}>
                      <InlineMd text={b.text} />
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
          </div>
          {subpages.length > 0 && (
            <div className="note-sub">
              <h4>Notas dentro desta</h4>
              {subpages.map((n) => <button type="button" key={n.id} className="nb-pagelink" onClick={() => onOpen(n.id)}>📄 {titleOf(n)}</button>)}
            </div>
          )}
          <button type="button" className="link note-new-sub" onClick={() => addPage(null)}>+ Nova nota dentro desta</button>
        </div>
      </div>
    </section>
  );
}

// textarea que cresce com o texto (uma por bloco)
function AutoText({ inputRef, ...props }) {
  const ref = useRef(null);
  const fit = () => { const el = ref.current; if (el) { el.style.height = '0'; el.style.height = `${el.scrollHeight}px`; } };
  useLayoutEffect(fit, [props.value]);
  useEffect(() => { const ro = new ResizeObserver(fit); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  return <textarea rows={1} ref={(el) => { ref.current = el; if (inputRef) inputRef.current = el; }} {...props} />;
}
