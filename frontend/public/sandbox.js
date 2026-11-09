// Moldura que mostra o HTML de um arquivo recebido no chat. Isolamento em camadas:
//  1. o app a carrega num <iframe sandbox="allow-scripts"> SEM allow-same-origin: origem opaca, sem acesso ao app,
//     aos cookies, ao localStorage nem à chave da conversa;
//  2. esta página tem o próprio CSP (nginx.conf): só o sandbox.js roda (scripts e onclick="" do HTML recebido ficam
//     bloqueados), nada de rede (imagens/fontes só embutidas em data:), sem formulários nem <base>;
//  3. o CSS do arquivo fica preso aqui dentro: não afeta o app, e o CSS do app não chega aqui.
// O app manda o HTML por postMessage; aqui ele é escrito no documento e a altura volta para o balão se ajustar.
let started = false;
addEventListener('message', (e) => {
  if (started || e.source !== parent || typeof e.data?.html !== 'string') return;
  started = true;
  document.open();
  document.write(e.data.html);
  document.close();
  const send = () => parent.postMessage({ k: 'h', h: Math.ceil(document.documentElement.scrollHeight) }, '*');
  send();
  addEventListener('load', send);
  if (window.ResizeObserver) new ResizeObserver(send).observe(document.documentElement);
});
