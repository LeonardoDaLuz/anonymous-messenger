// Moldura do leitor de EPUB. Isolamento igual ao da sandbox.js: o app a carrega em <iframe sandbox="allow-scripts"> (origem
// opaca, sem acesso ao app), e o CSP desta página (nginx.conf) bloqueia rede e scripts do livro; imagens/fontes só em data:.
// O app manda mensagens: { k:'doc', html, frag } troca o capítulo; { k:'theme', night, size } muda tema e tamanho da letra.
// Daqui voltam: { k:'go', href } (link entre capítulos), { k:'key', key } (setas/Esc) e { k:'tap', x } (toque nas laterais).
let theme = { night: false, size: 100 };
const style = document.createElement('style');
style.id = 'am-theme';
const css = () => {
  const base = `html{font-size:${theme.size}%!important;-webkit-text-size-adjust:none}body{max-width:44em!important;margin:0 auto!important;padding:1.2em 1.1em 4em!important;line-height:1.6!important;box-sizing:border-box!important;overflow-wrap:anywhere}img,svg,video{max-width:100%!important;height:auto!important}a[data-epub]{cursor:pointer;text-decoration:underline}`;
  const night = `html{background:#101114!important;color-scheme:dark}body,body *{background-color:transparent!important;color:#d6d6d6!important;border-color:#444!important;text-shadow:none!important}a[data-epub],a[data-epub] *{color:#8ab4ff!important}img,svg{filter:brightness(.85) contrast(1.05)}`;
  const day = `html{background:#fbf7ee!important}body{background:#fbf7ee!important;color:#222!important}`;
  style.textContent = base + (theme.night ? night : day);
};
const send = (m) => parent.postMessage(m, '*');

addEventListener('message', (e) => {
  if (e.source !== parent || !e.data) return;
  const d = e.data;
  if (d.k === 'theme') { theme = { night: !!d.night, size: Math.max(60, Math.min(240, Number(d.size) || 100)) }; css(); return; }
  if (d.k !== 'doc' || typeof d.html !== 'string') return;
  const parsed = new DOMParser().parseFromString(d.html, 'text/html');
  document.head.replaceChildren(...[...parsed.head.childNodes].map((n) => document.importNode(n, true)));
  document.body.replaceWith(document.importNode(parsed.body, true));
  css();
  document.head.appendChild(style);
  scrollTo(0, 0);
  if (d.frag) { try { document.getElementById(d.frag)?.scrollIntoView(); } catch {} }
});
addEventListener('click', (e) => {
  const a = e.target.closest?.('a');
  if (a) { e.preventDefault(); if (a.dataset.epub) send({ k: 'go', href: a.dataset.epub }); return; }
});
addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) { e.preventDefault(); send({ k: 'key', key: e.key }); }
});
send({ k: 'ready' });
