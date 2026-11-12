// Favoritos de emojis e GIFs, por usuário, guardados neste navegador: { emojis: [], gifs: [{ id, src, preview, w, h, title }] }.
const key = (me) => `am:favs:${me}`;
export function loadFavs(me) {
  try {
    const v = JSON.parse(localStorage.getItem(key(me)));
    return { emojis: Array.isArray(v?.emojis) ? v.emojis : [], gifs: Array.isArray(v?.gifs) ? v.gifs : [] };
  } catch {
    return { emojis: [], gifs: [] };
  }
}
export function saveFavs(me, favs) {
  try { localStorage.setItem(key(me), JSON.stringify(favs)); } catch {}
}

// Emojis usados recentemente, por usuário (mais recente primeiro).
const rkey = (me) => `am:recent-emojis:${me}`;
export function loadRecent(me) {
  try {
    const v = JSON.parse(localStorage.getItem(rkey(me)));
    return Array.isArray(v) ? v.filter((e) => typeof e === 'string').slice(0, 32) : [];
  } catch {
    return [];
  }
}
export function pushRecent(me, emoji) {
  const next = [emoji, ...loadRecent(me).filter((e) => e !== emoji)].slice(0, 32);
  try { localStorage.setItem(rkey(me), JSON.stringify(next)); } catch {}
  return next;
}
