#!/bin/sh
set -eu

# 当前文件：校验运行时 provider 并生成只写入临时目录的 Nginx 配置。
case "${FOLIA_AI_PROVIDER:-google}" in
  google|gemini)
    FOLIA_AI_PROVIDER=gemini
    ;;
  openai)
    FOLIA_AI_PROVIDER=openai
    ;;
  *)
    echo "FOLIA_AI_PROVIDER must be google, gemini, or openai" >&2
    exit 1
    ;;
esac

# 默认放行的“局域网”来源：回环、RFC 1918、CGNAT（Tailscale 等组网用的 100.64/10）、链路本地，以及对应的 IPv6。
PRIVATE_RANGES='127.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 ::1 fc00::/7 fe80::/10'

# 逐项校验 IP/CIDR 后输出 "<directive> <addr>;"。值会原样写进 nginx 配置，只允许地址字符，杜绝注入。
# 第四个参数为 allow-private 时才接受 private 关键字。
render_address_list() {
  directive=$1
  name=$2
  list=$3
  private_mode=${4:-}
  out=''
  for addr in $(printf '%s' "$list" | tr ',' ' '); do
    if [ "$addr" = private ]; then
      if [ "$private_mode" != allow-private ]; then
        echo "$name does not accept 'private'; list the exact proxy addresses" >&2
        exit 1
      fi
      for range in $PRIVATE_RANGES; do out="$out $directive $range;"; done
      continue
    fi
    case "$addr" in
      *[!0-9A-Fa-f:./]*)
        echo "$name contains an invalid address: $addr" >&2
        exit 1
        ;;
    esac
    out="$out $directive $addr;"
  done
  printf '%s' "$out"
}

# /api/navidrome-preset 会下发明文密码，默认只给局域网来源。any 表示不限制。
NAVIDROME_PRESET_ALLOW=${NAVIDROME_PRESET_ALLOW:-private}
if [ "$NAVIDROME_PRESET_ALLOW" = any ]; then
  FOLIA_NAVIDROME_PRESET_ACL='allow all;'
else
  FOLIA_NAVIDROME_PRESET_ACL="$(render_address_list allow NAVIDROME_PRESET_ALLOW "$NAVIDROME_PRESET_ALLOW" allow-private) deny all;"
  if [ "$FOLIA_NAVIDROME_PRESET_ACL" = ' deny all;' ]; then
    echo "NAVIDROME_PRESET_ALLOW must list at least one address, or be 'private' / 'any'" >&2
    exit 1
  fi
fi

# 前面还有一层反向代理时，nginx 看到的来源是代理自己（往往是局域网地址），白名单形同虚设。
# 列出代理地址后，只信任它们追加的 X-Forwarded-For，从中还原真实来源。
# 不接受 private：userland-proxy 下所有来源都是 172.x，整段信任等于让客户端自填 XFF 冒充局域网。
FOLIA_REAL_IP_CONFIG=''
if [ -n "${FOLIA_TRUSTED_PROXIES:-}" ]; then
  FOLIA_REAL_IP_CONFIG="$(render_address_list set_real_ip_from FOLIA_TRUSTED_PROXIES "$FOLIA_TRUSTED_PROXIES") real_ip_header X-Forwarded-For; real_ip_recursive on;"
fi

# 额外的音源后端：FOLIA_EXTRA_SOURCES=<id>=<上游>[,<id>=<上游>…]，例如 demo=http://demo-api:3000。
# 每项生成 location /<id>/ 反代到上游，并在 /runtime-config.js 里登记网页端的外部音源模块
# /<id>/_folia/web.mjs（后端容器在 /_folia/web.mjs 提供它）。值会原样写进 nginx 配置和前端脚本，
# 所以 id 只允许字母数字、上游只允许 http(s)://主机[:端口]，杜绝注入。
RESERVED_SOURCE_IDS='kugou qq api healthz assets'
FOLIA_EXTRA_SOURCE_LOCATIONS=''
FOLIA_RUNTIME_WEB_SOURCES=''
extra_seen=' '
extra_modules=''
# 关掉通配展开：拆分出来的每一项在校验前不能先被当成文件名模式展开。
set -f
for item in $(printf '%s' "${FOLIA_EXTRA_SOURCES:-}" | tr ',' ' '); do
  id=${item%%=*}
  upstream=${item#*=}
  if [ "$id" = "$item" ] || [ -z "$id" ] || [ -z "$upstream" ]; then
    echo "FOLIA_EXTRA_SOURCES entries must be <id>=<upstream>: $item" >&2
    exit 1
  fi
  case "$id" in
    [a-z]*) ;;
    *)
      echo "FOLIA_EXTRA_SOURCES id must start with a lowercase letter: $id" >&2
      exit 1
      ;;
  esac
  case "$id" in
    *[!a-zA-Z0-9]*)
      echo "FOLIA_EXTRA_SOURCES id may only contain letters and digits: $id" >&2
      exit 1
      ;;
  esac
  if [ ${#id} -gt 32 ]; then
    echo "FOLIA_EXTRA_SOURCES id is longer than 32 characters: $id" >&2
    exit 1
  fi
  # 和模板里固定的 location、构建产物的顶层文件或目录同名都会把它们盖掉。
  for reserved in $RESERVED_SOURCE_IDS; do
    if [ "$id" = "$reserved" ]; then
      echo "FOLIA_EXTRA_SOURCES id is reserved by the gateway: $id" >&2
      exit 1
    fi
  done
  if [ -e "/usr/share/nginx/html/$id" ]; then
    echo "FOLIA_EXTRA_SOURCES id is taken by a file of the web app: $id" >&2
    exit 1
  fi
  case "$extra_seen" in
    *" $id "*)
      echo "FOLIA_EXTRA_SOURCES lists $id twice" >&2
      exit 1
      ;;
  esac
  extra_seen="$extra_seen$id "
  case "$upstream" in
    http://*) authority=${upstream#http://} ;;
    https://*) authority=${upstream#https://} ;;
    *)
      echo "FOLIA_EXTRA_SOURCES upstream must be http://host[:port] or https://host[:port]: $upstream" >&2
      exit 1
      ;;
  esac
  host=${authority%%:*}
  case "$host" in
    ''|[.-]*|*[!A-Za-z0-9.-]*)
      echo "FOLIA_EXTRA_SOURCES upstream has an invalid host (no path, no trailing slash): $upstream" >&2
      exit 1
      ;;
  esac
  if [ "$host" != "$authority" ]; then
    port=${authority#*:}
    case "$port" in
      ''|*[!0-9]*)
        echo "FOLIA_EXTRA_SOURCES upstream has an invalid port: $upstream" >&2
        exit 1
        ;;
    esac
  fi
  # 大的 Set-Cookie 先缓冲再藏掉（扫码登录会一次回好几个），转发来源信息。
  FOLIA_EXTRA_SOURCE_LOCATIONS="$FOLIA_EXTRA_SOURCE_LOCATIONS
        location /$id/ {
            proxy_pass $upstream/;
            proxy_buffer_size 32k;
            proxy_buffers 8 32k;
            proxy_busy_buffers_size 64k;
            proxy_hide_header Set-Cookie;
            proxy_ssl_server_name on;
            proxy_set_header Host \$proxy_host;
            proxy_set_header X-Forwarded-Host \$host;
            proxy_set_header X-Forwarded-Proto \$folia_forwarded_proto;
            proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        }"
  extra_modules="$extra_modules${extra_modules:+,}{module:\"/$id/_folia/web.mjs\",apiBase:\"/$id\"}"
done
set +f
if [ -n "$extra_modules" ]; then
  FOLIA_RUNTIME_WEB_SOURCES=",webSources:[$extra_modules]"
fi

export FOLIA_AI_PROVIDER FOLIA_NAVIDROME_PRESET_ACL FOLIA_REAL_IP_CONFIG FOLIA_EXTRA_SOURCE_LOCATIONS FOLIA_RUNTIME_WEB_SOURCES
envsubst '${FOLIA_AI_PROVIDER} ${FOLIA_NAVIDROME_PRESET_ACL} ${FOLIA_REAL_IP_CONFIG} ${FOLIA_EXTRA_SOURCE_LOCATIONS} ${FOLIA_RUNTIME_WEB_SOURCES}' < /etc/nginx/nginx.conf.template > /tmp/nginx.conf
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
