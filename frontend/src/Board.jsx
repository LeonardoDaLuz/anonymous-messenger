import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { encryptText } from './crypto.js';
import { mascotBus } from './mascotBus.js';
import { NotePage, copyText, createNote, newId, shareUrl, titleOf } from './Notes.jsx';

// Todo List do servidor, no estilo do Trello: quadros com colunas e cartões. O quadro é uma "nota" do tipo board
// (título e colunas no head cifrado); cada cartão é uma nota do tipo card dentro dele (coluna e ordem ficam no
// servidor, título e conteúdo cifrados). Abrir o cartão mostra o mesmo editor de blocos das notas.
export const TODO_KEY = '@todo'; // a Todo List pessoal (lateral, abaixo dos amigos) é um "servidor" só da conta: sid "personal"
export const boardRoute = (id, card) => `board:${id}${card ? `:${card}` : ''}`;
export const boardOf = (ch) => {
  const m = typeof ch === 'string' && /^board:([^:]+)(?::(.+))?$/.exec(ch);
  return m ? { board: m[1], card: m[2] ?? null } : null;
};
export const DEFAULT_COLS = () => [{ id: newId(), t: 'A fazer' }, { id: newId(), t: 'Fazendo' }, { id: newId(), t: 'Feito' }];

export function BoardsList({ notes, activeId, onOpen, viewers = {} }) {
  const boards = (notes ?? []).filter((n) => n.kind === 'board').sort((a, b) => a.pos - b.pos);
  if (notes === null) return <p className="hint notes-hint">Carregando…</p>;
  if (!boards.length) return <p className="hint notes-hint">Nenhum quadro ainda.</p>;
  return (
    <ul className="boards-list">
      {boards.map((b) => (
        <li key={b.id} className="note-node">
          <div className={`note-row${activeId === b.id ? ' active' : ''}`} style={{ paddingLeft: 10 }} onClick={() => onOpen(b.id)} title={titleOf(b)}>
            <span className="note-title">📋 {titleOf(b)}</span>
            {viewers[b.id]?.length > 0 && <span className="note-viewers-dot" title={`Vendo agora: ${viewers[b.id].join(', ')}`}>👁 {viewers[b.id].length}</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function BoardPage({ sid, boardId, cardId, secret, me, notes, setNotes, ev, viewersByNote = {}, Avatar, onOpenCard, onDeleted, onBack, onError }) {
  const salt = `server:${sid}`;
  const board = notes?.find((n) => n.id === boardId && n.kind === 'board') ?? null;
  const [title, setTitle] = useState(board?.title ?? '');
  const [cols, setCols] = useState(board?.cols ?? []);
  const editing = useRef(false); // enquanto edita título/colunas, não sobrescreve com o que chega do servidor
  const [adding, setAdding] = useState(null); // coluna com o campo de novo cartão aberto
  const [draft, setDraft] = useState('');
  const [drop, setDrop] = useState(null); // { col, index } onde o cartão arrastado vai entrar
  const [colDrop, setColDrop] = useState(null); // índice onde a coluna arrastada vai entrar
  const [copied, setCopied] = useState(false);
  const drag = useRef(null); // { kind: 'card' | 'col', id }

  useEffect(() => { if (board && !editing.current) { setTitle(board.title ?? ''); setCols(board.cols); } }, [board?.ts, board?.title, JSON.stringify(board?.cols)]);
  // avisa que você está vendo o quadro (o cartão aberto manda o dele)
  useEffect(() => {
    if (cardId) return undefined;
    const send = () => mascotBus.send?.({ type: 'noteview', server: sid, note: boardId });
    send();
    const iv = setInterval(send, 15000);
    return () => { clearInterval(iv); mascotBus.send?.({ type: 'noteview', server: sid, note: null }); };
  }, [sid, boardId, cardId]);

  const cards = useMemo(() => (notes ?? []).filter((n) => n.kind === 'card' && n.parent === boardId).sort((a, b) => a.pos - b.pos), [notes, boardId]);
  const colIds = new Set(cols.map((c) => c.id));
  const cardsOf = (colId, i) => cards.filter((c) => c.col === colId || (i === 0 && !colIds.has(c.col))); // cartão sem coluna válida cai na 1ª

  const saveHead = async (t, c) => {
    try {
      const head = await encryptText(JSON.stringify({ t, cols: c }), secret, salt, salt);
      await api.saveNote(sid, boardId, head);
      setNotes?.((ns) => ns?.map((n) => (n.id === boardId ? { ...n, title: t, cols: c } : n)));
    } catch (err) { onError?.(err.message); }
    editing.current = false;
  };
  const setColsSave = (c) => { setCols(c); saveHead(title, c); };

  const addCard = async (colId) => {
    const t = draft.trim();
    if (!t) return setAdding(null);
    setDraft('');
    const list = cardsOf(colId, cols.findIndex((c) => c.id === colId));
    try {
      const r = await createNote(sid, secret, boardId, t, { kind: 'card', col: colId, pos: (list.at(-1)?.pos ?? 0) + 1 });
      setNotes?.((ns) => (ns && !ns.some((n) => n.id === r.id) ? [...ns, { id: r.id, parent: boardId, pos: r.pos, kind: 'card', col: colId, title: t, cols: [], ck: null, locked: false, ts: r.ts }] : ns));
    } catch (err) { onError?.(err.message); }
  };
  const removeCol = async (c, i) => {
    const list = cardsOf(c.id, i);
    if (list.length && !window.confirm(`Apagar a coluna "${c.t}" e os ${list.length} cartão(ões) dela?`)) return;
    try {
      for (const card of list) await api.deleteNote(sid, card.id);
      setColsSave(cols.filter((x) => x.id !== c.id));
    } catch (err) { onError?.(err.message); }
  };
  const delBoard = async () => {
    if (!window.confirm(`Apagar o quadro "${title || 'Sem título'}" e todos os ${cards.length} cartões?`)) return;
    try { await api.deleteNote(sid, boardId); onDeleted(); } catch (err) { onError?.(err.message); }
  };
  const share = async () => { if (await copyText(shareUrl(sid, boardRoute(boardId)))) { setCopied(true); setTimeout(() => setCopied(false), 1800); } };

  // ----- arrastar cartões (entre colunas e dentro delas) -----
  const cardOver = (e, colId, i) => {
    if (drag.current?.kind !== 'card') return;
    e.preventDefault(); e.stopPropagation();
    const list = e.currentTarget.querySelectorAll(':scope > .board-card');
    let index = list.length;
    for (let k = 0; k < list.length; k++) { const r = list[k].getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { index = k; break; } }
    if (drop?.col !== colId || drop.index !== index) setDrop({ col: colId, index });
  };
  const cardDrop = async (e, colId, colIndex) => {
    if (drag.current?.kind !== 'card') return;
    e.preventDefault(); e.stopPropagation();
    const id = drag.current.id, index = drop?.col === colId ? drop.index : null;
    drag.current = null; setDrop(null);
    if (index === null) return;
    const shown = cardsOf(colId, colIndex), before = shown.slice(0, index).filter((c) => c.id !== id), after = shown.slice(index).filter((c) => c.id !== id);
    const a = before.at(-1), b = after[0];
    const pos = a && b ? (a.pos + b.pos) / 2 : a ? a.pos + 1 : b ? b.pos - 1 : 1;
    setNotes?.((ns) => ns?.map((n) => (n.id === id ? { ...n, col: colId, pos } : n))); // já move na tela
    try { await api.moveNote(sid, id, boardId, pos, colId); } catch (err) { onError?.(err.message); }
  };
  // ----- arrastar colunas -----
  const colOver = (e, i) => {
    if (drag.current?.kind !== 'col') return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect(), at = e.clientX < r.left + r.width / 2 ? i : i + 1;
    if (colDrop !== at) setColDrop(at);
  };
  const colDropped = (e) => {
    if (drag.current?.kind !== 'col') return;
    e.preventDefault();
    const from = cols.findIndex((c) => c.id === drag.current.id), to = colDrop;
    drag.current = null; setColDrop(null);
    if (from < 0 || to === null || to === from || to === from + 1) return;
    const out = [...cols], [m] = out.splice(from, 1);
    out.splice(to > from ? to - 1 : to, 0, m);
    setColsSave(out);
  };

  if (!board) {
    return (
      <section className="chat board-page">
        <header><button type="button" className="link back" onClick={onBack}>←</button><strong>Todo List</strong></header>
        <p className="note-empty">{notes === null ? 'Carregando…' : 'Este quadro não existe mais.'}</p>
      </section>
    );
  }
  const viewers = viewersByNote[boardId] ?? [];
  return (
    <section className="chat board-page">
      <header>
        <button type="button" className="link back" onClick={onBack}>←</button>
        <strong className="board-title">
          <input value={title} placeholder="Sem título" onFocus={() => { editing.current = true; }} onChange={(e) => setTitle(e.target.value)}
            onBlur={() => saveHead(title.trim(), cols)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          <small>{cards.length} cartões · {cols.length} colunas</small>
        </strong>
        {viewers.length > 0 && (
          <div className="note-viewers" title={`Vendo agora: ${viewers.join(', ')}`}>
            {viewers.slice(0, 6).map((l) => <span key={l} className={`note-viewer${l === me ? ' me' : ''}`}>{Avatar ? <Avatar login={l} size={26} /> : l[0]}</span>)}
          </div>
        )}
        {sid !== 'personal' && <button type="button" className="secondary" title="Copiar o link deste quadro" onClick={share}>{copied ? '✓ Copiado' : '🔗 Link'}</button>}
        <button type="button" className="secondary danger" onClick={delBoard}>Apagar</button>
      </header>
      <div className="board-scroll" onDragOver={(e) => drag.current?.kind === 'col' && e.preventDefault()} onDrop={colDropped}>
        {cols.map((c, i) => {
          const list = cardsOf(c.id, i);
          return (
            <div key={c.id} className={`board-col${colDrop === i ? ' drop-before' : ''}${colDrop === i + 1 && i === cols.length - 1 ? ' drop-after' : ''}`} onDragOver={(e) => colOver(e, i)}>
              <div className="board-col-head" draggable onDragStart={(e) => { if (e.target.tagName === 'INPUT') return e.preventDefault(); drag.current = { kind: 'col', id: c.id }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.t); }} onDragEnd={() => { drag.current = null; setColDrop(null); }}>
                <input value={c.t} onFocus={() => { editing.current = true; }} onChange={(e) => setCols(cols.map((x) => (x.id === c.id ? { ...x, t: e.target.value } : x)))}
                  onBlur={() => saveHead(title, cols)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
                <span className="board-count">{list.length}</span>
                <button type="button" className="link danger" title="Apagar coluna" onClick={() => removeCol(c, i)}>✕</button>
              </div>
              <div className="board-cards" onDragOver={(e) => cardOver(e, c.id, i)} onDrop={(e) => cardDrop(e, c.id, i)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrop(null); }}>
                {list.map((card, k) => (
                  <div
                    role="button" tabIndex={0} key={card.id}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenCard(card.id); } }}
                    className={`board-card${drop?.col === c.id && drop.index === k ? ' drop-before' : ''}${cardId === card.id ? ' open' : ''}`}
                    draggable
                    onDragStart={(e) => { drag.current = { kind: 'card', id: card.id }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', titleOf(card)); e.stopPropagation(); }}
                    onDragEnd={() => { drag.current = null; setDrop(null); }}
                    onClick={() => onOpenCard(card.id)}
                  >
                    <span className="board-card-title">{card.locked && '🔒 '}{titleOf(card)}</span>
                    {(card.ck || viewersByNote[card.id]?.length > 0) && (
                      <span className="board-card-meta">
                        {card.ck && <span className={`board-ck${card.ck[0] === card.ck[1] ? ' done' : ''}`}>☑ {card.ck[0]}/{card.ck[1]}</span>}
                        {viewersByNote[card.id]?.length > 0 && <span className="note-viewers-dot" title={`Vendo agora: ${viewersByNote[card.id].join(', ')}`}>👁 {viewersByNote[card.id].length}</span>}
                      </span>
                    )}
                  </div>
                ))}
                {drop?.col === c.id && drop.index === list.length && <div className="board-drop-end" />}
                {adding === c.id ? (
                  <div className="board-add">
                    <textarea autoFocus rows={2} value={draft} placeholder="Título do cartão (Enter para adicionar)" onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addCard(c.id); } if (e.key === 'Escape') { setAdding(null); setDraft(''); } }}
                      onBlur={() => { if (!draft.trim()) setAdding(null); }} />
                    <div><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => addCard(c.id)}>Adicionar</button> <button type="button" className="link" onClick={() => { setAdding(null); setDraft(''); }}>cancelar</button></div>
                  </div>
                ) : (
                  <button type="button" className="link board-add-btn" onClick={() => { setAdding(c.id); setDraft(''); }}>+ Adicionar cartão</button>
                )}
              </div>
            </div>
          );
        })}
        <button type="button" className="board-new-col" onClick={(e) => { const sc = e.currentTarget.parentElement; setColsSave([...cols, { id: newId(), t: 'Nova coluna' }]); setTimeout(() => { sc.scrollLeft = sc.scrollWidth; sc.querySelector('.board-col:last-of-type input')?.select(); }, 50); }}>+ Adicionar coluna</button>
      </div>
      {cardId && (
        <div className="card-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onOpenCard(null); }} onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) onOpenCard(null); }}>
          <div className="card-modal-box">
            <NotePage
              key={`${cardId}|${secret}`}
              kind="card"
              route={boardRoute(boardId, cardId)}
              sid={sid}
              noteId={cardId}
              secret={secret}
              me={me}
              notes={notes}
              ev={ev}
              viewers={viewersByNote[cardId] ?? []}
              Avatar={Avatar}
              onOpen={() => {}}
              onCreate={async () => null}
              onDeleted={() => onOpenCard(null)}
              onBack={() => onOpenCard(null)}
            />
          </div>
        </div>
      )}
    </section>
  );
}
