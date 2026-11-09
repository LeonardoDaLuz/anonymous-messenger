// Texto "digitado" como num balão de fala de anime: de 6 em 6 letras, rápido (~150 letras/s).
// Mexe só no texto do balão (nós de texto), sem recriar o DOM do React; o tamanho final é reservado antes,
// então o balão não cresce nem empurra a rolagem enquanto digita.
const SKIP = '.ticks, .edited, .embed, .voice, button, .reply-ref';
const PER_TICK = 6, TICK_MS = 40, MAX_TYPED = 1000; // acima de MAX_TYPED letras a mensagem aparece direto

export function typeIn(el) {
  const nodes = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeValue && !n.parentElement.closest(SKIP)) nodes.push(n);
  }
  const full = nodes.map((n) => [...n.nodeValue]); // por caractere (emoji não é cortado ao meio)
  const total = full.reduce((a, l) => a + l.length, 0);
  if (total < 2 || total > MAX_TYPED) return; // mensagem longa: sem animação
  const box = el.getBoundingClientRect();
  el.style.minWidth = `${box.width}px`;
  el.style.minHeight = `${box.height}px`;
  nodes.forEach((n) => { n.nodeValue = ''; });
  let shown = 0;
  const iv = setInterval(() => {
    if (!el.isConnected) return clearInterval(iv);
    shown = Math.min(total, shown + PER_TICK);
    let left = shown;
    nodes.forEach((n, i) => {
      const k = Math.min(left, full[i].length);
      n.nodeValue = full[i].slice(0, k).join('');
      left -= k;
    });
    if (shown >= total) { clearInterval(iv); el.style.minWidth = ''; el.style.minHeight = ''; }
  }, TICK_MS);
}
