# 外部网页音源模块（网页版、Docker）

网页版（`npm run build` 的静态站点、Vercel、Docker 镜像）不跑模组运行时，它的在线平台是构建时编进去的那几家。
部署者要接一个这次构建没带的平台时，可以让网页在启动时加载一个**外部网页音源模块**：平台维护者提供的一个 ES 模块，
它交回音源定义，网页像注册自带的平台一样注册它。桌面版不读这个配置：桌面上同样的平台是一个[音源模组](sources.md)，
安装包没带的平台由第三方音源模组接管。

本文是这个模块的接口（版本 1），以及部署者怎么配置它。实现在 `src/services/onlineMusic/web/externalWebSources.ts`
（加载、校验、注册）和 `src/services/onlineMusic/web/externalWebSourceConfig.ts`（读配置）。

## 1. 模块导出什么

```ts
export const foliaWebSource = 1;                       // 接口版本，必须是 1
export const manifest = { /* 与 sources/<id>/mod.json 同形 */ };
export const locales = { 'zh-CN': { /* … */ }, 'zh-TW': { /* … */ }, en: { /* … */ } };
export function createSource(env) { /* 交回 FoliumSourceDef 或它的数组 */ }
```

| 导出 | 说明 |
| --- | --- |
| `foliaWebSource` | 接口版本。不是 `1` 的模块不加载 |
| `manifest` | 音源模组的清单，与 `mod.json` 同形，网页只读其中几项：`id`（模组 id，`[a-z0-9][a-z0-9-]*`）、`name`、`version`、`sources`（至少一项；每项 `id` 是 `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`，`name` 是字符串或按语言的对象，可选 `requires`、`keepForMatching`）。网页上音源的 id 就是 `sources[].id` 本身（短 id），不加模组前缀 |
| `locales` | 模组自己的语言表，按语言一份对象，进模组的 i18n 命名空间，`env.text` / `env.translate` 读它。网页不会从 zh-CN 生成 zh-TW，要的话自己放进去 |
| `createSource(env)` | 交回一个或一组 [`FoliumSourceDef`](api.md#foliumsourcedef)，每个的 `id` 必须是 `manifest.sources` 里的一项。抛错或交回的定义有一个被拒绝时，这个模块的音源一个都不注册 |

`createSource` 拿到的 `env` 和网页版给自带平台的 core 的一样，另加 `web.apiBase`：

| 成员 | 说明 |
| --- | --- |
| `modId` | `manifest.id` |
| `call(name, …args)` | 网页没有 main 入口：总是失败 |
| `text(key, params?)` | 模组语言表里的一条文字，交回 [`FoliumText`](api.md#foliumtext) |
| `translate(key, params?)` | 同一条文字按当前界面语言写出来 |
| `error(code, message, details?)` | 宿主读得懂的错，[`FoliumSourceError`](api.md#foliumsourceerror) |
| `isPureMusicText(text)` | 一段歌词是不是“纯音乐”提示，按宿主的规则 |
| `pageStore(sourceId)` | 页面内的同步存储，[`FoliumSourcePageStore`](api.md#foliumsourcepagestore) |
| `folium` | 宿主的 Folium 版本 `{ major, minor }`，同桌面版的 `folium.host.folium`。Folium 2.3 起才给：没有它的是更早的网页版 |
| `web.apiBase` | 部署者配置的后端地址，不带结尾斜杠；可能是同源路径（`/demo`）或绝对地址 |

平台同时有桌面音源模组时，可以照仓库里 `sources/kugou/core/` 的做法把“桌面和网页不同的部分”抽成 `createSource(env)`，
再把它和依赖打成一个自包含的 ES 模块。

### 模块文件的要求

- 自包含：依赖都打进去，不用裸模块说明符（`import 'react'` 这类）。模块里相对路径的 `import` 按模块自己的地址解析。
- 和页面不同源时，模块和 `web.apiBase` 的接口都要回 `Access-Control-Allow-Origin`；模块的 `Content-Type` 是 JavaScript。
- HTTPS 的页面加载不了 HTTP 的模块（混合内容）。
- 仓库自己的部署（`index.html`、`vercel.json`、Docker 的 nginx）不设 CSP，不会挡跨源 `import()`。部署者自己在前面加了 CSP 的，
  `script-src` 要放行模块的来源，`connect-src` 要放行 `web.apiBase` 的来源，只放行配置里的这几个。

## 2. 网页怎么加载

- 只在没有模组桥的页面加载（网页版、Docker、开发服务器的浏览器预览），在自带平台注册之后。
- 所有模块并行 `import()`，单个最多等 15 秒；都有结果后按配置的顺序注册，列表里的顺序每次都一样。
- 第一屏和会话恢复最多等它们 3 秒（和桌面第一屏等音源模组一样长）；晚到的注册后照常出现在切换器、登录窗口、搜索和匹配来源里，
  之前选中的平台、队列里的歌也会回来。
- 一项失败（加载不到、超时、校验不过、注册失败）只跳过这一项，其他项和启动照常；浏览器控制台里有 `[ExternalWebSources]` 开头的一行说明原因。

拒绝的情况：

- `foliaWebSource` 不是 1、清单不合上面的格式、没有 `createSource`、`locales` 不是按语言的对象；
- 模组 id 或任何一个音源 id 和**这次构建自带的网页平台**重复，或者和配置里前面一项重复，或者这个 id 已经有音源注册了。
  替换自带的平台只能靠换构建（构建参数 `FOLIA_BUNDLED_SOURCES`，见 `dev/sources/README.md`），不能靠配置把它顶掉。

## 3. 部署者怎么配置

每项是 `{ "module": "<模块地址>", "apiBase": "<后端地址>" }`。`module` 是同源路径或绝对的 http(s) 地址；
`apiBase` 是同源路径（`/demo`，不能是 `//host`）或绝对的 http(s) 地址。两处来源合在一起，Docker 的在前，同一个模块地址只加载一次：

- **Docker**：环境变量 `FOLIA_EXTRA_SOURCES=<id>=<上游>`，gateway 反代 `/<id>/` 并把
  `{module:"/<id>/_folia/web.mjs",apiBase:"/<id>"}` 写进 `/runtime-config.js` 的 `webSources`。约定后端容器在 `/_folia/web.mjs` 提供模块。
  怎么用 compose 覆盖文件加服务，见 [`deploy/docker/README.md`](../../deploy/docker/README.md) 的「接入额外的音源后端」。
- **静态站点、Vercel**：构建时的环境变量 `VITE_FOLIA_WEB_SOURCES`，一个 JSON 数组，例如

  ```env
  VITE_FOLIA_WEB_SOURCES=[{"module":"https://demo.example.com/_folia/web.mjs","apiBase":"https://demo.example.com"}]
  ```

  改了要重新构建。

网易云可以用社区模组 [folium-netease](https://github.com/irtrdr/folium-netease)（第三方维护）：它的 Docker 镜像按上面 Docker 的约定在
`/_folia/web.mjs` 提供模块，仓库里有现成的 compose 覆盖文件；静态站点要自己把它 Release 里的 `web.mjs` 放到页面能 `import()` 的地址
（GitHub Release 的附件是按下载文件发出的，不能直接当模块地址），`apiBase` 指向一个网易云 API 服务：已有的 NeteaseCloudMusicApi Enhanced（api-enhanced）部署可以直接用，没有的话用它的镜像。

### 为什么没有让用户自己填地址的入口

外部模块在页面里运行，拥有页面的全部权限：它能读写这个页面的 localStorage，包括其他平台的登录态。桌面上的音源模组跑在模组沙箱里、
装之前要用户确认，网页上没有这层隔离。所以只认部署者在部署时给的配置，界面上没有任何地方能添加模块地址；部署者只该接入自己信任的模块。

## 4. 和宿主的匿名歌词保底

网页版也带宿主的匿名歌词保底：某个平台没有音源（这次构建没带、外部模块没接）或用不了时，网页自己匿名去平台网页接口取歌词、
歌曲信息和副歌。外部模块接的是 `netease`、`qq`、`kugou` 之一时，和桌面上的音源模组守同样的约定：模组就绪就用模组，歌曲 id 的写法要和
保底一致，见[音源模组的「接管网易云、QQ 音乐、酷狗」](sources.md#接管网易云qq-音乐酷狗和匿名保底对齐)。

- **请求怎么走**：保底的请求都经站点自己的歌词中转 `/api/lyric-proxy`，地址上带 `use=fallback`。中转只放行
  `shared/lyricFallbackHosts.mjs` 列出的接口（固定的主机、路径、方法，QQ 的 musicu 只放行搜歌、歌词、歌曲详情三个调用），自己补上平台要的
  请求头，页面带来的 cookie、`authorization` 一律不转给平台。规则写在 `shared/lyricRelay.mjs`，Vercel、Cloudflare Worker、Docker 的 backend
  和开发服务器共用这一份。
- **带哪几家**：Vercel、Cloudflare 上的网页构建默认只带 QQ 音乐和酷狗（`shared/lyricFallbackHosts.mjs` 的 `defaults.web`），官方公共站点
  就是这样一份：公共站点所有人共用一个出口，网易云的风险不值得。桌面版和 Docker 自部署默认带三家。部署者可以用环境变量 `FOLIA_LYRIC_FALLBACK_PLATFORMS`（逗号隔开的短 id，
  空是一家都不带）改：它同时决定页面编进哪几家（构建时读）和中转放行哪几家（中转运行时读）。Vercel 上一个项目变量两处都读到，改了要重新部署；
  Cloudflare 上页面的构建变量和 Worker 的变量分开设，两处要设成同一个值。Docker 见 [`deploy/docker/README.md`](../../deploy/docker/README.md)
  的「匿名歌词保底」。
- 中转没放行、页面却编进去了的那一家，请求会被中转拒绝，不会有请求到那家平台；但网页照样会去问它、拿不到结果，所以两处要设成一样。
