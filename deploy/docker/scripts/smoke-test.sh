#!/bin/sh
set -eu

# 当前文件：启动本地构建的完整 Compose 堆栈并验证公开入口和网络隔离。
compose_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
sync_data_dir="$(mktemp -d)"

export FOLIA_IMAGE_NAMESPACE=folia-local
export FOLIA_STACK_VERSION=check
export FOLIA_SYNC_VERSION=check
export FOLIA_HTTP_BIND=127.0.0.1
export FOLIA_HTTP_PORT="${FOLIA_HTTP_PORT:-18080}"
export FOLIA_SYNC_BIND=127.0.0.1
export FOLIA_SYNC_PORT="${FOLIA_SYNC_PORT:-13000}"
export FOLIA_SYNC_DATA_DIR="$sync_data_dir"
export SYNC_TOKEN="${SYNC_TOKEN:-docker-smoke-token}"
# provider 与 AI 密钥固定下来，否则宿主机上碰巧存在的值会改变下面两条断言的预期。
export FOLIA_AI_PROVIDER=gemini
export GEMINI_API_KEY=
export OPENAI_API_KEY=
# 额外音源后端的通用反代：借 backend 当上游，验证生成的 location 和 runtime-config 里的 webSources。
export FOLIA_EXTRA_SOURCES=smoke=http://backend:3000

# 用函数包住 compose 文件参数，避免仓库路径含空格时被词分割。
compose() {
  docker compose -f "$compose_dir/compose.yaml" -f "$compose_dir/compose.build.yaml" "$@"
}

cleanup() {
  # sync-server 启动时会把 bind mount 的 /app/data 改为 node:node。
  # 清理前恢复为宿主用户，避免 /tmp 的 sticky bit 阻止 runner 删除临时目录。
  compose exec -T --user root sync-server \
    chown -R "$(id -u):$(id -g)" /app/data 2>/dev/null || true
  compose down --volumes --remove-orphans
  rm -rf "$sync_data_dir"
}
trap cleanup EXIT INT TERM

compose up -d --wait
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/healthz" >/dev/null
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/api/healthz" >/dev/null
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_SYNC_PORT/health" >/dev/null
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/" | grep -q '<div id="root"></div>'
# 比较同一构建资源的原始响应与经代理协商的 gzip 响应。
(
  asset_dir=$(mktemp -d)
  trap 'rm -rf "$asset_dir"' EXIT
  asset=$(compose exec -T gateway sh -c 'cd /usr/share/nginx/html && find assets -name "*.js" -size +1024c | head -n 1')
  test -n "$asset"
  asset_url="http://127.0.0.1:$FOLIA_HTTP_PORT/$asset"
  curl -fsS -H 'Accept-Encoding: identity' "$asset_url" -o "$asset_dir/plain"
  curl -fsS -H 'Via: 1.1 proxy' -H 'Accept-Encoding: gzip' "$asset_url" -D "$asset_dir/headers" -o "$asset_dir/body.gz"
  grep -qi '^Content-Encoding: gzip' "$asset_dir/headers"
  grep -qi '^Vary: .*Accept-Encoding' "$asset_dir/headers"
  gzip -dc "$asset_dir/body.gz" > "$asset_dir/decoded"
  cmp "$asset_dir/plain" "$asset_dir/decoded"
)
runtime_config="$(curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/runtime-config.js")"
printf '%s' "$runtime_config" | grep -q 'aiProvider:"gemini",deployment:"docker"'
printf '%s' "$runtime_config" | grep -qF 'webSources:[{module:"/smoke/_folia/web.mjs",apiBase:"/smoke"}]'
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/smoke/api/healthz" >/dev/null
# 保留的 id 要让 gateway 拒绝启动。上游写一个解析不到的名字：校验万一放过了，nginx 也会因解析失败退出，不会挂住。
if ! compose run --rm --no-deps -T -e FOLIA_EXTRA_SOURCES=qq=http://folia-smoke-nowhere:3000 gateway 2>&1 \
  | grep -q 'reserved by the gateway'; then
  echo "gateway did not refuse a reserved FOLIA_EXTRA_SOURCES id" >&2
  exit 1
fi
# 冒烟环境不填 NAVIDROME_*：端点必须可达且明确返回未配置。
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/api/navidrome-preset" | grep -q '"configured":false'
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/kugou/" >/dev/null
# QQ 用 /login/status 而不是 /：它只读进程内会话状态，不会建立 QR session 或注册装置。
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/qq/login/status" >/dev/null

# 分词端点走 Edge 风格适配器。没有密钥时它必然报缺 key，而这条错误只有在请求体被正确解析、
# 一路走到 shared/lyricSegmentationService.mjs 之后才会出现，所以它同时验证了适配器本身。
segment_body="$(curl --silent --show-error \
  -X POST -H 'Content-Type: application/json' --data '{"lines":["测试"]}' \
  "http://127.0.0.1:$FOLIA_HTTP_PORT/api/segment-lyrics")"
if ! printf '%s' "$segment_body" | grep -q 'GEMINI_API_KEY is not configured'; then
  echo "/api/segment-lyrics did not reach the segmentation service: $segment_body" >&2
  exit 1
fi

for service in backend kugou-api qq-api; do
  container_id="$(compose ps -q "$service")"
  bindings="$(docker inspect "$container_id" --format '{{json .HostConfig.PortBindings}}')"
  if [ "$bindings" != "{}" ] && [ "$bindings" != "null" ]; then
    echo "$service unexpectedly publishes a host port" >&2
    exit 1
  fi
done

sync_networks="$(docker inspect folia-sync-server-1 --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}')"
if printf '%s' "$sync_networks" | grep -q 'folia-internal'; then
  echo "sync-server must not join the Web internal network" >&2
  exit 1
fi