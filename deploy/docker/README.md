# Folia Web Docker 部署

当前目录提供面向 Docker 部署的完整 Web 堆栈：前端网关、Folia Web API、在线音乐接口和独立的 Sync Server。对外只发布 Web 网关与 Sync Server 两个端口，其余服务仅通过 Docker 网络互访。

Compose 文件边界：`compose.yaml` 是发布版完整栈，`compose.sync.yaml` 只构建 Sync Server，`compose.build.yaml` 将服务切到本地构建镜像；`backend/`、`kugou-api/`、`qq-api/` 和 `gateway/` 是内部服务实现。Web 服务从 gateway 暴露，客户端的 Sync API 直接连接独立 sync-server，不通过 Web gateway 转发。

## 快速启动

要求 Docker Engine 24+ 与 Docker Compose v2。部署不需要下载源码；新建一个空目录，只下载 Compose 和环境变量模板：

```bash
mkdir folia-docker
cd folia-docker

curl -fL \
  https://raw.githubusercontent.com/chthollyphile/folia-major/main/deploy/docker/compose.yaml \
  -o compose.yaml
curl -fL \
  https://raw.githubusercontent.com/chthollyphile/folia-major/main/deploy/docker/.env.example \
  -o .env
```

也可以在浏览器中下载这两个文件并放入同一目录。最终目录只需要：

```text
folia-docker/
├── compose.yaml
└── .env
```

生成 Sync Token：

```bash
openssl rand -hex 32
```

编辑 `.env`，把输出填入 `SYNC_TOKEN`。模板默认使用 `papersman` 官方镜像；自建镜像只需修改 `FOLIA_IMAGE_NAMESPACE`。AI 配置可留空，不影响音乐播放。确认至少包含：

```env
FOLIA_IMAGE_NAMESPACE=papersman
SYNC_TOKEN=粘贴至少八位的随机字符串
```

未填写 `FOLIA_STACK_VERSION` 和 `FOLIA_SYNC_VERSION` 时，Compose 自动使用 `latest`。

验证配置并启动：

```bash
docker compose config
docker compose pull
docker compose up -d --wait
docker compose ps
```

默认地址：

- Web：`http://NAS-IP:18080`
- Sync Server：`http://NAS-IP:13000/health`

酷狗、QQ 音乐和 Folia Web API 没有宿主机端口，不能绕过 gateway 直接访问。Sync Server 位于独立网络，不与 Web 内部服务互通。

堆栈自带的在线音源是酷狗和 QQ 音乐。网易云不在堆栈里，要用的话见下方[网易云](#网易云)。

当前健康检查入口分别是 gateway 的 `/healthz`、`/api/healthz`、`/runtime-config.js`、`/kugou/`、`/qq/login/status`，以及 Sync Server 的 `/health`。本地镜像验证脚本 `scripts/smoke-test.sh` 会检查这些路径、`/api/segment-lyrics` 的可达性、`FOLIA_EXTRA_SOURCES` 生成的反代和 `webSources`、gateway 拒绝保留前缀，以及网络隔离。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `FOLIA_IMAGE_NAMESPACE` | 模板为 `papersman` | Docker Hub 镜像命名空间，缺失时拒绝启动 |
| `FOLIA_STACK_VERSION` | `latest` | 四个 Web 堆栈镜像的统一版本 |
| `FOLIA_SYNC_VERSION` | `latest` | Sync Server 独立版本 |
| `FOLIA_HTTP_BIND` / `FOLIA_HTTP_PORT` | `0.0.0.0` / `18080` | Web 网关监听 |
| `FOLIA_AI_PROVIDER` | `google` | `google`、`gemini` 或 `openai`；同时决定前端调用哪个主题端点、backend 歌词分词接哪家模型 |
| `FOLIA_FORWARD_CLIENT_IP` | `false` | 是否把浏览器 IP 转发给音乐平台；保持 `false` 可避免 LAN/Docker 地址出现在登录地点 |
| `QQ_AUTH_SESSION_PATH` / `QQ_SESSION_SECRET` | 空 | 两项同时设置后，把 QQ 登录态加密保存到 `qq-api-state` 卷；配置方法见 [`qq-api/README.md`](./qq-api/README.md) |
| `NAVIDROME_URL` / `NAVIDROME_USERNAME` / `NAVIDROME_PASSWORD` | 空 | 三项都填后，任何新打开的浏览器自动登录这个 Navidrome；见下方 [Navidrome 预置账号](#navidrome-预置账号) |
| `NAVIDROME_PRESET_ALLOW` | `private` | 允许读取 Navidrome 预置凭据的来源：逗号分隔的 IP/CIDR，`private` 表示局域网，`any` 表示不限制 |
| `FOLIA_TRUSTED_PROXIES` | 空 | Folia 前面还有反向代理时填代理本身的 IP/CIDR（不接受 `private`），gateway 才能从 `X-Forwarded-For` 还原真实来源 |
| `FOLIA_EXTRA_SOURCES` | 空 | 额外的音源后端，`<id>=<上游>` 逗号分隔；见下方 [接入额外的音源后端](#接入额外的音源后端)，网易云也走这里（[网易云](#网易云)） |
| `FOLIA_SYNC_BIND` / `FOLIA_SYNC_PORT` | `0.0.0.0` / `13000` | Sync Server 监听 |
| `FOLIA_SYNC_DATA_DIR` | `./data/sync` | SQLite 持久化目录 |
| `SYNC_TOKEN` | 无 | Sync 客户端 Bearer Token，至少八位，必填 |
| `DASHBOARD_TOKEN` | 空 | Sync Server 隐藏看板 Token |

AI 密钥只传给 backend 容器，不会写入前端静态文件。`FOLIA_AI_PROVIDER` 同时被 gateway（注入前端运行时配置）和 backend（歌词分词选 provider）读取，修改后重建这两个容器即可，不需要重新构建镜像：

```bash
docker compose up -d --force-recreate gateway backend
```

酷狗镜像默认不把浏览器或 Docker 私网地址写入上游请求，音乐平台会根据连接本身识别 NAS 的公网出口。只有兼容旧部署行为时才应设置 `FOLIA_FORWARD_CLIENT_IP=true`；这可能使登录记录显示为“局域网”或“未知”。QQ 音乐镜像不转发浏览器 IP，因此不受该开关影响。

## QQ 音乐服务

`qq-api` 由 npm 包 `@yakult-green-tea/qq-music-api` 提供，网页端通过 gateway 的 `/qq/` 访问，支持手机 QQ 扫码、微信扫码和 QQ 音乐 App 扫码三种登录方式。独立部署方式、环境变量表、serverless 支持情况与常见错误见 [`qq-api/README.md`](./qq-api/README.md)。

装置状态存放在具名卷 `qq-api-state`（容器内 `/app/.auth-state/qq-device.json`），只包含 Android device 识别值。配置 `QQ_AUTH_SESSION_PATH` 与 `QQ_SESSION_SECRET` 后，同一个卷还会保存独立的加密登录态文件；默认不保存账号凭证。QIMEI 与 device session 跨容器重启复用，因此正常更新不需要重新注册装置。

需要更换装置身份时删除该卷：

```bash
docker compose down
docker volume rm folia_qq-api-state
docker compose up -d --wait
```

同一时间只允许一个活跃扫码会话。没有被扫过的旧二维码会被下一次登录请求直接接管，只有正在手机上确认的会话才会让新请求收到 409。上游装置注册失败时服务返回 502 加 `Retry-After`，随后返回 429，属于预期的退避行为。多实例部署不要共用同一个装置状态卷。

## Navidrome 预置账号

Navidrome 凭据默认只保存在各个浏览器自己的 localStorage 里，手机、电视、电脑要各登录一次。在 `.env` 里填上三项后，backend 通过 `/api/navidrome-preset` 下发凭据，新打开的浏览器自动登录并启用 Navidrome：

```env
NAVIDROME_URL=http://NAS-IP:4533
NAVIDROME_USERNAME=folia
NAVIDROME_PASSWORD=...
```

- `NAVIDROME_URL` 由浏览器直接访问，必须是各设备都能连上的地址，不能写 Docker 内部主机名。Folia 走 HTTPS 时它也要是 HTTPS，否则浏览器会拦截混合内容。
- 这个浏览器以前手动关过 Navidrome 开关的，预置凭据会写入，但开关保持关闭，需要在设置里自己打开。
- 浏览器里手动填写的配置优先于预置：在设置页填别的服务器并测试成功后，这个浏览器就一直用手动配置，设置页会出现「恢复使用服务器预置」按钮。
- 在设置页清除配置后，这个浏览器不再自动套用预置，直到点「恢复使用服务器预置」。
- 修改 `.env` 里的密码或地址后，仍在使用预置的浏览器下次打开时会自动跟上。修改后执行 `docker compose up -d --force-recreate backend`。
- 只填一两项，或 `NAVIDROME_URL` 不是完整的 http(s) 地址，backend 日志会报警告，预置不生效。

### 来源限制

Subsonic 协议要在浏览器里用明文密码计算 token，所以端点返回的是明文密码。gateway 默认只把它交给局域网来源：回环、`10/8`、`172.16/12`、`192.168/16`、`100.64/10`（Tailscale 等组网）、链路本地和对应的 IPv6。其他来源收到 403，前端当作没有预置，回到手动登录。

```env
# 只放行某个网段，可以和 private 混用
NAVIDROME_PRESET_ALLOW=192.168.1.0/24,100.64.0.0/10
```

限制按 gateway 看到的来源地址判断，以下两种情况会让它失效，需要自己确认：

- **前面有反向代理**（NAS 自带的 HTTPS 代理、Caddy、Nginx Proxy Manager 等）：gateway 看到的来源都是代理的局域网地址，公网请求也会被放行。把代理本身的地址填进 `FOLIA_TRUSTED_PROXIES`，并确认代理会追加 `X-Forwarded-For`。gateway 只信任这些地址追加的那一段，客户端自己伪造的 `X-Forwarded-For` 不起作用。只填代理的确切地址，不要填整个局域网段：被信任的地址发来的 `X-Forwarded-For` 会被当真，范围填大了，客户端就能自填一个局域网地址冒充。为此这一项不接受 `private`。
- **Docker 用 userland-proxy 转发端口**（Docker Desktop、rootless Docker、部分 NAS 系统）：所有请求都显示为 Docker 网桥地址 `172.x`，同样会被当成局域网。这种环境如果要暴露到公网，把 `NAVIDROME_PRESET_ALLOW` 收窄到具体地址，或者干脆不填 `NAVIDROME_*`。

修改后执行 `docker compose up -d --force-recreate gateway`。

> [!WARNING]
> 局域网里能打开 Folia 页面的人都能读到这组凭据。建议在 Navidrome 里单独建一个账号给 Folia 用。

## 接入额外的音源后端

网页版只带构建时编进去的几家平台，不跑模组。别的平台可以由它的维护者提供一个后端镜像，部署者把它加进这套堆栈，
gateway 反代它，网页启动时加载它提供的外部网页音源模块（接口见仓库的 `docs/folium/web-sources.md`）。

约定：后端容器在自己的 `/_folia/web.mjs` 提供这个模块（`Content-Type` 是 JavaScript），其余路径是模块要请求的接口。

`FOLIA_EXTRA_SOURCES` 写 `<id>=<上游>`，多项用逗号分隔：

- `<id>`：小写字母开头，只含字母和数字，最长 32 个字符。它是 gateway 上的路径前缀 `/<id>/`，不能是 `kugou`、`qq`、`api`、`healthz`、`assets`，也不能和网页静态文件的顶层文件或目录同名。它不是音源的 id，音源 id 由模块的清单决定。
- `<上游>`：`http://主机[:端口]` 或 `https://主机[:端口]`，不带路径和结尾斜杠。主机通常写 compose 服务名；也可以是别的机器，gateway 转发时把 `Host` 和 TLS 的 SNI 设成这个上游自己的主机名。

每一项让 gateway：

- 加一段 `location /<id>/`，反代到 `<上游>/`，头部处理和 `/kugou/` 一样（大 `Set-Cookie` 先缓冲再藏掉，转发 `Host`、`X-Forwarded-*`）；
- 在 `/runtime-config.js` 里登记 `{module:"/<id>/_folia/web.mjs",apiBase:"/<id>"}`，网页启动时加载这个模块，请求发到 `/<id>/…`。

任何一项格式不对，gateway 拒绝启动并在日志里说明是哪一项。

服务本身写在一个覆盖文件里，和 `compose.yaml` 放在同一目录。例如 `compose.demo.yaml`：

```yaml
services:
  demo-api:
    image: example/demo-folia-api:1.0.0
    restart: unless-stopped
    read_only: true
    expose:
      - "3000"
    tmpfs:
      - /tmp
    healthcheck:
      # 按镜像里有的工具写（这里假设有 wget）
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/_folia/web.mjs"]
      interval: 20s
      timeout: 5s
      retries: 15
    networks:
      - folia-internal   # gateway 经这个网络找到它
      - folia-egress     # 后端要访问外网时才加
    security_opt:
      - no-new-privileges:true

  gateway:
    depends_on:
      demo-api:
        condition: service_healthy
```

`.env` 里加上：

```env
FOLIA_EXTRA_SOURCES=demo=http://demo-api:3000
```

启动时带上覆盖文件（以后每次 `pull`、`up` 都要带）：

```bash
docker compose -f compose.yaml -f compose.demo.yaml up -d --wait
```

- gateway 要等它健康再启动（上面的 `depends_on`）：nginx 启动时解析上游主机名，解析不到就起不来。
- 外部模块在页面里运行，和网页本身同样能读写这个页面的 localStorage（包括其他平台的登录态），只接入你信任的镜像。
  网页里没有让用户自己填模块地址的入口，只有部署者能配置。
- 模块声明的音源 id 和网页版自带的平台重复时，网页会拒绝加载它（浏览器控制台里有 `[ExternalWebSources]` 开头的一行）。

### 网易云

网易云不再随 Folia 发布：这套堆栈里没有网易云的服务和镜像，gateway 也不再有 `/netease/`。要在网页版里用网易云，
接一个提供 Folia 外部网页音源模块的网易云后端进来。

推荐用社区模组 [folium-netease](https://github.com/irtrdr/folium-netease)：它是第三方维护的（不是 Folia 官方项目，问题请到它的仓库反馈），
同一个仓库同时发桌面版的模组包和 Docker 镜像 `ghcr.io/irtrdr/folium-netease-api`（网易云 API 服务，另在 `/_folia/web.mjs` 提供网页模块），
还带一份现成的覆盖文件 `docker/compose.netease.yaml`，照上一节的约定写好了服务和 gateway 的配置：

```bash
curl -fL \
  https://raw.githubusercontent.com/irtrdr/folium-netease/main/docker/compose.netease.yaml \
  -o compose.netease.yaml
docker compose -f compose.yaml -f compose.netease.yaml pull
docker compose -f compose.yaml -f compose.netease.yaml up -d --wait
```

- 以后每次 `pull`、`up` 都带上这个覆盖文件。
- 它在 gateway 的 `environment` 里直接写了 `FOLIA_EXTRA_SOURCES: netease=http://netease-api:3000`，会盖掉 `.env` 里的值。
  还接了别的音源后端时，把它们一起写进覆盖文件里的这一行（逗号隔开），不要只写在 `.env` 里。
- 镜像版本由 `.env` 里的 `FOLIUM_NETEASE_VERSION` 决定，不写是 `latest`；要钉版本就写它 Release 的版本号。
- 它把 `.env` 里的 `FOLIA_FORWARD_CLIENT_IP` 和 `ENABLE_GENERAL_UNBLOCK`（网易云 API 的通用解锁，默认 `false`）传给网易云容器，
  含义和以前栈里自带网易云时一样。

不用它、换别的网易云后端镜像时，按上一节自己写覆盖文件：服务名、镜像和端口换成那个镜像的，`FOLIA_EXTRA_SOURCES` 写
`netease=http://<服务名>:<端口>`（前缀可以就叫 `netease`，网页版已经不带这个平台，不会冲突）。

网页里网易云的登录状态能不能接着用，取决于你接进来的那个模块。桌面版不用这些：在模组市场安装网易云的社区音源模组即可。

### 从带网易云的旧版本升级

Docker 1.3.x 及更早的堆栈自带 `netease-api`。升级到不带它的版本时：

1. **重新下载 `compose.yaml`**（命令同[快速启动](#快速启动)）。旧的 `compose.yaml` 还引用 `folia-netease-api` 镜像，
   这个镜像已经不再发布新版本。
2. `.env` 里加上 `FOLIA_EXTRA_SOURCES=`（可以对照新的 `.env.example`）；不打算接回网易云时，`ENABLE_GENERAL_UNBLOCK` 可以删掉，
   用上面的 folium-netease 覆盖文件时它仍然有用。
3. 要接回网易云，照上面下载覆盖文件；不接就跳过。
4. 拉取并启动，同时清掉旧的 `netease-api` 容器（新的 `compose.yaml` 里已经没有这个服务）：

   ```bash
   docker compose pull
   docker compose up -d --wait --remove-orphans
   ```

   用覆盖文件时两条命令都加上 `-f compose.yaml -f compose.netease.yaml`。

## 匿名歌词保底

某个平台没有音源（比如没接网易云）或用不了时，网页自己匿名去平台网页接口取歌词、歌曲信息和副歌，只用于歌词匹配和本地歌、Navidrome 歌的
信息匹配，不搜歌、不放歌、不登录：发出的是歌名、歌手、时长（酷狗找歌词时带上）和平台的歌曲 id。请求经 gateway 的 `/api/lyric-proxy`（地址上带 `use=fallback`）交给 backend，
backend 只放行 `shared/lyricFallbackHosts.mjs` 列出的接口，页面带来的 cookie 不转给平台。不用 `FOLIA_EXTRA_SOURCES`，也不需要额外的容器。
用户可以在网页的「设置 → 歌词」或命令面板里用「匿名歌词与信息保底」整个关掉；Docker 镜像和桌面版一样带三家：网易云、QQ 音乐、酷狗
（官方公共网页站只带后两家，见 [外部网页音源模块](../../docs/folium/web-sources.md) 的第 4 节）。

只想带其中几家（例如不让这台机器去问网易云）：backend 的中转读容器环境变量 `FOLIA_LYRIC_FALLBACK_PLATFORMS`（逗号隔开的
`netease`、`qq`、`kugou`；设成空是一家都不放；不设是三家都放）。`compose.yaml` 没有把它从 `.env` 传进去，用一个覆盖文件设，
例如 `compose.lyric-fallback.yaml`：

```yaml
services:
  backend:
    environment:
      FOLIA_LYRIC_FALLBACK_PLATFORMS: qq,kugou
```

```bash
docker compose -f compose.yaml -f compose.lyric-fallback.yaml up -d --wait
```

以后每次 `pull`、`up` 都带上这个覆盖文件。中转从此拒绝没列出的那家，不会有请求到那家平台。页面里编进去的仍是三家（镜像构建时定的）：
没放行的那家网页照样会去问（歌词页照样给它标「匿名」），每次都被中转拒绝、拿不到结果。

## HTTPS 与浏览器安全上下文

`http://NAS-IP:18080` 可以使用在线搜索、播放、歌词与大部分可视化，但局域网 IP 上的普通 HTTP 不属于浏览器安全上下文。以下能力会不可用或降级：

- File System Access API：本地音乐目录导入、重扫和恢复授权不可用。
- Service Worker / PWA：不能可靠安装或离线运行。
- OPFS：封面二进制持久缓存降级。
- 音频设备枚举和输出设备选择不可用。
- 标准 Clipboard API 不可用，只有实现旧式回退的复制入口仍可能工作。

HTTP 与 HTTPS 是不同 origin。改用 HTTPS 后，HTTP 下的 IndexedDB、登录态、设置和本地曲库索引不会自动迁移。

正式使用本地音乐时，推荐让 NAS 现有反向代理终止 HTTPS：

```text
https://folia.example.com/  ->  http://127.0.0.1:18080
https://sync.example.com/   ->  http://127.0.0.1:13000
```

证书必须具有浏览器信任的完整合法证书链。未在客户端安装根证书的自签名证书仍不属于可信安全上下文。建议使用独立根域/子域，不支持将应用挂载在 `/folia/` 子路径。

反向代理应传递：

```text
Host
X-Forwarded-Host
X-Forwarded-Proto: https
X-Forwarded-For
```

同时把 HTTP 请求重定向到 HTTPS。反向代理在 NAS 宿主机运行时，可将 `FOLIA_HTTP_BIND` 和 `FOLIA_SYNC_BIND` 改为 `127.0.0.1`，避免绕过代理；若反向代理本身位于 Docker，请按 NAS 平台要求连接代理网络或通过受防火墙保护的宿主机端口访问。

File System Access API 还取决于浏览器支持；当前应使用桌面版 Chromium 系浏览器。HTTPS 本身不会让 Firefox 或不支持该 API 的 Safari 获得目录选择能力。

## 更新、回滚和维护

更新到 `.env` 指定版本：

```bash
docker compose pull
docker compose up -d
```

模板默认使用 `latest`，但 Docker 不会自动拉取更新，仍需执行上述 `pull` 命令。回滚时在 `.env` 中加入 `FOLIA_STACK_VERSION` 或 `FOLIA_SYNC_VERSION`，将其设为先前的 `A.B.C` 标签，再重复以上命令。需要严格复现部署时也可以显式固定版本。

数据库位于 `FOLIA_SYNC_DATA_DIR`。备份前可停止 Sync Server：

```bash
docker compose stop sync-server
tar -czf folia-sync-backup.tar.gz ./data/sync
docker compose start sync-server
```

常用诊断：

```bash
docker compose ps
docker compose logs --tail=200 gateway backend kugou-api qq-api sync-server
curl http://127.0.0.1:18080/healthz
curl http://127.0.0.1:18080/api/healthz
curl http://127.0.0.1:18080/qq/login/status
curl http://127.0.0.1:13000/health
```

若只开发或运行 Sync Server，可在仓库根目录执行：

```bash
docker compose -f deploy/docker/compose.sync.yaml up -d --build
```

## 本地镜像验证

```bash
FOLIA_IMAGE_NAMESPACE=folia-local SYNC_TOKEN=docker-check-token \
  docker compose -f deploy/docker/compose.yaml -f deploy/docker/compose.build.yaml config

docker compose -f deploy/docker/compose.yaml -f deploy/docker/compose.build.yaml build
./deploy/docker/scripts/smoke-test.sh
```
