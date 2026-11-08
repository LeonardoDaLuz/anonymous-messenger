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
