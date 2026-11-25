FROM node:24-alpine
# yt-dlp + ffmpeg: "baixar do YouTube" pelo link, como fazem os sites desse tipo (o servidor extrai o arquivo e entrega ao navegador).
# O próprio node serve de interpretador JavaScript que o yt-dlp precisa para decifrar os links do YouTube.
# yt-dlp-ejs: script que resolve os desafios de JavaScript do YouTube (sem ele quase nenhum formato de vídeo aparece)
RUN apk add --no-cache python3 py3-pip ffmpeg ripgrep && pip install --no-cache-dir --break-system-packages yt-dlp yt-dlp-ejs
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "--no-warnings", "src/index.js"]
