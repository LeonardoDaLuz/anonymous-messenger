// Moldura que mostra o HTML de um arquivo recebido no chat. Isolamento em camadas:
//  1. o app a carrega num <iframe sandbox="allow-scripts"> SEM allow-same-origin: origem opaca, sem acesso ao app,
//     aos cookies, ao localStorage nem à chave da conversa;
//  2. esta página tem o próprio CSP (nginx.conf): só o sandbox.js roda (scripts e onclick="" do HTML recebido ficam
//     bloqueados), nada de rede (imagens/fontes só embutidas em data:), sem formulários nem <base>;
//  3. o CSS do arquivo fica preso aqui dentro: não afeta o app, e o CSS do app não chega aqui.
// O app manda o HTML por postMessage; aqui ele é escrito no documento e a altura volta para o balão crescer até
// mostrar tudo (sem rolagem vertical).
let started = false;
addEventListener('message', (e) => {
  if (started || e.source !== parent || typeof e.data?.html !== 'string') return;
  started = true;
  document.open();
  document.write(e.data.html);
  document.close();
  const hide = document.createElement('style'); // sem barra de rolagem vertical: o balão cresce em vez disso
  hide.textContent = 'html{overflow-y:hidden!important}';
  document.documentElement.appendChild(hide);

  // Páginas com altura = 100vh (ou min-height:100vh) cresceriam a cada medida, pois o quadro cresce junto. Três
  // aumentos seguidos e pequenos denunciam isso: congela na altura atual.
  let last = 0, grow = 0, frozen = false;
  const send = () => {
    if (frozen) return;
    const h = Math.ceil(document.documentElement.scrollHeight);
    if (h === last) return;
    grow = last && h > last && h - last <= 64 ? grow + 1 : 0;
    if (grow >= 3) { frozen = true; return; }
    last = h;
    parent.postMessage({ k: 'h', h }, '*');
  };
  send();
  addEventListener('load', send);
  if (window.ResizeObserver) new ResizeObserver(send).observe(document.documentElement);
});
