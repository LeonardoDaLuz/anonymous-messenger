FROM node:24-alpine
# yt-dlp + ffmpeg: "baixar do YouTube" pelo link, como fazem os sites desse tipo (o servidor extrai o arquivo e entrega ao navegador).
# O próprio node serve de interpretador JavaScript que o yt-dlp precisa para decifrar os links do YouTube.
RUN apk add --no-cache python3 py3-pip ffmpeg && pip install --no-cache-dir --break-system-packages yt-dlp
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "--no-warnings", "src/index.js"]
