// Moldura do leitor de EPUB. Isolamento igual ao da sandbox.js: o app a carrega em <iframe sandbox="allow-scripts"> (origem
// opaca, sem acesso ao app), e o CSP desta página (nginx.conf) bloqueia rede e scripts do livro; imagens/fontes só em data:.
// O texto é paginado em colunas CSS (uma coluna = uma página, sem rolagem): virar a página é deslocar a janela para a coluna seguinte.
// O app manda: { k:'doc', html, frag, at, frac } troca o capítulo (at:'last' abre na última página); { k:'theme', night, size };
// { k:'page', dir:'next'|'prev' } vira a página. Daqui voltam: 'ready', 'pages' {page,total}, 'edge' {dir} (acabou o capítulo),
// 'go' {href} (link entre capítulos), 'open' {url} (link externo) e 'key' {key}.
let theme = { night: false, size: 100 };
let page = 0, total = 1, pitch = 0, col0 = 0; // pitch: distância REAL entre o início de duas colunas (medida, não presumida)
const style = document.createElement('style');
style.id = 'am-theme';
const send = (m) => parent.postMessage(m, '*');
// Tudo em pixels inteiros: com larguras fracionárias (100vw em telas de alta densidade) o passo entre colunas e a página
// deixavam de coincidir e as páginas iam ficando deslocadas.
const dims = () => ({ W: Math.floor(document.documentElement.clientWidth || innerWidth), H: Math.floor(innerHeight) });
const vw = () => dims().W;

const css = () => {
  const { W, H } = dims();
  const px = Math.max(24, Math.floor((W - 46 * 16 * (theme.size / 100)) / 2)); // margem lateral: limita a coluna a ~46 letras "m"
  const base = `html{font-size:${theme.size}%!important;overflow:hidden!important;height:${H}px!important;width:${W}px!important;-webkit-text-size-adjust:none}`
    + `body{box-sizing:border-box!important;width:${W}px!important;height:${H}px!important;max-width:none!important;min-width:0!important;margin:0!important;padding:28px ${px}px!important;position:static!important;`
    + `column-width:${W - 2 * px}px!important;column-gap:${2 * px}px!important;column-fill:auto!important;column-count:auto!important;line-height:1.6!important;overflow-wrap:anywhere}`
    + `body *{max-width:${W - 2 * px}px}img,svg,video{max-width:100%!important;max-height:${H - 70}px!important;height:auto;object-fit:contain;break-inside:avoid}`
    + 'h1,h2,h3,h4,h5,h6{break-after:avoid}p,li,blockquote{orphans:2;widows:2}pre{white-space:pre-wrap!important}table{max-width:100%}'
    + 'html,body{touch-action:none!important;overscroll-behavior:none!important}a[data-epub],a[data-ext]{cursor:pointer;text-decoration:underline}';
  const night = 'html{background:#101114!important;color-scheme:dark}body,body *{background-color:transparent!important;color:#d6d6d6!important;border-color:#444!important;text-shadow:none!important}a[data-epub],a[data-epub] *,a[data-ext],a[data-ext] *{color:#8ab4ff!important}img,svg{filter:brightness(.85) contrast(1.05)}';
  const day = 'html{background:#fbf7ee!important}body{background:#fbf7ee!important;color:#222!important}';
  style.textContent = base + (theme.night ? night : day);
};

// A página é mostrada deslocando o corpo (transform), não por rolagem: a rolagem trava no fim do conteúdo e deixaria a última página fora do lugar.
// A janela nunca deve rolar sozinha (arrastar o dedo/selecionar texto/foco empurram o conteúdo de lado e a página sai do lugar):
// quem muda de página é só o transform abaixo.
const pin = () => { const e = document.scrollingElement; if (e && (e.scrollLeft || e.scrollTop)) e.scrollTo(0, 0); };
addEventListener('scroll', pin, true);
const apply = (user = false) => { pin(); document.body.style.transform = `translateX(${-page * (pitch || vw())}px)`; send({ k: 'pages', page, total, user }); };
// Mede o layout de verdade: dois marcadores forçados para colunas seguintes revelam o passo real entre colunas (que pode diferir
// de W por arredondamentos do navegador e, somado página a página, empurrava o texto para a esquerda) e quantas colunas o capítulo tem.
const measure = () => {
  const b = document.body;
  b.style.transform = 'none';
  const W = vw();
  col0 = b.getBoundingClientRect().left + parseFloat(getComputedStyle(b).paddingLeft || '0');
  const mk = () => { const d = document.createElement('div'); d.style.cssText = 'display:block;width:1px;height:1px;margin:0;padding:0;border:0;break-before:column;column-span:none'; b.appendChild(d); return d; };
  const p1 = mk(), p2 = mk();
  const l1 = p1.getBoundingClientRect().left, l2 = p2.getBoundingClientRect().left;
  p1.remove(); p2.remove();
  let P = l2 - l1;
  if (!(P > W * 0.5 && P < W * 1.5)) P = W;
  pitch = P;
  return Math.max(1, Math.round((l1 - col0) / P));
};
// recalcula o número de páginas (a letra, o tema ou o tamanho da janela mudaram, ou uma imagem terminou de carregar), mantendo o ponto de leitura
let want = null; // { frag } ou { at:'last' } pendente até o layout assentar
const layout = (keepFraction = true) => {
  const oldFrac = total > 1 ? page / total : 0;
  total = measure();
  if (want?.at === 'last') page = total - 1;
  else if (typeof want?.frac === 'number') page = Math.max(0, Math.min(total - 1, Math.floor(want.frac * total + 1e-6)));
  else if (want?.frag) {
    const el = document.getElementById(want.frag);
    page = el ? Math.max(0, Math.min(total - 1, Math.floor((el.getBoundingClientRect().left - col0 + 1) / pitch))) : 0;
  } else if (keepFraction) page = Math.max(0, Math.min(total - 1, Math.round(oldFrac * total)));
  apply();
};
const flip = (dir) => {
  if (dir === 'next') { if (page < total - 1) { page += 1; apply(true); } else send({ k: 'edge', dir: 'next' }); }
  else if (page > 0) { page -= 1; apply(true); } else send({ k: 'edge', dir: 'prev' });
};

let settle = 0;
const relayout = () => { clearTimeout(settle); settle = setTimeout(() => layout(true), 60); };
addEventListener('resize', () => { css(); relayout(); });
document.addEventListener('load', relayout, true); // imagens que terminam de carregar mudam o número de páginas
document.fonts?.ready.then(relayout);

addEventListener('message', (e) => {
  if (e.source !== parent || !e.data) return;
  const d = e.data;
  if (d.k === 'theme') { theme = { night: !!d.night, size: Math.max(60, Math.min(240, Number(d.size) || 100)) }; css(); relayout(); return; }
  if (d.k === 'page') { flip(d.dir); return; }
  if (d.k !== 'doc' || typeof d.html !== 'string') return;
  const parsed = new DOMParser().parseFromString(d.html, 'text/html');
  document.head.replaceChildren(...[...parsed.head.childNodes].map((n) => document.importNode(n, true)));
  document.body.replaceWith(document.importNode(parsed.body, true));
  css();
  document.head.appendChild(style);
  page = 0; total = 1;
  want = d.at === 'last' ? { at: 'last' } : typeof d.frac === 'number' ? { frac: d.frac } : d.frag ? { frag: d.frag } : null;
  layout(false);
  setTimeout(() => { layout(false); want = null; }, 400); // depois que imagens e fontes assentarem, o ponto de chegada continua o mesmo
});

addEventListener('click', (e) => {
  const a = e.target.closest?.('a');
  if (a) { e.preventDefault(); if (a.dataset.epub) send({ k: 'go', href: a.dataset.epub }); else if (a.dataset.ext) send({ k: 'open', url: a.dataset.ext }); return; }
  const x = e.clientX / vw(); // toque no terço esquerdo volta, no direito avança
  if (x < 0.3) flip('prev'); else if (x > 0.7) flip('next');
});
let touch = null;
addEventListener('touchstart', (e) => { touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { e.preventDefault(); flip(dx < 0 ? 'next' : 'prev'); }
}, { passive: false });
addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'Escape', 'PageDown', 'PageUp', ' '].includes(e.key)) { e.preventDefault(); send({ k: 'key', key: e.key }); }
});
send({ k: 'ready' });
