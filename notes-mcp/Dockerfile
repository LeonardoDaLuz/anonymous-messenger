FROM node:24-slim
# ripgrep faz a busca; nada mais é instalado
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json server.js ./
USER node
ENV NODE_ENV=production
EXPOSE 7000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD node -e "fetch('http://127.0.0.1:7000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--no-warnings", "/app/server.js"]
