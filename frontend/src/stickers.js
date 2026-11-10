// Stickers de cada usuário (PNG ou GIF), guardados neste navegador (IndexedDB).
// Enviar um sticker manda uma mensagem de imagem comum (data URL), cifrada como as outras; PNG mantém a transparência.
const MAX_SRC_BYTES = 8 * 1024 * 1024; // arquivo original
const MAX_DATA_CHARS = 400 * 1024; // abaixo do limite de imagem da mensagem (512 K caracteres)
const MAX_SIDE = 320;

const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open('am-stickers', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('stickers', { keyPath: 'id' }).createIndex('me', 'me');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const run = async (mode, fn) => {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('stickers', mode);
      const out = fn(tx.objectStore('stickers'));
      tx.oncomplete = () => resolve(out?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
};

export const listStickers = (me) => run('readonly', (s) => s.index('me').getAll(me)).then((l) => (l || []).sort((a, b) => b.ts - a.ts));
export const removeSticker = (id) => run('readwrite', (s) => s.delete(id));

const readUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Não foi possível ler o arquivo'));
  r.readAsDataURL(file);
});

// PNG/WebP: reduz para caber (mantém o fundo transparente). GIF: vai como está (não dá para reduzir sem perder a animação).
async function toStickerUrl(file) {
  if (file.type === 'image/gif') {
    const url = await readUrl(file);
    if (!url.startsWith('data:image/gif;base64,')) throw new Error('GIF inválido');
    if (url.length > MAX_DATA_CHARS) throw new Error('GIF grande demais para sticker (máximo ~300 KB)');
    return url;
  }
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  for (;;) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/png');
    if (url.length <= MAX_DATA_CHARS) return url;
    if (canvas.width < 48 && canvas.height < 48) throw new Error('Imagem grande demais');
    scale *= 0.8;
  }
}

export async function addSticker(me, file) {
  if (!/^image\/(png|gif|webp)$/.test(file.type)) throw new Error('Use PNG ou GIF');
  if (file.size > MAX_SRC_BYTES) throw new Error('Arquivo grande demais (máximo 8 MB)');
  const src = await toStickerUrl(file);
  const sticker = { id: crypto.randomUUID(), me, src, gif: src.startsWith('data:image/gif'), ts: Date.now() };
  await run('readwrite', (s) => s.put(sticker));
  return sticker;
}
