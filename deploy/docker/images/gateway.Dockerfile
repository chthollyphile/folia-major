FROM node:24-alpine AS builder

WORKDIR /app

ARG VCS_REF=local
ARG STACK_VERSION=local
ARG REQUIRE_COMMIT_NAME=false
# 构建来源仓库（dev/build/buildIdentity.mjs）：本仓库的 docker-stack-publish workflow 会传入，写进诊断报告的 build 行；
# 镜像本身按 APP_RELEASE_CHANNEL=docker 一律算自部署。
ARG GITHUB_REPOSITORY=
COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY . .
ENV VITE_KUGOU_API_BASE=/kugou
ENV VITE_QQ_API_BASE=/qq
ENV VITE_AI_PROVIDER=google
ENV VERCEL_GIT_COMMIT_SHA=${VCS_REF}
ENV VERCEL_GIT_COMMIT_REF=docker
ENV APP_VERSION_LABEL=Docker
ENV APP_RELEASE_CHANNEL=docker
ENV DOCKER_STACK_VERSION=${STACK_VERSION}
ENV REQUIRE_COMMIT_NAME=${REQUIRE_COMMIT_NAME}
ENV GITHUB_REPOSITORY=${GITHUB_REPOSITORY}
RUN npm exec vite build

FROM nginx:1.29-alpine AS runner

RUN apk add --no-cache gettext

COPY --from=builder /app/dist /usr/share/nginx/html
# 构建时一次压缩，保留原文件供不接受 gzip 的客户端使用。
RUN find /usr/share/nginx/html/assets -type f \( -name '*.js' -o -name '*.css' \) -size +1024c -exec gzip -6 -k {} +
COPY deploy/docker/gateway/nginx.conf.template /etc/nginx/nginx.conf.template
COPY deploy/docker/gateway/entrypoint.sh /usr/local/bin/folia-gateway
RUN chmod 0555 /usr/local/bin/folia-gateway

USER nginx
EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/folia-gateway"]
