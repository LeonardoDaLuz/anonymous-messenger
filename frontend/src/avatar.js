const SIZE = 128;

// Recorta o centro da imagem em quadrado e reduz para um JPEG pequeno (também remove metadados).
// GIF cabe como está (para manter a animação) se tiver até 1 MB e 512×512; senão vira o JPEG do primeiro quadro.
export const GIF_MAX_BYTES = 1024 * 1024, GIF_MAX_SIDE = 512;
export async function gifAvatarOk(file) {
  if (file.type !== 'image/gif' || file.size > GIF_MAX_BYTES) return false;
  const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  const tag = String.fromCharCode(...h.slice(0, 6));
  const w = h[6] | (h[7] << 8), ht = h[8] | (h[9] << 8);
  const tail = new Uint8Array(await file.slice(file.size - 1).arrayBuffer());
  return (tag === 'GIF87a' || tag === 'GIF89a') && w > 0 && w <= GIF_MAX_SIDE && ht > 0 && ht <= GIF_MAX_SIDE && tail[0] === 0x3b;
}

export async function avatarBlob(file) {
  if (!file.type.startsWith('image/')) throw new Error('Escolha uma imagem');
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // PNG transparente vira fundo branco no JPEG
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('Não foi possível processar a imagem');
  return blob;
}
