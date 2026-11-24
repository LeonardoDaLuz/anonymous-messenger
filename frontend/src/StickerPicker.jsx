import { useEffect, useState } from 'react';
import { addSticker, listStickers, removeSticker } from './stickers.js';

// Stickers: toque para enviar, segure/clique em ✕ para apagar. "＋ Create sticker" aceita PNG ou GIF.
export default function StickerPicker({ me, onSend }) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const load = () => listStickers(me).then(setItems).catch(() => setError('Could not open your stickers'));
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
    if (!window.confirm('Delete this sticker?')) return;
    await removeSticker(s.id);
    load();
  };

  return (
    <div className="sticker-picker">
      <div className="sticker-grid">
        {items.map((s) => (
          <div key={s.id} className="sticker-item">
            <button type="button" className="sticker-pick" title="Send sticker" onClick={() => onSend(s)}>
              <img src={s.src} alt="sticker" />
            </button>
            <button type="button" className="link danger sticker-del" title="Delete" aria-label="Delete sticker" onClick={() => del(s)}>✕</button>
          </div>
        ))}
        {!items.length && <p className="gif-note">No stickers yet. Create yours with a PNG or GIF.</p>}
      </div>
      {error && <p className="gif-note error">{error}</p>}
      <label className="chip sound-add">＋ Create sticker (PNG or GIF)<input type="file" accept="image/png,image/gif,image/webp" multiple hidden onChange={add} /></label>
    </div>
  );
}
