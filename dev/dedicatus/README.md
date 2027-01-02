# Dedicatus

Folia 的架构检查和 lint。检查发现的每个问题都带一个代码，比如 `D102`。代码的名字和级别以 [`codes.mjs`](codes.mjs) 为准。

## 怎么跑

| 命令 | 做什么 |
| --- | --- |
| `npm run dedicatus` | 模块图检查（分层边界、循环依赖、入口闭包）和登记表驱动的项目规则。本机有 `origin/main` 时会拿它当比较基点（见下面的“和目标分支比”），约 6 秒。加 `--no-base` 只看当前代码，一两秒。不需要装依赖 |
| `npm run lint:install` | 安装 ESLint 的隔离环境（`dev/dedicatus/lint/`）。第一次使用、或者它的 lockfile 变了以后跑一次 |
| `npm run lint` | ESLint（带类型信息的检查）。有比较基点时只检查改过的文件（2～3 GB 内存，二十秒以内）；`--no-base` 时全仓检查，约 2 分钟、7 GB 内存，内存小的机器会 OOM |
| `npm run dedicatus -- --all` | 上面两样一起跑 |
| `npm run dedicatus -- --prune` | 删掉基线里已经修好的条目；顺带把 D123 登记表（`platformNamePlaces.mjs`）里偏高的行数降到现在的数 |
| `npm run lint:prune` | 删掉 ESLint 抑制文件里已经修好的条目。默认只看这次改过的文件（目标分支同 `lint:fix-style`），已经不存在的文件的条目总会删掉；改了全仓都受影响的规则配置后用 `-- --all` 全仓清一次（7 GB 内存） |
| `npm run dedicatus -- --migrate-renames` | 挪了文件（git 能认出的改名）以后，把基线和抑制文件里的旧路径换成新路径 |
| `npm run dedicatus -- --adopt-moved` | 拆了文件以后，把新文件里搬过去的旧违规登记进基线和抑制文件，并删掉旧文件里记多的条目 |
| `npm run lint:fix -- <路径>` | 自动修复。必须给路径 |
| `npm run lint:fix-style` | 只修这次改过的文件的排版（缩进、引号、换行），不改代码的意思。旧风格的文件只修没记旧账的那几条规则（和 CI 追究的一致），改了名的按旧路径找旧账。目标分支先找指向主仓库的远程，`--base <ref>` 可换。开 PR 前跑一次。隔离环境没装时先装 |

其他参数：`--json`、`--github`、`--base <ref>`、`--no-base`、`--show-known`、`--mode report|enforce`。

## 规则从哪来

- **分层边界**（1xx、2xx）：规则在 [`rules.mjs`](rules.mjs)。代码地图 `docs/CODEMAP.md` 也读这份规则。
  - Folium 2.0 的音源模组（`sources/<id>/`）三条：D130 不 import 宿主（`src/`、`electron/`、`shared/`），D131 宿主只有
    `src/services/onlineMusic/web/*` 可以 import `sources/*/core`，D132 音源之间不互相 import。D130、D132 连 `import type` 也算
    （规则带 `types: true`：它们管的是编译边界，`sources/` 只对着 `mods/folium.d.ts` 和 kit 编译），其余规则只看值导入。
    D133：宿主的匿名歌词保底包（`packages/lyric-fallback`，别名 `@folia/lyric-fallback`）只有 `src/services/lyricFallback/` 取用
    （包自己的文件和 `test/` 除外），连 `import type` 也算：什么时候能问一个平台、请求怎么发出去都在那个目录里。
    D110（界面与状态层不直连平台）同时查 `src/services/onlineMusic/**` 的 Provider / Transport、平台登记表 `providerRegistry.ts` 和 `sources/**`。
  - 连 `import type` 也算的还有：D105（wall 引擎）、D110、D113、D115、D201–D207（library 的分层）。这几条说的是两层互不认识，
    类型上认识了，改一边同样牵动另一边。D101–D104 只看值导入。
  - 一条边只按第一条命中的规则报，点名文件的规则（D113、D115）排在管一整片目录的前面。
  - D113 两条：`src/**` 不 import 旧的 `lrcParser` / `yrcParser` 包装；歌词多来源编排（`autoMatchBestLyric`、`lyricMatchSources`）不 import omni。
    D115：`src/services/onlineMusic/failure/**` 不 import 别的 service（`onlineMusic` 根上的共用文件除外）和 `sources/**`。
    包名导入的 kit（`@folia/folium-source-kit`）经模块图的别名进图；`sources/` 里对 npm 包的导入不进图，由构建脚本按声明管（`dev/sources/README.md`）。
- **目录归属存疑**（D190）的例外：用相对路径 `import.meta.glob` 收集同目录文件的注册表挪不了目录，登记在 [`rules.mjs`](rules.mjs) 的 `GLOB_PINNED_REGISTRIES`，指向它们的边不报 D190（现在只有 `tuningRegistry.ts`）。单测核对登记的文件还在用这种 glob。
- **循环依赖**（D301）：只看模块加载时就会执行的导入。`import type`、只有动态 `import()` 的边不算。
- **`@note` 注释被改动**（D506）：拿 diff 和比较基点比。AGENTS.md 规定，没有明确指令时不能删除、改写或翻译 `@note` 注释。保护范围是整条注释，包括 `@note` 那一行和紧跟在后面的注释续行。
  - 得到明确指令的改动登记在 [`noteApprovals.json`](noteApprovals.json)，和改动放在同一个 PR 里：在 `approvals` 里加一条 `{ "file": "<改动后的路径>", "reason": "<改了什么>", "approvedBy": "<谁给的指令，PR 或 issue 链接>" }`，那个文件里的 `@note` 改动就不报 D506。删掉的文件写原路径。
  - 只认这次 diff 新加的条目（和比较基点上的表比；改过任何字段的旧条目也算新加的，审查时一样要看），一条只放行它点名的一个文件；没点名的文件照报。合进 main 以后条目成了基点上的旧条目，不再放行以后的改动，留在表里当记录，嫌长可以清掉。
  - 缺字段的条目不放行，报在登记表上；当前的表读不出 JSON 时也报在登记表上，一个文件都不放行；基点上的表读不出时分不出哪些是新加的，也一个都不放行。
  - 不用提交信息里的 trailer：CI 检出的是 PR 的合并提交、只取两层历史，PR 自己的提交信息看不到，squash 合并时也会丢。
- **账号凭据写入点**（D604）：代表“谁登录着”的 `token`、`userid`、`cookie` 只能在 [`credentialWriters.mjs`](credentialWriters.mjs) 登记过的函数里写，每个函数还限定能写哪几个键（`*` 只放行运行时才知道的键）。起因是 #1104：处理每个响应的函数都能改写登录账号。新加一处写入要先登记，并说明它是只在确认的登录之后调用，还是自己挡掉了账号项。
  - 检查得到：`writeProviderSessionValue`（含改名导入）、`localStorage.setItem(getProviderSessionKey(…))`，以及酷狗桥接层的会话对象（`sessionCookies`、`cookies`、`ensureCookies()` 和它们的别名，只在那个文件里认）的成员赋值、整个重新赋值和 `Object.assign`。
  - 检查不到：其他平台主进程里的会话仓库（spotify、ytm、bodian、fnmusic、QQ 包内部）、经中间变量拼出来的存储键、解构赋值、删除和清空。按函数名放行，登记过的函数里注册的回调也算在它名下。
- **ESLint**（4xx）：配置在根目录的 [`eslint.config.mjs`](../../eslint.config.mjs)，包括 `typescript-eslint` strictTypeChecked、react-hooks、风格规则，以及本地插件 [`eslint/plugin.mjs`](eslint/plugin.mjs) 里的项目约定规则。没有专门代码的规则统一报 D490，并附上规则 id；`no-unnecessary-condition` 单独报 D491（warning，只提醒：一半是防运行环境的写法）。
  - 测试文件（`test/**`、`*.test.*`、`*.spec.*`）不管类型感知的严格规则和非空断言、`any`，只留抓漏写 await 之类真 bug 的几条（`no-floating-promises`、`no-misused-promises`、`await-thenable`、`no-array-delete`、`no-for-in-array`）。2026-11-08 拿 open PR 演习时，PR 里的 D490 九成在测试文件。
  - 解构时去掉一个字段（`const { a: _a, ...rest } = obj`）不算没用的变量（`ignoreRestSiblings`）；`no-control-regex` 关掉（这里的控制字符正则都是清洗用的）。
- **Coven 流程**（8xx）：不由 `npm run dedicatus` 报，而是由 Coven harness（[`packages/coven/`](../../packages/coven/README.md)，Folia 的适配层在 [`dev/coven/`](../coven/README.md)）报，代码表在 harness 自己那里：开 PR 前的阻断项（D801–D807）、任务停下等人（D810–D813）、认领协议（D830–D832）、账本增长（D841）。
- **独立包不依赖宿主仓库**（D308）：`packages/` 下的包（现在只有 Coven harness）只能 import 包内的文件和 Node 内置模块，以后才能原样拆成独立仓库。由契约测试检查。

### 项目规则和它们的登记表

这些规则来自 issue、PR、文档里反复出现、已经定下来的不变量。每条都是“某件事只能在登记过的地方做”或“某份清单只加不改”，登记表就是要改的地方，改动写明原因，审查时看得见。

| 代码 | 规则 | 登记表 / 检查 |
| --- | --- | --- |
| D306 | 首屏闭包不静态引入重型包（three、pixi.js、animejs…）；放行的轻子路径登记在 `LIGHT_SUBPATHS`（现在只有 `opencc-js/t2cn`） | `checks/startupWeight.mjs`（模块图，进基线） |
| D307 | 应用代码只在登记的接入点引用 `src/mods/**` | `modIntegrationPoints.mjs` |
| D310 | 当前歌曲只在 `currentSong.ts` 改：键的赋值、拿歌或 null 调 `setCurrentSong`、`usePlaybackStore.setState`；`askForSong` / `showSong` 分两步只在登记的函数里 | `registeredSites.mjs` |
| D112 | AI 文本服务的路由、桥方法、服务地址、设置名只在门面 `src/services/aiText.ts` 写；主进程转交请求的两个文件不写服务细节 | `restrictedApis.mjs` |
| D124 | 登录窗口和共用的登录文件不点名平台（id 和名字读配置时从 `sources/*/mod.json` 取） | `restrictedApis.mjs`（`eslint/sourcePlatforms.mjs`） |
| D131 | 主进程不 `require()` `sources/` 里的文件（import 由 `rules.mjs` 管） | `restrictedApis.mjs` |
| D446、D447 | store 里不建 MotionValue；`textShadow` 关键帧数组只在 `wordGlow.ts` | `restrictedApis.mjs` |
| D514 | 不经确认进壁纸模式只在 `useDesktopSettingsStore` | `registeredSites.mjs` |
| D515 | 思索的选择器登记表和界面上的属性对得上 | 契约测试（`contracts/ponderSelectors.test.ts`） |
| D612 | 主进程不调 `app.setDesktopName` | `restrictedApis.mjs` |
| D614 | 读写模组目录的文件用 `rawFs.cjs`；`builtinSources.cjs` 用普通的 `fs` | `restrictedApis.mjs` |
| D113、D115 | 歌词解析经 parserCore、歌词多来源编排不碰 omni；失败分类不依赖别的 service 和平台 | `rules.mjs`（模块图，进基线） |
| D114 | 登记的入口（folium 的 `services.ts`、`api.ts`）运行时会加载到的文件里，没有应用 store 和只在主窗口装的宿主层 | `closures.mjs`（`checks/closures.mjs`，模块图，进基线） |
| D123 | 平台自己的目录之外点名平台的行数只减不增 | `platformNamePlaces.mjs`（`checks/platformNames.mjs`，读工作区，不进基线） |
| D201、D208–D211 | 点名文件的 import 规矩：core 不含 React 的三层不 import `react` / `framer-motion`；registry 只引用契约和纯规则；账户宿主不 import 组件；网格的首页和歌手视图不直接调数据 service；可注入的 core service 不自己装配 omni、store | `importPins.mjs`（`checks/importPins.mjs`，按说明符查，进基线） |
| D309 | 非默认 suite 的 `entry.ts` 只静态 import react，组件和 stage 都是 `React.lazy`；默认 suite 的静态导入限于清单 | `suiteEntries.mjs`（`checks/suiteEntries.mjs`，进基线） |
| D313 | store 之间的依赖只限登记过、写明原因的边（设置 store 经各样式的 tuning 文件够到的也算） | `storeEdges.mjs`（`checks/storeCoupling.mjs`，模块图，进基线） |
| D448 | `src/` 里交给 `t()` 的字面量键都在 zh-CN 里（自己给了 `defaultValue` 的不查） | `checks/i18nKeys.mjs`（读工作区，不进基线） |
| D311、D312 | 播放路径每次等待之后、写播放状态之前先在条件里问起播令牌；不用 playQueue 引用判断队列换没换 | `playbackTokens.mjs`（`stale-after-await`、restricted-apis） |
| D120、D121、D442 | `whole: true`、“已下架”、调试挂件只在登记的函数里给出 | `registeredSites.mjs` |
| D440、D441 | 高频回调里不无条件写状态；effect 里注册的东西要 cleanup | `hot-callback-state`、`effect-cleanup` |
| D443、D444 | 界面文字尽量走 i18n（D443 是 warning，不阻断；品牌名、产品名、单位在 `eslint.config.mjs` 的 allow 里，网址和“主机:端口”不算）；错误原文不直接进界面 | `ui-literal-text`、`error-text-in-ui` |
| D445、D508、D606、D607、D608、D609 | 只在登记的地方：按词分割器、localStorage、`(window as any).electron`、同步 IPC、系统加密判断、外链 | `restrictedApis.mjs`（含 #594 的明文例外） |
| D507 | 所有持久化的键登记在案，不改名不删 | `storageKeys.mjs`（主进程、平台会话）和 `src/services/settingsTransfer/settingDestinations.ts`（渲染进程，同一行写去向）（契约测试） |
| D509 | 每种歌曲资源缓存都有分表和清理分类 | 契约测试 |
| D510 | 以主进程为准的桌面偏好只经它的 store 写 | 契约测试 |
| D511 | 外观类 store 的每个持久化键写明去向：进配置码的哪个字段，或者不进和原因；配置码编码的字段和导入认的字段一致 | `src/services/settingsTransfer/settingDestinations.ts`（契约测试） |
| D512 | 外观短键只加不改 | `appearanceShortKeys.mjs`（契约测试） |
| D513 | Folium 稳定接口只加不改，新增要升 minor | `checks/foliumApi.mjs`（diff 检查） |
| D604 | 账号凭据只在登记的入口写 | `credentialWriters.mjs` |
| D605、D606 | 每个 IPC 通道登记信任级别、第一方通道校验来源；preload 和主进程的通道对得上 | `ipcChannels.mjs`（契约测试） |
| D605 | 带 preload 的窗口建好后过 `isolateFirstPartyWindow`（开不出别的窗口、导航不到应用以外的页面）；窗口不关 `contextIsolation`、不开 `nodeIntegration` | `preload-window-isolation`、`restrictedApis.mjs` |
| D610 | 重建主窗口带上播放交接快照 | `windowRebuild.mjs` |
| D611 | 不读别的应用的凭据 | `checks/foreignCredentials.mjs`（diff 检查） |
| D122 | 新平台在各处登记齐 | 契约测试 |

契约测试在 `test/unit/dedicatus/contracts/`，跑在 `npm run test:unit` 里，所以它们一开始就是阻断的（不受 report 模式影响）；都是按现状写的，现在全部通过。

已知查不到的：

- D114 的闭包从模块图上走。`folium.omni` 那条“连动态 import() 也到不了 omni”不走 `import.meta.glob` 的边（`globs: false`）：
  经 visualizer 的 registry 收集的样式 entry 走下去，machi 用到时才加载的那一块能走到 `omni.ts`。
- D123 数的是行、比的只是数，绕得过去的六种写法列在 `checks/platformNames.mjs` 文件头。
- D309 的 stage 判断按 `entry.ts` 的文本认两种写法（内联的 `React.lazy`，或同文件里一行声明的 const），别的写法会误报。
- D313 只认文件之间的 import：经参数、回调传进来的另一个 store 看不到。
- D448 只认第一个参数整个是带点的单引号字面量的 `t('a.b')`；模板串、拼接、变量里的键不查。

- ESLint 的登记类规则都不看注释；D605 的窗口部分按变量的引用找 `isolateFirstPartyWindow(变量)`：同一个变量先后装两个窗口、只隔离了一个看不出，隔离调用在走不到的分支里、`BrowserWindow` 换了名字（`const { BrowserWindow: Win } = …`）或经子类建窗口也看不出；`will-navigate` 只要求处理函数里对事件调了 `preventDefault()`，放行条件对不对不查；`contextIsolation` / `nodeIntegration` 经展开（`...prefs`）带进来的、键名是算出来的不查；D310 不数登记的函数里 `askForSong` / `showSong` 各有几处。
- 按函数名放行（D121、D442、D604）：登记一个函数，等于放行它里面（含匿名回调）的所有写法。`useCallback` / `useMemo` 包着的函数按变量名算。
- D121 把交给查询函数（`.includes`、`.has`、`isX(…)` 等）、比较、下标的 `'taken-down'` 当成读；交给别的函数的当成给出。
- D311 按源码顺序近似判断，不是真正的控制流分析。令牌直接交给被等待的函数（令牌本身或 `() => !overtaken()` 这样的判断函数）、再用 `if (!结果) return;` 判它交回的结果，算那一次 await 之后的复核（`const track = await resolve(…, stillWanted); if (!track) return;`）；令牌存进别的变量再判断（`const fresh = stillWanted(); if (!fresh) …`）不算复核；守卫写反了（`if (stillWanted()) return;`）也算复核。引用了令牌的函数整个算令牌，不管它多大。
- D440 只认 useState 的 setter、从 `use*Store` 取出来的 `set*`、store 的 `setState` / `getState().set*`；经 props 传进来的写入函数认不出。前面任何 `if (…) return;` 都算守卫，判空的提前返回也算。
- D442 只认字面的 `import.meta.env.DEV`，存进变量或用 `MODE`、`PROD` 判断的守卫认不出（会误报）。
- D605 “收 webContents 的判断函数”是测试里写死的名单；内联箭头写的 isTrusted 不核对。守卫工厂的本地包装（`const guarded = (…) => createSenderGuardedHandler(…)`）只认同一个文件里、直接交回工厂结果的。
- D507 主进程的键认 `store.get/set/delete/has` 和渲染进程的 `saveSettings(键, …)`；主进程里经变量传来的键名认不出。
- D441 只看 effect 自己的函数体（嵌套函数里的注册看不到），也不核对返回的函数是不是真的释放了。
- D444 不管经 `t('键', { error: … })` 插进翻译文案的原文。
- D608 只管“系统加密可不可用”的判断在哪里做，不管“app ready 之前不解密”。
- D611 是按词匹配的 diff 检查，只看新增的行。
- 挪动判定逐行比对：挪的时候每隔一行就改一行、或者只挪了一行长代码，这几行不算挪过来的，上面的旧违规会当成新写的报，`--adopt-moved` 也转不过去。
- `lint:fix-style` 靠 git 认改名：没 `git add` 的 `mv`、或者改动大到 git 认不出是改名的，新文件按全新的算，整个文件会被重排（CI 那边同样认不出）。先 `git mv` 再改。

ESLint 装在隔离环境里，钉住 TypeScript 6.0。原因是 typescript-eslint 要用 TypeScript 的编译器 API，而项目用的 TypeScript 7 没有提供。等 typescript-eslint 正式支持 TypeScript 7.1，就撤掉这个隔离环境。

不要用 symlink 把 `dev/dedicatus/lint/node_modules` 指到别的工作树共用：`npm run lint:install` 是 `npm ci --prefix`，会先清空这个目录，被指向的那份也跟着没了。

### 测试、形式化模型和规则文档（7xx）

这一组管的不是产品代码，而是“规矩本身放在哪、怎么写”。都只读工作区，不进基线：登记表是例外的唯一入口。

| 代码 | 规则 | 登记表 |
| --- | --- | --- |
| D701 | `test/unit` 下读文件内容（`readFileSync`、`readFile`、`createReadStream`、`?raw`）的测试要登记读的是什么：`data`（清单、语言表、夹具、生成物）、`execute`（取出来执行）、`contract`（登记表和源码对得上）。读源码文本断言“代码是这样写的”不在其中：那样的测试定住的是写法，行为没变也会红，行为变了未必红 | `testFileReads.mjs` |
| D702 | 登记的模块都有有界穷举模型，模型用 `explore()` 跑真的模块；`test/formal/` 下的模型都登记了 | `formalModels.mjs` |
| D703 | `AGENTS.md`、`CLAUDE.md`、`CONTRIBUTING.md`、本文件和各 skill 里反引号写的仓库路径、`npm run` 脚本都存在 | `ruleDocs.mjs`（例外写原因） |
| D704 | `AGENTS.md` 的 skill 索引和 `skills/` 目录一一对应；`SKILL.md` 的 `name` 等于目录名、有 `description` | 无 |

一条架构规矩想写成测试时，先看它属于哪一种，按这个顺序选：

1. “谁不许 import 谁”“某入口加载不到某类文件”：模块图规则（`rules.mjs`、`closures.mjs`、`importPins.mjs`）。
2. “某个 API / 写法只许在登记的地方出现”：ESLint 规则（`restrictedApis.mjs`、`registeredSites.mjs`）。
3. “某张登记表和源码对得上”：`test/unit/dedicatus/contracts/` 下的契约测试，失败信息带 D 码。
4. “动作的先后顺序会改变结果”（状态机、排队和调度、靠计数或令牌认“还是不是刚才那一次”的异步代码）：`test/formal/` 下的模型。
5. 其余的行为：普通单测，执行代码、断言结果。

形式化模型是有界穷举：`test/formal/explorer.ts` 从初始状态出发，把模型给的动作按所有顺序走到给定深度，每一步查不变式、相邻两步之间的性质和“放着不管最后会怎样”；状态相同的路径只走一次。它跑的是真模块（计时器、帧、存储用假的），不是另写的一份规格，所以查出来的就是代码的问题。跑法是 `npm run test:formal`，也在 `npm run test:unit` 里。模型要断言 `exhausted`（深度内走完了），否则只是抽样。

已知查不到的：D701 只认 `test/unit` 下直接写出的 `readFileSync(` 这类调用，改了名再调（`const { readFileSync: read } = fs`）的认不出；按文件登记，登记为 `data` 的测试里再加一条读源码的断言看不出来，靠审查；D702 只核对模型文件里出现了模块路径并调用了 `explore`，模型的不变式够不够靠审查对着 `invariants` 看；D703 只认反引号里以仓库顶层目录开头的写法，不查符号名。
## 旧账只减不增

- 已有的分层违规和循环依赖记在 [`baseline.json`](baseline.json)。已有的 ESLint 违规记在根目录的 `eslint-suppressions.json`，按“文件 × 规则”计数。
- 修好一条旧违规以后，要用 `--prune` 或 `lint:prune` 把它从记录里删掉，否则报 D002。
- 不要往基线和抑制文件里加条目。CI 会拿它们和目标分支比较，多出来的报 D001。下面两种情况有专门的命令，不算增加：
  - **挪文件**（git 能认出的改名）：跑 `--migrate-renames`，记录里的路径跟着换。
  - **拆文件**（把一部分代码搬进新文件，或者挪文件的同时改了很多）：跑 `--adopt-moved`。新文件里登记的条目要同时满足两个条件才算搬家：不超过落在挪过来的行上的违规数；同一条规则在别处减少了同样多。新写的代码照样要干净。
- 风格类规则（D430–D432）在本来就是旧风格的文件里不追究，等以后整个文件一起格式化。

## 和目标分支比

有比较基点时，只追究这次 PR 带来的问题。CI 上的比较基点是 PR 的目标分支，本机默认是 `origin/main`。还没 `git add` 的新文件（遵守 .gitignore，跳过二进制和 2 MB 以上的）也算这次新写的，整个文件都查。

比较基点上还没有 `baseline.json` 或 `eslint-suppressions.json` 时（多半是本机的 `origin/main` 太旧，先 `git fetch`），报一条 D004 warning，说明这次没查 D001，不悄悄跳过。

- 模块图检查：目标分支上本来就有的违规和环，不算这次的。
- ESLint：只检查这次改过的文件（没碰过的文件本来就不报，全仓跑只是白占内存；每个文件的结果和全仓跑一样），只报落在**新写的行**上的问题。挪过来的行（连续至少 2 行和别处删掉的行一样；单独一行配上的多半是巧合，不算）不算新写，所以拆文件时搬过去的旧违规不会被当成新问题。这次碰过的文件里多出来的其他问题，合成一条 notice，不阻断；它们可能是目标分支上已有的，也可能是别处的改动引起的。
  - hook 依赖（D407）报在依赖数组那一行，原因却常在 hook 里面（新用到的变量）：多出来的先算到“hook 里有新写的行”的那几条上，点名了新写的行上出现的变量的优先，最多算多出来的条数。
- 过期的基线和抑制条目（修好了但没 prune）：只追究这次碰过的文件。

目标分支上漏进去的问题，由目标分支自己的 CI 报出来。那次检查在 push 时运行，没有比较基点。

## 输出

- 每个问题一行，只写代码和位置。在 CI 上以注解的形式标在 PR 的 “Files changed” 里，job summary 最多列 30 行。**不发 PR 评论。**
- 给人看的输出把项目规则排在最前面，通用规则其次，风格再次，合成的 notice（“另有 N 条不在新写的行上”）最后。GitHub 注解和 job summary 还要合并：风格问题每个“文件 × 规则”合成一行，并提示 `npm run lint:fix-style`；同一文件同一条通用 ESLint 规则超过 3 处的也合成一行。GitHub 每个步骤只显示前 10 个注解，不合并的话一个缩进不对的新文件就能把真正要看的问题全挤掉。本机的文字输出只排序不合并（要看到每一处的行号）；`--json` 既不排序也不合并。
- `report` 模式下照常输出，但不让 CI 失败。`enforce` 模式下，有新的 error 级问题就会失败。默认模式写在 `codes.mjs` 的 `DEFAULT_MODE`。
- 工具自己出错（找不到比较基点、ESLint 没装或没跑完，比如被 OOM 杀掉）报 D004，退出码 2，不会显示成“通过”。只有 GitHub Actions 上的 report 模式例外（退出码 0、注解标红）：模块图检查在必需的 “Run unit tests” 任务里，工具自己的故障不挡 PR。
