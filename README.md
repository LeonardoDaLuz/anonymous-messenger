# Anonymous Messenger

Messenger anônimo com mensagens criptografadas ponta a ponta (AES-256-GCM no navegador).

## Rodar

```
docker compose up --build
```

Acesse https://sysware.com.br/anonymous-messenger/. O Nginx do host termina o TLS e encaminha esse caminho para o frontend em `http://127.0.0.1:3045` (API direta em http://localhost:3046, só na máquina local).

Para desenvolvimento sem o Nginx do host, o frontend fica disponível em http://localhost:3045/anonymous-messenger/; WebCrypto funciona em `localhost` ou via HTTPS.

As `location`s usadas em produção estão em `deploy/nginx/anonymous-messenger.location.conf`. Esse arquivo deve ser incluído no bloco HTTPS de `sysware.com.br`.

## Como funciona

- Conta = login + senha (mínimo 6 caracteres, sem e-mail). Usuários e amizades ficam no SQLite (volume `db-data`).
- Adicionar amigo pelo login envia um pedido; a amizade só existe depois que a outra pessoa aceita (ou se os dois se adicionarem). Dá para remover amigos e bloquear (quem foi bloqueado não é avisado).
- Mensagens ficam no SQLite do backend, apenas cifradas, sem limite de quantidade. Qualquer um dos dois lados pode apagar a conversa permanentemente pelo botão "Limpar chat".
- A **chave da conversa** é digitada por cada um dos dois lados e é lembrada no `localStorage` do navegador, uma por amigo (por conta), e apagada ao clicar em Sair. Ela deriva (PBKDF2) uma chave AES-GCM; o servidor só vê texto cifrado.
- Sem chave, ou com chave errada, a mensagem aparece como 🔒.

## Estilo visual

**Siga o estilo visual do Discord** em tudo que for interface: tema escuro, barra de servidores à esquerda com quadrados arredondados, lista de canais e membros na lateral, mensagens em linhas (sem balões) com avatar redondo à esquerda e, em cima, o nome de quem enviou e a hora, barra de ações ao passar o mouse sobre a mensagem, respostas com citação acima da mensagem. Ícones são sempre SVG (nunca caracteres Unicode, que quebram em algumas fontes).

## Mensagens

- **Cabeçalho:** cada mensagem mostra o avatar e o nome de quem enviou; mensagens seguidas do mesmo autor (até 5 min) ficam agrupadas.
- **Avatar:** clique no seu avatar no topo da lateral para trocar (a imagem é recortada em quadrado e reduzida a 128×128 JPEG no navegador) ou no ✕ ao lado para remover. Quem não tem foto aparece com a inicial. Avatares ficam no banco **sem criptografia** (são a foto de perfil) e só são visíveis para você, seus amigos e quem divide um servidor com você.
- **Responder:** clique numa mensagem para selecioná-la e use o botão de responder. A citação (autor e trecho) vai dentro da mensagem cifrada; clicar nela rola até a mensagem original.
- **Editar:** só o autor e só mensagens de texto; aparece "(editado)". **Apagar:** o autor apaga a própria mensagem (para todos, sem volta); o dono do servidor apaga qualquer mensagem do servidor.

## Servidores

- A barra à esquerda lista os servidores (quadrado arredondado com ícone e cor, escolhidos na criação); o botão 💬 volta às mensagens diretas e o ＋ cria um servidor.
- Quem cria é o dono: adiciona **amigos** como membros, remove membros, cria/apaga canais, limpa canais e apaga o servidor. Os outros membros podem sair.
- Cada servidor tem canais (`#geral` por padrão) e usa a mesma criptografia das conversas diretas, com uma **chave por servidor** digitada por cada membro e lembrada só no navegador. O servidor guarda apenas texto cifrado.
- Reações, GIFs, imagens, áudio com transcrição, notificações e presença online funcionam como nas conversas diretas (a presença vale também para quem divide um servidor com você). Não há "visto" em servidores.
- Limites: 10 servidores criados e 50 participações por pessoa, 100 membros e 20 canais por servidor.

## Mensagens de áudio e transcrição

- O botão 🎤 grava até 60 s. O áudio vai dentro da mensagem cifrada, junto com a transcrição.
- A transcrição usa o **faster-whisper** (Whisper em CPU, int8) no container `transcriber`, acessível só pelo backend. O áudio chega ao servidor **em claro**, apenas durante a transcrição; é processado em memória e descartado (nada é gravado em disco nem em log). Depois disso, áudio e texto existem só cifrados.
- Se a transcrição falhar ou demorar, o áudio é enviado sem texto.
- Modelo e idioma: `WHISPER_MODEL` (build arg: tiny, base, small, medium) e `WHISPER_LANGUAGE` (`pt` por padrão; vazio detecta sozinho) em `docker-compose.yml`. O modelo é baixado no build (~500 MB). Em CPU o `small` leva cerca de 1x a duração do áudio.

## Dev local

```
cd backend && npm install && npm start
cd frontend && npm install && npm run dev
```

## Claude no chat

O Claude (Claude Code) aparece como um "amigo" na lista, só para as contas liberadas. O navegador fala direto com o container
`claude-interceptor` (pelo nginx do frontend, em `/claude/`): o backend emite um **JWT** de 10 minutos com o e-mail já
confirmado da conta (`POST /api/claude/token`) e o interceptor só aceita se o e-mail do JWT estiver em `CLAUDE_ALLOWED_EMAILS`
(padrão: as duas contas definidas no `docker-compose.yml`). Cada pedido roda `claude -p` na pasta do projeto e a resposta
volta em eventos (texto chegando, arquivos editados, comandos).

- `.env`: `CLAUDE_JWT_SECRET` (mín. 32 caracteres, igual para backend e interceptor), `CLAUDE_UID`/`CLAUDE_GID` (dono da pasta do projeto).
- Login do Claude, uma vez: `docker compose exec -it claude-interceptor claude` (ou `ANTHROPIC_API_KEY` no `.env`).
- O Claude só trabalha em `/home/anonymous-messenger` (o projeto, montado no mesmo caminho): o container tem o sistema de arquivos
  só de leitura, as ferramentas de arquivo ficam limitadas à pasta, e `.env` e o login dele são bloqueados.
- Modelo: Sonnet por padrão (`CLAUDE_MODEL` no `.env` troca por `opus`, `haiku` ou um id completo).
- O que ele pode executar sem perguntar: `CLAUDE_ALLOWED_TOOLS` (padrão: editar arquivos, `git`, `npm`, `npx`, `node` e `./deploy/request`).
- Deploy pelo chat: o container não tem acesso ao docker. `./deploy/request deploy|restart|logs <serviço>` e `./deploy/request status` gravam um
  pedido em `deploy/requests/`, e o **agente de deploy** (`deploy/agent`, roda no servidor como o seu usuário) executa só essas ações para
  `backend`, `frontend` e `transcriber` (o `claude-interceptor` fica de fora de propósito). Instalar (uma vez, sem root):
  `deploy/agent/install.sh`. Estado: `systemctl --user status anonymous-messenger-deploy`; log: `journalctl --user -u anonymous-messenger-deploy`.

## Segurança

- SQL sempre parametrizado; senhas com scrypt (assíncrono); verificação de senha em tempo constante também para logins inexistentes.
- Sessão = token aleatório em cookie `HttpOnly` + `SameSite=Strict`; só o hash fica no banco, então o logout revoga de verdade (7 dias de validade). O WebSocket usa o mesmo cookie, sem token na URL.
- Checagem de `Origin` nas requisições de escrita e no WebSocket; CSP restritiva no nginx; `helmet` no backend.
- Limites: tentativas de login/cadastro por IP, pedidos de amizade, envio de mensagens, usuários (`MAX_USERS`), amigos, sockets por usuário e tamanho de cada mensagem (1 MB).
