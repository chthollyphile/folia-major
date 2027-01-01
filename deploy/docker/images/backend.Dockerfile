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
# 自部署：歌词中转按 shared/lyricFallbackHosts.mjs 的 defaults.docker 替匿名保底转发（shared/lyricRelay.mjs 的
# lyricFallbackRelayPlatforms）。部署者要改，在 compose 的 environment 里设 FOLIA_LYRIC_FALLBACK_PLATFORMS（逗号隔开的短 id）。
ENV APP_RELEASE_CHANNEL=docker

COPY deploy/docker/backend/package.json deploy/docker/backend/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=api-builder /app/api ./api
COPY shared ./shared
COPY deploy/docker/backend/server.mjs ./server.mjs

USER node
EXPOSE 3000

CMD ["node", "server.mjs"]
