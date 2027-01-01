# QQ 音乐 API 服务（`qq-api`）

`qq-api` 是 Web 堆栈里的 QQ 音乐后端，提供搜索、歌词、专辑、歌手、排行榜和新碟，微信扫码、手机 QQ 扫码和 QQ 音乐 App 扫码三种登录，以及登录后的账号歌单、我喜欢、收藏的专辑、音乐云盘、播放链接、推荐（每日 30 首、猜你喜欢、推荐歌单、刷歌模式、相似歌曲）、往自建歌单加歌删歌与收藏歌单。

本文只说明 Docker 镜像、常驻 Node 服务、卷和状态文件。Vercel、Cloudflare、Durable Object 与面向普通用户的完整步骤见 [QQ 音乐部署指南](../../../docs/qq-music-deployment.md)。

服务本体来自 npm 包，本目录只有一份锁定版本的 `package.json` 与 `package-lock.json`，与 `kugou-api` 的做法一致，仓库里不放任何后端源码。

| 项 | 内容 |
| --- | --- |
| npm 包 | [`@yakult-green-tea/qq-music-api`](https://www.npmjs.com/package/@yakult-green-tea/qq-music-api) |
| 版本 | `3.4.0`，锁定在 [`package.json`](./package.json) 与 `package-lock.json` |
| 原始上游 | [Rain120/qq-music-api](https://github.com/Rain120/qq-music-api)，作者 Rain120 |
| 许可证 | MIT；全文随包安装在 `node_modules/@yakult-green-tea/qq-music-api/LICENSE` |
| 镜像定义 | [`images/qq-api.Dockerfile`](../images/qq-api.Dockerfile) |
| 启动入口 | `dist/src/app.js`（包的 `main`），Koa 服务 |
| Node 要求 | `>=20`；镜像用 `node:24-alpine` |

该包是上游的 fork，相对上游增加了微信扫码、手机 QQ 扫码和 QQ 音乐 App 扫码登录、二维码会话的取消与抢占、账号歌单 / 我喜欢 / 收藏的专辑等接口，并把编译产物发布成可直接 `require()` 的 npm 包。完整差异见包自带 README 的「关于本 fork」一节。

后端改动应先在 `qq-music-api` 仓库完成并发布新版本，再回到本目录升级版本号并重新生成 lockfile。

## 部署方式

### Docker Compose（本仓库堆栈）

`qq-api` 已经写在 [`compose.yaml`](../compose.yaml) 里，随整套堆栈启动，不需要额外配置：

```bash
docker compose up -d --wait
docker compose ps qq-api
```

镜像内监听 `3000`，不发布宿主机端口，只经 gateway 的 `/qq/` 前缀暴露。健康检查打的是容器内的 `/login/status`，从外部验证用：

```bash
curl http://127.0.0.1:18080/qq/login/status
```

本地构建镜像见 [`../README.md`](../README.md) 的「本地镜像验证」一节。

### 独立 Docker

只想要这个 API、不需要 Folia 其余服务时，可以单独构建并运行。构建上下文是仓库根目录：

```bash
docker build -f deploy/docker/images/qq-api.Dockerfile -t folia-qq-api:local .

docker run -d --name qq-api \
  -p 3200:3000 \
  -v qq-api-state:/app/.auth-state \
  folia-qq-api:local

curl http://127.0.0.1:3200/login/status
```

### 裸 Node（VPS / NAS）

不使用 Docker 时直接装包运行，同样只需要一个常驻 Node 进程：

```bash
mkdir qq-api && cd qq-api
npm init -y
npm i @yakult-green-tea/qq-music-api

PORT=3200 \
  QQ_AUTH_STATE_PATH=./.auth-state/qq-device.json \
  QQ_AUTH_SESSION_PATH=./.auth-state/qq-session.enc \
  QQ_SESSION_SECRET='<至少 32 字节的随机密钥>' \
  node node_modules/@yakult-green-tea/qq-music-api/dist/src/app.js
```

该包在被 `require()` 时就会 `app.listen()`，并导出 http server 句柄 `server`。嵌入到其他 Node 进程时应等 `listening` 事件确认端口绑定成功、挂 `error` 监听避免绑定失败变成未处理异常，退出时主动 `close()`；因为 `require` 有模块缓存，同一进程内只应该 `require()` 一次。Electron 版走的正是这条路径（QQ 音源模组的 main 入口，见 [`sources/qq/main/qqApiStartup.cjs`](../../../sources/qq/main/qqApiStartup.cjs)），端口动态分配，装置状态写在 `userData/qq-auth-state/qq-device.json`。

### Web 版接法

把 `VITE_QQ_API_BASE` 指向你的实例，然后重启 Vite 或重新构建前端：

```env
VITE_QQ_API_BASE=http://localhost:3200
```

该变量留空时 QQ 入口仍然可见但不可用。经 gateway 部署时前端已经通过同源的 `/qq/` 访问，不需要设置这个变量。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | `3200`（镜像内设为 `3000`） | HTTP 监听端口 |
| `QQ_AUTH_STATE_PATH` | 相对工作目录的 `.auth-state/qq-device.json` | 装置标识的持久化路径；设为 `memory` 则完全不落盘 |
| `QQ_AUTH_SESSION_PATH` | 未设置 | 加密登录态文件路径；必须与 `QQ_SESSION_SECRET` 同时设置 |
| `QQ_SESSION_SECRET` | 未设置 | 登录态加密密钥；至少使用 32 字节随机值，不得提交到仓库或写进镜像 |
| `QQ_ENABLE_UPDATE_CHECK` | 未设置 | 设为 `true` 时启动会向 npm registry 查询新版本；默认不查 |
| `QQ_DISABLE_UPDATE_CHECK` | 未设置 | 设为 `true` 强制关闭版本检查，优先级高于上一项 |
| `AUTO_OPEN_EXPLORER` | 未设置 | 设为 `true` 时启动自动打开内置 API Explorer；存在 `CI` 环境变量时永不打开 |
| `LOG_LEVEL` | `info` | 日志级别 |

版本检查默认关闭：这个包会被当作依赖 `require()` 进宿主进程（Docker 镜像、Electron 主进程），在 import 期 spawn `npm` 是不受欢迎的副作用。已经在部署里写了 `QQ_DISABLE_UPDATE_CHECK=true` 的不必改，它仍然有效。

## 装置状态与登录态持久化

QQ 扫码协议要求 QIMEI 引导和后续调用跑在同一个稳定的装置身份上，因此该身份需要跨进程重启保留。

Compose 里它挂在具名卷 `qq-api-state` 上（容器内 `/app/.auth-state/qq-device.json`，文件权限 `0600`）。该文件**只存 Android device 识别值，不含 `musickey`、MQTT token 或任何账号凭证**；写入失败时上游代码会降级成进程内状态而不阻断登录。

3.0.0 起还可以把登录态加密写入同一个卷。默认配置保持内存模式；要跨容器重启恢复登录，在 `deploy/docker/.env` 同时填写：

```env
QQ_AUTH_SESSION_PATH=/app/.auth-state/qq-session.enc
QQ_SESSION_SECRET=<至少 32 字节的随机密钥>
```

可用 `openssl rand -base64 32` 生成密钥。服务使用 HKDF-SHA256 与 AES-256-GCM 加密会话文件，并以临时文件加原子替换写入。不要轮换或丢失密钥；旧文件无法用新密钥解开，但服务仍会允许用户重新扫码并写入新会话。

需要更换装置身份时删除该卷：

```bash
docker compose down
docker volume rm folia_qq-api-state
docker compose up -d --wait
```

二维码扫码过程仍只存在于当前进程中，重启后需要重新开始尚未完成的扫码。已确认的登录态在启用上述两个变量后可以恢复；未启用时仍会在重启后清除。

## Serverless 支持情况

**从 `@yakult-green-tea/qq-music-api` 3.0.0 起，Cloudflare Workers 与 Vercel 都可以用，不再需要常驻 Node 进程。** 本仓库已经内置两个平台的入口（`worker/qq.ts` / `api-ts/qq.ts`），部署时不需要自己写路由。

该包的 `./serverless` 导出提供 Web 标准的 `handleRequest(request, env)`，运行时不含 Koa、不含长连线、不含文件系统依赖，覆盖 Folia 使用的登录、用户集合、播放、歌单、歌曲、专辑和歌手路由，并用加密 sealed token 在请求之间携带登录态——服务端不保存任何凭证。

### 怎么配

| 平台 | 要做的事 |
| --- | --- |
| Cloudflare | 把 `QQ_SESSION_SECRET` 设成 Worker secret（`wrangler secret put QQ_SESSION_SECRET`）。路由已由 `wrangler.jsonc` 的 `run_worker_first: ["/api/*"]` 覆盖 |
| Vercel | 在项目环境变量里加 `QQ_SESSION_SECRET`。路由已由仓库根的 `vercel.json` rewrite 覆盖 |
| 两者共同 | 前端 `VITE_QQ_API_BASE` 填 `/api/qq` |

`QQ_SESSION_SECRET` 用一段足够长的随机字符串，例如 `openssl rand -base64 32`。可选的 `QQ_SESSION_SECRET_PREVIOUS` 只用于验证旧令牌，轮换 secret 时填上它可以避免把所有人一次性登出。

两个变量都是服务端密钥，**不加 `VITE_` 前缀**——加了会被编进前端资产。改动其中任何一个都要重新部署才生效。

### QQ 音乐 App 扫码（Cloudflare，可选）

默认的 serverless 部署有微信扫码和手机 QQ 扫码：3.3.3 起手机 QQ 扫码走 QQ 互联的网页登录，全是普通的 HTTP 请求。QQ 音乐 App 扫码走 MQTT over WebSocket，CONNECT 请求的是 clean session、订阅是 unicast，断连期间上游既不保留也不补送，一次 request-scoped 的调用握不住这条连接。

Cloudflare 上可以用 Durable Object 补上它——DO 能跨调用持有那条连接。**这是可选的，要自己加绑定**：仓库里的 `wrangler.jsonc` 刻意不带它，因为那个文件是 README 上「Deploy to Cloudflare」按钮消费的，DO migration 一旦入库就会套用到每一个点按钮的人，而且 migration 有黏性（日后想去掉还得再写一条 delete migration）。

想要这条通道，在 `wrangler.jsonc` 里加上这两段再部署：

```jsonc
  "durable_objects": {
    "bindings": [{ "name": "QQ_QR_CHANNEL", "class_name": "QqQrChannel" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["QqQrChannel"] }]
```

绑定名必须是 `QQ_QR_CHANNEL`，类名必须是 `QqQrChannel`（`worker/index.ts` 导出的就是它）。加完之后 `GET /login/channels` 会宣告 `["qq", "wechat", "qqmusic"]`，手机 QQ 扫码也改走这条长连接；没加就是微信扫码和网页登录的手机 QQ 扫码——**这是能力声明，不是错误**，两种情况都不会报错，前端照这份声明显示登录方式。

几件需要知道的事：

- **DO 里不存凭证。** 它只搬运登录阶段的暂态：`qrcodeID`、二维码图，以及到目前为止收到的 MQTT 事件。凭证交换在请求侧完成，登录态仍旧封在 sealed token 里。
- **按 wall-clock 计费。** 出向 WebSocket 不支持 hibernation，二维码活着的时候（最多 3 分钟）DO 一直算在线。单次登录上限约 23 GB-s，Workers 付费方案每月含 400,000 GB-s，个人部署基本可以忽略。取消扫码、二维码过期和登录完成都会立刻释放连接。
- **Vercel 上没有这个选项**，Vercel Functions 没有能跨调用持有长连接的原语。
- 二维码在两次轮询之间由 DO 持有，所以关掉登录弹窗时前端发出的取消请求是有意义的——它会真的把连接关掉。

### 与常驻 Node 形态的逐条差异

| | 常驻 Node / Docker / Electron | Serverless |
| --- | --- | --- |
| 登录方式 | 手机 QQ 扫码、微信扫码、QQ 音乐 App 扫码 | 微信扫码、手机 QQ 扫码（3.3.3 起走网页登录）；Cloudflare 绑定 DO 后多 QQ 音乐 App 扫码 |
| 登录态 | 服务端进程内持有，token 只是查找键 | 加密封装在 token 里，服务端不存 |
| 登出 | 服务端真正删除会话 | 只能由客户端丢弃 token，旧 token 在到期前仍有效 |
| 续期 | 进程在凭证到期前自己续，token 不变 | 3.3.2 起调 `POST /login/refresh` 换新 token，从第一次扫码算起最多 30 天 |
| 未登录播放 | 回退到匿名链接 | `/getMusicPlay` 直接回 `401` |
| 未设 secret | 不影响 | 登录路由回 `501`，曲库路由照常 |

`GET /login/channels` 会如实声明当前 runtime 支持哪些通道，前端据此决定是否显示通道选择器。

## 多实例部署

不要让多个常驻 Node 实例共用同一份装置或登录态文件。Compose 之外自行编排时，各实例应各自指定 `QQ_AUTH_STATE_PATH`、`QQ_AUTH_SESSION_PATH` 和存储卷。

二维码扫码过程只存在于发起它的进程：多实例前面有负载均衡时，整个扫码流程仍必须落在同一个实例上。文件仓库解决的是单实例跨重启恢复，不是多实例实时会话同步。

## 常见错误

| 状态码 | 含义 | 处理 |
| --- | --- | --- |
| `409` | 有一个二维码正在被手机确认中（已扫码 / 正在换取凭证），或对同一个 key 重复调用了 `/login/qr/create` | 等确认完成或超时；**没有被扫过的旧二维码不会 409**，会被新的登录请求直接接管 |
| `404` | 二维码会话不存在或已过期（`/login/qr/create`、`/login/qr/check`） | 重新调用 `/login/qr/key` 换一个 |
| `429` | 建立会话前的失败触发了指数退避 | 按响应里的 `Retry-After` 等待后重试 |
| `502` | 装置注册（QIMEI / GetSession）或二维码创建向上游失败 | 首次返回 502 并附 `Retry-After`，随后转为 429；属于预期的退避行为 |

`GET /login/qr/cancel?key=<key>` 是幂等的，未知或已过期的 key 同样返回 200：客户端在关闭登录弹窗时会直接发送取消而不等待结果，不应该因此收到需要处理的错误。已经确认成功的会话不会被取消掉，留给它自然过期，以免还在途中的轮询把一次成功的登录读成过期。

3.1.3 起，扫码失败响应包含失败阶段、原因和上游状态；本地退避 `429` 保留前一次失败摘要，不包含登录凭证或响应正文。Folia 把这些字段原样写进扫码时间线，QQ 登录弹窗在失败后给出自检结论与诊断报告。

3.1.4 起，`/getSongListDetail` 在请求带登录会话时，会用凭据重读匿名接口读不到（`code: 10`）的官方算法歌单（百万收藏、歌手漫游、新歌推荐等），回应形状不变；`/user/playlist` 给收藏歌单补上原封面，官方歌单改用第一首歌的专辑图。未登录时行为与之前相同。

3.3.0 起：

- 新增 `/user/daily-songs`、`/user/guess-you-like`、`/recommend/playlists`，Folia 的电台页用它们显示每日推荐、私人 FM 与推荐歌单；`POST /user/playlist/tracks`、`POST /user/playlist/subscribe` 与 `/user/subscription-status` 支持往自建歌单加歌删歌和收藏歌单。写入只送一次、不自动重试。`/login/channels` 的 `data.features` 按方法声明这些能力。
- `/getMusicPlay` 拿不到链接的条目多一个 `restriction`（上游数字码与 `hint.key`）。Folia 把它写进播放诊断；只有后端按实测特征给出 `playback.maybe-membership` / `playback.maybe-region-restricted` 时，播放失败提示才换成带「可能」的说法，原因仍按未确认处理。
- 扫码失败可能带 `upstreamErrorKey`、`failureHint` 和（手机 QQ 通道的）`primaryFailure`。登录设备超限（`20279`）因此在网页版也认得出来。
- 常驻服务（本镜像、裸 Node、Electron）会在凭证到期前 6 小时内自动续期，`qqmusic_session` 不变；serverless 部署还没有这个能力。
- 扫码失败后的冷却固定为 15 秒，上游明确说操作频繁时为 30 秒。

3.3.1 起：

- 新增 `POST /user/song/like` 与 `POST /user/album/subscribe`，Folia 用它们给 QQ 的歌红心、收藏专辑；「我喜欢」里删歌就是取消红心。两条都是写一次、读回确认后才回成功，结果不明时回 `502`，不自动重送。
- `POST /user/playlist/tracks` 回 `changed: false` 时多一个读回结果 `verification.status`。加歌时歌已经都在、删歌时歌已经都不在，Folia 按成功处理；其余照旧提示失败。

3.3.2 起：

- 多了 QQ 音乐 App 扫码（`qqmusic` 通道）：用 QQ 音乐 App 扫一扫就能登录，App 登的是 QQ 还是微信账号都行。`/login/channels` 的 `channels` 多了 `qqmusic`。
- 新增 `/user/cloud`（音乐云盘，要登录）；`/user/playlist-detail?playCount=1` 多给歌单的播放数。
- 新增 `POST /login/refresh`。本镜像这类常驻服务本来就会自己续期，调它 token 也不变；这条主要是给 serverless 部署用的。
- 微信扫码的 `/login/qr/check` 每次最多等 15 秒才回（以前约 1.5 秒），网络慢时不会再一直停在「请扫描」。想等短一点可以设环境变量 `QQ_WECHAT_POLL_BUDGET_MS`（毫秒）。
- 旧的 `/getSearchByKey` 移除了，改用 `/search`；Folia 没用它。

3.3.3 起：

- 新增刷歌模式 `/recommend/radar`、排行榜 `/recommend/toplists` 与 `/recommend/toplist`、新碟 `/recommend/new-albums`，以及要登录的相似歌曲 `/song/similar` 和包含这首歌的歌单 `/song/related-playlists`；另外还有歌手、评论、MV、热搜和搜索建议、歌曲标签一批新接口。
- 不登录也能用 `/search` 搜歌了。
- `QQ_WECHAT_POLL_BUDGET_MS` 的上限从 20000 改成 15000 毫秒（Folia 等一个登录请求 20 秒就当没回应），设在 15001–20000 之间的会改用默认的 15 秒。
- 3.3.4 打算移除一批旧路由（`/getHotkey`、`/getSingerList` 等，都已经有新路由接手）；Folia 在用的路由不受影响。

3.3.6 起：

- 新增要登录的私人 FM `/user/personal-fm`、每日 30 首历史 `/user/daily-songs/history/dates` 与 `/user/daily-songs/history`、歌曲不喜欢 `POST /user/blacklist/add`（拉进账号的歌曲黑名单，写一次、读黑名单首屏核对，不自动重送）、听歌排行 `/user/listening-rank`，以及客户端首页 feed `/recommend/feed`。
- 账号的音乐偏好 `/user/recommendation-preferences` 与 `POST /user/recommendation-preferences/update`（只改交来的几项，写一次、读回核对，不自动重送）。后端低于 3.3.6 时，偏好设置面板读不出来。
- 猜你喜欢电台的听歌模式目录 `/user/guess-you-like/modes` 与按模式取歌 `/user/guess-you-like/tracks`（只带 pool，不改账号的模式设置）。后端低于 3.3.6 时，猜你喜欢只有默认一种模式。
- 后端低于 3.3.6 时，私人 FM 照旧读 `/user/guess-you-like`；每日推荐没有历史日期，点歌曲的不喜欢会提示失败，探索页没有首页 feed 那几栏，歌单里没有听歌排行，其他功能照旧。

3.3.8 起：

- 取播放地址时，上游明确说没给完整文件（104003）的歌，会换官方网页播放器的身份再要一次。想关掉可以设环境变量 `QQ_PLAYBACK_FALLBACK_ENABLED=0`。

3.3.9 起：

- 中国大陆网络下，部分公开歌单的旧接口回 `0/4000` 时，后端会改用匿名公开接口完整重读，最多 1500 首；匿名读不到且请求带会话时再用登录读，读不完整就保留原来的错误。歌单封面、空歌单与播放数字段保持兼容。
- 对带下架特征的歌曲，`/song/replacement` 也会找其他版本，Folia 沿用现有的改播对话框。3.3.8 增加的会员取链备用方式也一并包含，官方网页同样拿不到音源的歌仍按原规则处理。
- 升级镜像后重建并重新创建容器，保留已有状态卷与密钥。

3.4.0 起：

- 音乐偏好超过 30 天没有调整也能读取和修改，以前偏好面板会读不出来。
- 取消扫码时，后端不再留下没断开的连接。
- serverless 部署的部分旧接口（歌曲、专辑、歌单、歌手、歌词）遇到上游 HTTP 失败时改回 `500`，以前是 `200` 加空内容。常驻服务本来就回 `500`，不受影响。

排查时先看容器日志：

```bash
docker compose logs --tail=200 qq-api
```
