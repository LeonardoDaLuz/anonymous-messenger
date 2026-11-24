import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

// Todo List pessoal na lateral (abaixo dos amigos): uma lista por conta, guardada no servidor e igual em todos os aparelhos.
// Tarefa = { id, text, done }. Concluídas vão para o fim da lista.
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/-/g, '').slice(0, 16);
const FOLD_KEY = 'todo-folded';

export function PersonalTodo() {
  const [items, setItems] = useState(null); // null = carregando
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null); // { id, text }
  const [error, setError] = useState('');
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLD_KEY) === '1');
  const timer = useRef(0), dirty = useRef(false), latest = useRef([]);
  latest.current = items ?? [];

  const load = () => api.todos().then((r) => { if (!dirty.current) setItems(Array.isArray(r.items) ? r.items : []); }, () => setItems((cur) => cur ?? []));
  useEffect(() => {
    load();
    const onFocus = () => { if (!dirty.current) load(); }; // pegou alterações feitas em outro aparelho
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const flush = async () => {
    clearTimeout(timer.current); timer.current = 0;
    if (!dirty.current) return;
    dirty.current = false;
    try { await api.saveTodos(latest.current); setError(''); } catch (err) { dirty.current = true; setError(`Não salvou: ${err.message}`); }
  };
  useEffect(() => () => { flush(); }, []);
  const change = (fn) => {
    setItems((cur) => fn(cur ?? []));
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
  };

  const add = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    change((cur) => [...cur, { id: newId(), text: t.slice(0, 1000), done: false }]);
    setText('');
  };
  const toggle = (id) => change((cur) => cur.map((x) => (x.id === id ? { ...x, done: !x.done } : x)));
  const remove = (id) => change((cur) => cur.filter((x) => x.id !== id));
  const saveEdit = () => {
    if (!editing) return;
    const t = editing.text.trim();
    if (t) change((cur) => cur.map((x) => (x.id === editing.id ? { ...x, text: t.slice(0, 1000) } : x)));
    else remove(editing.id);
    setEditing(null);
  };
  const toggleFold = () => setFolded((f) => { const n = !f; try { localStorage.setItem(FOLD_KEY, n ? '1' : '0'); } catch {} return n; });

  const list = items ?? [];
  const pending = list.filter((x) => !x.done), done = list.filter((x) => x.done);
  const shown = [...pending, ...done];
  return (
    <div className="personal-todo">
      <h3 className="side-title">
        <button type="button" className="side-fold" aria-expanded={!folded} title={folded ? 'Mostrar o Todo List' : 'Recolher o Todo List'} onClick={toggleFold}>
          {folded ? '▸' : '▾'} Todo List{pending.length > 0 && <span className="todo-count">{pending.length}</span>}
        </button>
        {done.length > 0 && !folded && <button type="button" className="link todo-clear" title="Apagar as tarefas concluídas" onClick={() => change((cur) => cur.filter((x) => !x.done))}>limpar ✓</button>}
      </h3>
      {!folded && (
        <>
          <form className="todo-add" onSubmit={add}>
            <input value={text} maxLength={1000} placeholder="Nova tarefa…" onChange={(e) => setText(e.target.value)} />
          </form>
          {error && <p className="error">{error}</p>}
          {items === null ? <p className="hint">Carregando…</p> : shown.length === 0 ? <p className="hint">Nenhuma tarefa.</p> : (
            <ul className="todo-list">
              {shown.map((t) => (
                <li key={t.id} className={t.done ? 'done' : ''}>
                  <input type="checkbox" checked={t.done} onChange={() => toggle(t.id)} aria-label={t.done ? 'Reabrir' : 'Concluir'} />
                  {editing?.id === t.id ? (
                    <input
                      className="todo-edit" autoFocus value={editing.text} maxLength={1000}
                      onChange={(e) => setEditing({ id: t.id, text: e.target.value })}
                      onBlur={saveEdit}
                      onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(); else if (e.key === 'Escape') setEditing(null); }}
                    />
                  ) : (
                    <span className="todo-text" title="Duplo clique para editar" onDoubleClick={() => setEditing({ id: t.id, text: t.text })}>{t.text}</span>
                  )}
                  <button type="button" className="link todo-del" title="Apagar" aria-label="Apagar tarefa" onClick={() => remove(t.id)}>✕</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
