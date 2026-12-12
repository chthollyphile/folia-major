FROM node:24-alpine AS api-builder

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY api-ts ./api-ts
COPY shared ./shared
RUN npm run build:vercel-api

FROM node:24-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
# 歌词中转替哪几家匿名保底转发（shared/lyricRelay.mjs）：自托管的那几家，同 shared/lyricFallbackHosts.json 的 defaults.docker；
# 没设时 api/lyric-proxy.js 按公共网页站的那几家放行。部署者可以在 compose 的 environment 里改。
ENV FOLIA_LYRIC_FALLBACK_PLATFORMS=netease,qq,kugou

COPY deploy/docker/backend/package.json deploy/docker/backend/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=api-builder /app/api ./api
COPY shared ./shared
COPY deploy/docker/backend/server.mjs ./server.mjs

USER node
EXPOSE 3000

CMD ["node", "server.mjs"]
