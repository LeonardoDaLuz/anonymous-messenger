#!/usr/bin/env bash
# Instala o agente de deploy como serviço do seu usuário (sem root): sobe sozinho com o servidor e reinicia se cair.
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
mkdir -p "$HOME/.config/systemd/user"
sed "s#@ROOT@#$ROOT#g" "$ROOT/deploy/agent/anonymous-messenger-deploy.service.in" > "$HOME/.config/systemd/user/anonymous-messenger-deploy.service"
systemctl --user daemon-reload
systemctl --user enable anonymous-messenger-deploy.service
systemctl --user restart anonymous-messenger-deploy.service # restart: vale também se já estava instalado
# sem "linger", o serviço de usuário para quando a última sessão do usuário termina
loginctl enable-linger "$USER" 2>/dev/null || echo "aviso: rode 'sudo loginctl enable-linger $USER' para o agente continuar depois do logout"
systemctl --user --no-pager status anonymous-messenger-deploy.service | head -5
