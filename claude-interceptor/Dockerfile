FROM node:24-slim

# git para o Claude commitar; python3/pip e ffmpeg para scripts e cortes de áudio; ripgrep e procps ajudam as ferramentas dele; o CLI do docker (e o compose) só funciona
# se o socket do docker for montado (veja o docker-compose.yml)
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates openssh-client curl ripgrep procps python3 python3-pip python3-venv ffmpeg \
 && rm -rf /var/lib/apt/lists/*
# yt-dlp para baixar áudio/vídeo; PIP_BREAK_SYSTEM_PACKAGES deixa o `pip install` funcionar direto (Debian bloqueia por padrão, PEP 668)
ENV PIP_BREAK_SYSTEM_PACKAGES=1
RUN pip install --no-cache-dir --pre yt-dlp yt-dlp-ejs
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:27-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose

RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force

# roda como não-root, com o mesmo uid/gid do dono do repositório (senão os arquivos e commits ficam com dono errado)
ARG UID=1000
ARG GID=1000
RUN (userdel -r node 2>/dev/null || true) && (groupdel node 2>/dev/null || true) \
 && groupadd -g ${GID} claude && useradd -m -u ${UID} -g ${GID} -s /bin/bash claude \
 && mkdir -p /data && chown ${UID}:${GID} /data \
 && git config --system --add safe.directory '*'

WORKDIR /app
COPY package.json server.js ./
USER claude
ENV HOME=/home/claude NODE_ENV=production DISABLE_AUTOUPDATER=1
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--no-warnings", "/app/server.js"]
