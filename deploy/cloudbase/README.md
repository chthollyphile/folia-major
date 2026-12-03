# Folia Web on CloudBase

CloudBase 部署由三部分组成：

- 静态托管：`dist/` 中的 Folia Web 构建产物。
- HTTP 函数 `folia-api`：承接前端使用的相对 `/api/*` 路径，复用仓库内的 `api/` 与 `shared/`。
- HTTP 函数 `folia-kugou`：承接前端酷狗登录与曲库请求的相对 `/kugou/*` 路径，运行 Docker 版同源的 `KuGouMusicApi`。

前端不写死 CloudBase 域名。页面由静态托管域名提供，接口地址在构建后写入 `runtime-config.js`；
静态托管默认域名不能挂函数路由，所以 `/api` 与 `/kugou` 通过该配置指向同域网关的绝对地址。

## 构建

```powershell
npm ci
$env:VITE_AI_PROVIDER = 'google'
$env:VITE_QQ_API_BASE = '/api/qq'
$env:VITE_KUGOU_API_BASE = '/kugou'
npm run build
$env:FOLIA_API_BASE = 'https://<env-id>-<app-id>.ap-shanghai.app.tcloudbase.com'
node deploy/cloudbase/prepare-static.mjs
```

`VITE_KUGOU_API_BASE` 是酷狗二维码与登录的前提：不设置时前端在发请求前就会以 `VITE_KUGOU_API_BASE is not configured` 失败，二维码不会出现。

`FOLIA_API_BASE` 是 CloudBase 同域网关域名。`prepare-static.mjs` 会把它写进 `dist/runtime-config.js`，
页面加载后 `/api` 与 `/kugou` 改走该网关；不设置时保持同源，适用于自带反代的 Docker 部署。

`npm run build` 会先生成 `api/*.js`（来自 `api-ts/`），再产出 `dist/`。`prepare-static.mjs` 从 `dist/index.html` 生成 `dist/obs/index.html`，让 OBS 浏览器源的 `/obs` 直链可访问。`dist/` 被 `.gitignore` 忽略，只用于上传。

组装函数部署包：

```powershell
npm run build:vercel-api
node deploy/cloudbase/build-function.mjs
```

`build:vercel-api` 会先把 `api-ts/` 编译到 `api/`；只改 API 源码时不能跳过这一步。输出目录为 `deploy/cloudbase/.build/folia-api/`，包含 `api/`、`shared/`、函数入口、依赖清单与 `scf_bootstrap`。

组装酷狗函数部署包：

```powershell
node deploy/cloudbase/build-kugou-function.mjs
```

输出目录为 `deploy/cloudbase/.build/folia-kugou/`。脚本用 `deploy/docker/kugou-api/package-lock.json` 在本地执行 `npm ci --omit=dev`，把 `node_modules` 一并打进包里，避免 CloudBase 云端去拉 GitHub tarball；随后跑与 Docker 镜像相同的 `patch-music-api-client-ip.mjs`，不把代理或容器 IP 透传给酷狗。依赖随包上传，部署时关闭云端依赖安装。

## 部署函数

`cloudbaserc.json` 固定了两个函数的 HTTP 类型、`Nodejs20.19`、130 秒超时和 512 MB 内存；`tcb fn deploy` 会读取它，不要只依赖 CLI 默认值。

```powershell
tcb fn deploy folia-api -e <env-id> --dir deploy/cloudbase/.build/folia-api --httpFn --runtime Nodejs20.19 --force --install-dependency true --json
tcb fn detail folia-api -e <env-id> --json
```

```powershell
tcb fn deploy folia-kugou -e <env-id> --dir deploy/cloudbase/.build/folia-kugou --httpFn --runtime Nodejs20.19 --force --install-dependency false --json
```

Windows 上 CLI 偶尔识别不到 `scf_bootstrap`，此时改用本地 CloudBase MCP 的 `createFunction`/`updateFunctionCode` 指向该目录；远程（cloud）模式读不到本地目录，不能用于首次创建。

函数配置：HTTP 类型、130 秒超时、512 MB 内存；`folia-api` 开启依赖安装，`folia-kugou` 依赖已随包内置，关闭云端安装。QQ 在线请求内部预算 70 秒、AI 请求 120 秒，函数超时必须高于 120 秒。部署后必须用 `tcb fn detail` 确认 `Timeout=130`、`MemorySize=512`。若仍是默认值，请在包含 `cloudbaserc.json` 的目录重新执行 `tcb fn deploy`，或在 CloudBase 控制台改为 130 秒/512 MB。`scf_bootstrap` 使用 `/var/lang/node20/bin/node` 启动 `index.js`，监听 9000。

部署后先请求 `/api/health`。如果返回 502，或在函数日志里看到 `scf_bootstrap: Permission denied`，说明代码包丢失了 `scf_bootstrap` 的 Unix 执行位；请在 Linux 环境重新打包上传，或在控制台确认该文件为可执行。本次 Windows 部署已通过 `/api/health` 实测。

## 环境变量

在 CloudBase 函数配置中设置，不写入仓库：

| 变量 | 用途 |
| --- | --- |
| `GEMINI_API_KEY` | `VITE_AI_PROVIDER=google` 时的主题生成与歌词分词 |
| `OPENAI_API_KEY` | `VITE_AI_PROVIDER=openai` 时的主题生成与歌词分词 |
| `OPENAI_API_URL` | OpenAI 兼容接口地址；可填 base URL 或完整 chat completions 地址 |
| `OPENAI_API_MODEL` | 兼容服务要求显式模型名时填写 |
| `QQ_SESSION_SECRET` | QQ 音乐登录会话密封密钥；不配置时曲库可用、登录路由返回 501 |
| `QQ_SESSION_SECRET_PREVIOUS` | 轮换密钥期间兼容旧会话，可选 |

`QQ_SESSION_SECRET` 一旦配置后不要随意更换，否则已登录会话会失效。轮换时先把旧值放进 `QQ_SESSION_SECRET_PREVIOUS`。

## 静态托管与网关

1. 将 `dist/` 上传到静态托管：`tcb hosting deploy dist -e <env-id>`。
2. 在同域网关添加路由：
   - `/` → 静态托管
   - `/api` → `folia-api`，开启路径透传，关闭安全域名校验（CORS 由函数统一返回，避免重复头）
   - `/kugou` → `folia-kugou`，关闭路径透传（上游 Express 需要收到 `/login/qr/key` 这类不带 `/kugou` 前缀的路径），关闭安全域名校验

### 为什么入口用静态域名

CloudBase 静态托管默认域名只服务静态文件，`/kugou`、`/api` 会直接 404，并且该域名是系统内部域名，
`tcb routes add` 无法为它挂函数路由。同域网关域名虽然接口可用，但官方默认域名策略会在浏览器导航时
插入“风险提醒 / 当前访问量已达上限”中间页，非导航请求还会返回 `Content-Disposition: attachment`；
移除该行为的唯一途径是绑定已备案的自定义域名，体验版套餐也不能通过 `tcb cors add` 绕过。

因此当前部署形态是：入口固定用 `https://<env-id>-<app-id>.tcloudbaseapp.com/`，
页面通过 `runtime-config.js` 里的 `apiBase` 跨域调用网关，CORS 由 `folia-api` 统一处理。

`FOLIA_CORS_ORIGIN` 可选：设置后固定允许的来源，不设置时回显请求的 `Origin`。

静态文件上传后，若浏览器仍加载旧资源，先确认 `https://<静态域名>/runtime-config.js` 已包含
`apiBase`；PWA 的 Service Worker 会在下一次导航时接管新版本。

`prepare-static.mjs` 生成的 `/obs` 与 `/obs/` 只是 OBS 浏览器源的渲染入口。歌词事件流 `/obs/events` 由桌面端 Electron 主进程提供，CloudBase 纯 Web 部署没有这个 SSE 服务，因此网页里的 `/obs` 会停在连接状态；OBS 浏览器源仍应使用桌面端 Folia 给出的地址。

## 访问控制

CloudBase 静态托管和同域网关默认公开。配置付费 AI key 前，先按实际使用范围加上访问控制；否则任何拿到网关地址的人都能调用 `/api/*`，消耗密钥额度或把部署当作 QQ 音乐代理使用。

## 验证

```powershell
$base = 'https://<gateway-host>'
Invoke-WebRequest "$base/" -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest "$base/api/health" -UseBasicParsing | Select-Object StatusCode, Content
Invoke-WebRequest "$base/api/segment-lyrics" -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest "$base/api/qq/login/channels" -UseBasicParsing | Select-Object StatusCode, Content
Invoke-WebRequest "$base/kugou/login/qr/key" -UseBasicParsing | Select-Object StatusCode
```

`/kugou/login/qr/key` 返回的 `data.qrcode_img` 是可直接渲染的 `data:image/png;base64,...`；返回 `VITE_KUGOU_API_BASE is not configured` 说明构建时漏了该变量，返回 404 说明网关缺少 `/kugou` 路由。

未配置 AI key 时，`POST /api/segment-lyrics` 和 `POST /api/generate-theme` 会返回明确的 500 配置错误；这是环境变量缺失，不是路由失败。
