import { useEffect, useState } from 'react';
import { addSticker, listStickers, removeSticker } from './stickers.js';

// Stickers: toque para enviar, segure/clique em ✕ para apagar. "＋ Criar sticker" aceita PNG ou GIF.
export default function StickerPicker({ me, onSend }) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const load = () => listStickers(me).then(setItems).catch(() => setError('Não foi possível abrir seus stickers'));
  useEffect(() => { load(); }, [me]);

  const add = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    setError('');
    for (const f of files) {
      try { await addSticker(me, f); } catch (err) { setError(`${f.name}: ${err.message}`); }
    }
    load();
  };
  const del = async (s) => {
    if (!window.confirm('Apagar este sticker?')) return;
    await removeSticker(s.id);
    load();
  };

  return (
    <div className="sticker-picker">
      <div className="sticker-grid">
        {items.map((s) => (
          <div key={s.id} className="sticker-item">
            <button type="button" className="sticker-pick" title="Enviar sticker" onClick={() => onSend(s)}>
              <img src={s.src} alt="sticker" />
            </button>
            <button type="button" className="link danger sticker-del" title="Apagar" aria-label="Apagar sticker" onClick={() => del(s)}>✕</button>
          </div>
        ))}
        {!items.length && <p className="gif-note">Nenhum sticker ainda. Crie o seu com um PNG ou GIF.</p>}
      </div>
      {error && <p className="gif-note error">{error}</p>}
      <label className="chip sound-add">＋ Criar sticker (PNG ou GIF)<input type="file" accept="image/png,image/gif,image/webp" multiple hidden onChange={add} /></label>
    </div>
  );
}
