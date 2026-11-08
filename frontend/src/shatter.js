// Quebra a div de uma mensagem em cacos (triângulos com recorte irregular) que voam e somem.
// Os cacos são clones visuais colocados no palco; a mensagem de verdade é apagada pelo app.
// `hitX` (opcional) é o ponto do impacto em px nas coordenadas do palco e `dir` (±1) o lado para onde os cacos voam.
// Retorna false se não deu para animar (sumiu, já está quebrando ou não está no palco).
export function shatter(msgEl, hitX, dir) {
  if (!msgEl?.isConnected || msgEl.dataset.shattered) return false;
  const stage = msgEl.closest('.stage');
  if (!stage) return false;
  const sr = stage.getBoundingClientRect(), b = msgEl.getBoundingClientRect();
  if (!b.width || !b.height) return false;
  msgEl.dataset.shattered = '1'; // evita quebrar duas vezes (botão apagar + aviso de apagada que volta do servidor)
  const side = dir || (Math.random() < 0.5 ? -1 : 1);
  const hit = (hitX ?? b.left - sr.left + b.width / 2) - (b.left - sr.left);
  const box = document.createElement('div');
  box.style.cssText = `position:absolute;left:${b.left - sr.left}px;top:${b.top - sr.top}px;width:${b.width}px;height:${b.height}px;pointer-events:none;z-index:3;`;
  const COLS = 7, ROWS = 2, rnd = (a, z) => a + Math.random() * (z - a);
  const pt = [];
  for (let j = 0; j <= ROWS; j++) {
    pt.push([]);
    for (let i = 0; i <= COLS; i++) pt[j].push({ x: (i / COLS) * 100 + (i && i < COLS ? rnd(-5, 5) : 0), y: (j / ROWS) * 100 + (j && j < ROWS ? rnd(-18, 18) : 0) });
  }
  const shard = (tri) => {
    const el = msgEl.cloneNode(true);
    el.removeAttribute('id'); el.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    el.classList.remove('selected', 'flash', 'head');
    el.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;margin:0;box-sizing:border-box;visibility:visible;clip-path:polygon(${tri.map((q) => `${q.x}% ${q.y}%`).join(',')});`;
    const cx = tri.reduce((a, q) => a + q.x, 0) / 3, cy = tri.reduce((a, q) => a + q.y, 0) / 3;
    el.style.transformOrigin = `${cx}% ${cy}%`;
    const px = (cx / 100) * b.width, dx = side * rnd(120, 360) + (px - hit) * 0.7, up = -rnd(60, 190), down = rnd(120, 260), rot = rnd(-200, 200);
    el.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${dx * 0.5}px, ${up}px) rotate(${rot * 0.5}deg)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${dx}px, ${up + down}px) rotate(${rot}deg)`, opacity: 0 },
    ], { duration: rnd(650, 950), easing: 'ease-in', fill: 'forwards' });
    box.appendChild(el);
  };
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    const a = pt[j][i], c = pt[j][i + 1], d = pt[j + 1][i + 1], e = pt[j + 1][i];
    shard([a, c, d]); shard([a, d, e]);
  }
  stage.appendChild(box);
  msgEl.style.visibility = 'hidden';
  setTimeout(() => box.remove(), 1100);
  return true;
}

// Desfaz o "quebrado" se o servidor recusou apagar (a mensagem continua existindo).
export function unshatter(msgEl) {
  if (!msgEl) return;
  msgEl.style.visibility = '';
  delete msgEl.dataset.shattered;
}
