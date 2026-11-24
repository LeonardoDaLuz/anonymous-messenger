import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

// Busca de GIFs (Klipy, via backend). Sem texto mostra os GIFs em alta.
export default function GifPicker({ onPick, favs, onToggleFav }) {
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);

  // nova busca (com atraso enquanto digita) ou próxima página
  useEffect(() => {
    const mine = ++seq.current;
    const t = setTimeout(() => {
      setLoading(true);
      api.gifs(query.trim(), page)
        .then((r) => {
          if (mine !== seq.current) return;
          setError('');
          setItems((prev) => (page === 1 ? r.items : [...prev, ...r.items.filter((i) => !prev.some((p) => p.id === i.id))]));
          setHasNext(r.hasNext);
        })
        .catch((e) => mine === seq.current && setError(e.message))
        .finally(() => mine === seq.current && setLoading(false));
    }, page === 1 && query ? 350 : 0);
    return () => clearTimeout(t);
  }, [query, page]);

  const onScroll = (e) => {
    const el = e.currentTarget;
    if (hasNext && !loading && el.scrollTop + el.clientHeight >= el.scrollHeight - 120) setPage((p) => p + 1);
  };

  return (
    <div className="gif-picker">
      <div className="gif-search">
        <input
          type="search"
          placeholder="Search GIFs"
          value={query}
          disabled={onlyFavs}
          onChange={(e) => { setQuery(e.target.value); setPage(1); }}
        />
        <button type="button" className={`chip${onlyFavs ? ' active' : ''}`} title="My favorite GIFs" onClick={() => setOnlyFavs((o) => !o)}>★ Favorites</button>
      </div>
      <div className="gif-grid" onScroll={onlyFavs ? undefined : onScroll}>
        {(onlyFavs ? favs.gifs : items).map((g) => {
          const fav = favs.gifs.some((f) => f.id === g.id);
          return (
            <div key={g.id} className="gif-item">
              <button type="button" className="gif-pick" title={g.title} onClick={() => onPick(g.src)}>
                <img src={api.gifMediaUrl(g.preview)} alt={g.title} loading="lazy" style={{ aspectRatio: `${g.w} / ${g.h}` }} />
              </button>
              <button type="button" className={`fav-star${fav ? ' on' : ''}`} title={fav ? 'Remove from favorites' : 'Favorite'} aria-label={fav ? 'Remove from favorites' : 'Favorite'} onClick={() => onToggleFav(g)}>{fav ? '★' : '☆'}</button>
            </div>
          );
        })}
        {onlyFavs && !favs.gifs.length && <p className="gif-note">No favorites yet. Tap the ☆ on a GIF to favorite it.</p>}
        {!onlyFavs && !items.length && !loading && !error && <p className="gif-note">No GIFs found</p>}
        {!onlyFavs && error && <p className="gif-note error">{error}</p>}
        {!onlyFavs && loading && <p className="gif-note">Loading…</p>}
      </div>
    </div>
  );
}
