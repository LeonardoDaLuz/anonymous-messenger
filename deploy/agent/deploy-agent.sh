#!/usr/bin/env bash
# Agente de deploy: roda NO SERVIDOR (fora dos containers) e executa, a pedido do Claude, um conjunto fixo de ações do
# docker compose. O container do Claude não tem acesso ao docker: ele só consegue gravar um arquivo de pedido em
# deploy/requests/ (a pasta do projeto, que ele já enxerga), e este agente decide se executa.
#
# O que um pedido pode ser (uma linha, nada mais; o conteúdo do arquivo nunca vai para um shell):
#   deploy <serviço>    reconstrói a imagem e recria o container (aplica mudanças de código)
#   restart <serviço>   só reinicia o container
#   logs <serviço>      últimas 100 linhas do log
#   status              docker compose ps
# <serviço> precisa estar em DEPLOY_ALLOWED (padrão: backend frontend transcriber). O claude-interceptor fica de fora de
# propósito: reconstruí-lo no meio de um pedido mataria a própria conversa.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REQ="$ROOT/deploy/requests"
RES="$ROOT/deploy/results"
ALLOWED="${DEPLOY_ALLOWED:-backend frontend transcriber}"
DEPLOY_TIMEOUT="${DEPLOY_TIMEOUT:-900}" # segundos para reconstruir (build); as demais ações são rápidas e têm limite curto, para um comando travado não segurar a fila
export BUILDKIT_PROGRESS=plain

mkdir -p "$REQ" "$RES"
cd "$ROOT" || exit 1
exec 9>"$ROOT/deploy/.agent.lock"
flock -n 9 || { echo "já existe um agente de deploy rodando" >&2; exit 1; }

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
allowed() { local s; for s in $ALLOWED; do [ "$s" = "$1" ] && return 0; done; return 1; }

# executa um comando (1º argumento: limite de tempo em segundos), guarda as últimas linhas da saída e deixa o código de saída em $rc
run() { local t="$1"; shift; { timeout -k 5 "$t" "$@" < /dev/null 9>&-; } 2>&1 | tail -n 400 > "$RES/$id.log"; rc="${PIPESTATUS[0]}"; }

handle() {
  local f="$1" base id cmd action svc rc
  base="$(basename -- "$f")"; id="${base%.req}"
  # só os nomes que o deploy/request gera, e só arquivos comuns (nada de link simbólico, pasta ou fifo)
  if ! [[ "$base" =~ ^[0-9]{10,}-[a-z0-9]{6}\.req$ ]] || [ -L "$f" ] || ! [ -f "$f" ]; then rm -rf -- "$f"; return; fi
  cmd="$(head -c 100 -- "$f" | head -n 1 | tr -d '\r')"
  rm -f -- "$f"
  if [[ "$cmd" =~ ^(deploy|restart|logs)\ ([a-z][a-z0-9_-]{0,30})$ ]]; then
    action="${BASH_REMATCH[1]}"; svc="${BASH_REMATCH[2]}"
    if ! allowed "$svc"; then
      printf 'serviço fora da lista permitida (%s)\n' "$ALLOWED" > "$RES/$id.log"; echo rejeitado > "$RES/$id.status"
      log "recusado: $action $svc"; return
    fi
  elif [ "$cmd" = "status" ]; then action=status; svc=
  else
    echo "pedido inválido" > "$RES/$id.log"; echo rejeitado > "$RES/$id.status"; log "recusado: pedido inválido"; return
  fi

  log "executando: $action $svc"
  echo running > "$RES/$id.status"
  case "$action" in
    deploy)  run "$DEPLOY_TIMEOUT" docker compose up -d --build --no-deps "$svc" ;;
    restart) run 120 docker compose restart "$svc" ;;
    logs)    run 30 docker compose logs --no-color --tail 100 "$svc" ;;
    status)  run 30 docker compose ps ;;
  esac
  if [ "$rc" -eq 0 ]; then echo ok > "$RES/$id.status"; else echo erro > "$RES/$id.status"; fi
  log "terminou: $action $svc (código $rc)"
}

docker info >/dev/null 2>&1 < /dev/null || log "AVISO: sem acesso ao docker (o usuário precisa estar no grupo docker); os pedidos vão falhar"
log "agente de deploy ativo em $ROOT (serviços permitidos: $ALLOWED)"
while true; do
  touch "$RES/.alive"
  for f in "$REQ"/*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    case "$f" in *.tmp) continue ;; esac # pedido ainda sendo gravado
    handle "$f"
  done
  find "$RES" -maxdepth 1 -type f ! -name '.alive' -mmin +1440 -delete 2>/dev/null # resultados de mais de 1 dia
  sleep 1
done
