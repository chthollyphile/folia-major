---
name: codebase-navigation
description: Use when you need to locate code in this repository - unfamiliar areas, a feature described without a file path, checking who uses something, or a name you found looks old. Gives the three-layer order (generated code map, then rg, then the ts-code-map cli as fallback), says when rg is not enough, and lists the boundaries a change must respect once located.
---

# Codebase Navigation

**先读 `docs/CODEMAP.md`，再用 rg，最后才用 cli。**

这份 skill 不维护路径表。`docs/CODEMAP.md` 由 `npm run codemap` 从编译器和模块图生成，main 上由 workflow 自动重生成；PR 不校验它，不用手动同步。

## 三层，按成本从低到高

**1. 结构性问题读 `docs/CODEMAP.md`。** 有哪些区域、入口在哪、哪些是枢纽模块、某个 registry 当前有哪些成员、哪里违反分层边界。

**2. 符号级问题默认用 rg。** 它还覆盖 `.md`、`.json`、CSS、shader 这些 LSP 看不到的地方。

**3. rg 拿不准时才升级到 cli。**

```
node dev/mcp/ts-code-map/cli.mjs <tool> '<JSON>'
node dev/mcp/ts-code-map/cli.mjs list      # 全部工具和用法
node dev/mcp/ts-code-map/cli.mjs doctor    # 环境自检
```

同一套能力也能作为 MCP server 挂载（`dev/mcp/ts-code-map/server.mjs`），默认不加载：工具 schema 会常驻每个会话的上下文。

## 什么时候该从 rg 升级到 cli

| 情况 | 用 | 原因 |
| --- | --- | --- |
| 同名符号太多，分不清哪个是定义 | `references` | rg 区分不了声明、引用、字符串和注释；cli 会列出候选声明让你用 `file`/`line` 限定 |
| 要确认「所有用到的地方都改到了」 | `references` | rg 证明不了完备性；cli 给出语义引用、同名声明、仅文本命中三段，可信度分开标注 |
| 这个引用是读还是写 | `references` | rg 分不出 |
| 谁调用了这个函数，往上追几层 | `callers` / `callees` | rg 做不到调用链 |
| 改这里会波及多大范围 | `impact` | 需要模块依赖图 |
| 想知道大文件里有什么，又不想读全文 | `file_outline` | 只输出提纲 |
| 要签名、类型、JSDoc | `inspect_symbol` | rg 只能看到文本 |

同一个概念常在多处各自声明（例如 `lyricsFontScale` 在 store、OBS 配置类型、编解码、每个 visualizer 模式里各有一份）。这时 `references` 的第一个结果是按分层角色猜的，不一定是你要的：看它列出的候选声明。

## Boundaries

定位之后，改动要落在正确的地方。依赖方向由 Dedicatus 按路径检查（`dev/dedicatus/rules.mjs` 的 `BOUNDARY_RULES`，现有违规列在 `docs/CODEMAP.md` 的“分层边界违规”）；下面只写检查之外要判断的事。

- 新代码按功能放，旧代码留在它所在的地方：见 `skills/file-modularization/SKILL.md`。
- `utils` 是叶子层，不能读 store。要读实时状态才能得出结果的「收集器」放 `services`（例如 `src/services/obs/` 里的 OBS 导出），纯编解码留在 `utils`。
- 普通在线歌曲调用走 `omni`（D110）；见 `skills/online-song-omni-routing/SKILL.md`。
- Visualizer 消费已解析的 `LyricData` / `Line` / `Word`；格式解析留在 `src/utils/lyrics` 和 workers 里（D113）。
- Visualizer 模式和背景由 registry 从各自目录的 `entry.tsx` 自动发现，不在 `App.tsx` 里加 switch。entry 里的 renderer 必须包成 `React.lazy`：registry 用 eager glob 发现 entry，静态 import renderer 会把全部样式的 renderer 和 three.js 带进任何碰 visualizer 设置的模块。
- 只是校验「某字符串是不是合法模式」时用 `src/types/visualizerModes.ts` 的 `isBuiltinVisualizerMode` / `isBuiltinVisualizerBackgroundMode`，不 import registry；要认 mod 投稿的模式时才用 registry 的 `hasVisualizerMode`。
- 资料库（`src/library/`）分 headless core、UI suite、宿主 `app/` 和 `registry.ts`，层由文件名后缀决定，判断在 `dev/mcp/ts-code-map/libraryLayers.mjs` 一处，import 规则是 D201–D211，suite 入口的 lazy 是 D309。接口、各 suite 的分工和加一套 suite 的步骤见 `docs/library-suites.md`。检查查不出的几条：
  - suite 不读账户 store（数据来自账户 controller），不直连 Omni 的扫码和登出；登录一律调 `openLoginWindow`。
  - 设置 UI 不能 import suite，所以 suite 专属的偏好放 app 层 store（例如 `useLibraryWallLookStore`），由 suite 读它。
  - bravais 是 **stage 画、surface 投影**：新的墙面行为放 stage 一侧，新的数据投影放 surface 一侧；stage 不直接调 controller。
  - 开发验证用的 tui suite 只在 `import.meta.env.DEV` 且 `VITE_LIBRARY_TUI=true` 时启用（测试配置自动开启）。
- `src/components/wall/` 是与内容无关的墙面引擎，Lattice 与 bravais 共用。它不依赖 `src/components/app/**` 与 `src/library/**`（`dev/dedicatus/importPins.mjs`）；要动应用的动作经 `wallToolsHost` 上下文由 App 注入。新几何写成不 import React 的纯函数放这里；bravais 专属的透光、底板和 Lattice 的队列模型、键盘焦点不放这里。CSS 类名与变量是 `.lattice-*` / `--lattice-*`，bravais 的 DOM 也用它们，测试选择器依赖这些名字，不要改名。
- `App.tsx` 已经很大：新行为放进相邻的 `components/app/*`、hooks、stores、services，见 `skills/file-modularization/SKILL.md`。

## 这些名字已经不是当前入口

需求或旧文档里出现下面的名字时，换成右边的再搜：

- `LocalMusicView`、`local/LocalPlaylistView`、旧的 `components/Home.tsx` → 本地库和 Navidrome 的首页面是 `LocalGrid3DView`、`NavidromeGrid3DView`，首页入口在 `components/app/home/*`。
- `components/app/views/*`、`SearchResultsOverlay` → `SearchWorkspace`（`components/app/search/`）。
- `src/services/onlineMusic/<平台>/`、`electron/<平台>/` → 各平台的音源模组 `sources/<id>/`（`core/`、`client/`、`main/`）。旧目录可能还以未追踪的空目录留在工作树里。
- `useSettingsUiStore` → 不是改名：设置弹窗的 UI 状态在 `useSettingsModalStore`，设置值按领域拆在各个 `use*SettingsStore`。
- `buildCommandPaletteContext` → `useCommandPaletteContext`。
- `components/app/lattice/` 下的 `layout`、`blockTemplates`、`blockReflows`、`wallNavigation`、`useWallCameraPan`、`useWallPointerPan`、`LatticeTitle`、`useLatticePosterArtwork` → `src/components/wall/`（后两个现在叫 `WallTitle`、`useWallPosterArtwork`）。`useWallKeyboardFocus` 名字带 Wall，但和队列模型耦合，仍在 Lattice 目录。
- bravais 透光的「纱层」「遮罩」（`bravaisPlateMask`、`useBravaisPlate`、`useBravaisLivePlate`）→ 按块的内联 SVG 底板 `BravaisBlockPlates`、`useBravaisBlockPlates`、`bravaisBlockPlate`。

发现文档里有死路径，直接改掉。

## 并行 worktree

同一个仓库常有几个并行的 worktree（`folia-*` 兄弟目录，各自一个分支）。

- 定位只看当前 worktree：rg、CODEMAP 和 cli 都按当前工作目录算。
- 分支里的 `docs/CODEMAP.md` 可能落后于代码。结构性问题拿不准时本地跑 `npm run codemap` 看一眼；这时 `npm run codemap:check` 报不一致是预期的，只核对违规清单有没有新增。
- 新 worktree 用 `npm ci --ignore-scripts` 装自己的 `node_modules`，不要 junction 或链接主检出的 `node_modules`。
- Playwright 固定用 4173 端口并复用已有服务器，两个 worktree 同时跑要换端口。

## Validation

改代码前先读 `skills/testing-strategy/SKILL.md` 选最小验证方式。纯文档改动时，用 rg 把提到的路径和符号核一遍。
