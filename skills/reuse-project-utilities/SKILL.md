---
name: reuse-project-utilities
description: Use before writing a new utility function, hand-rolling something a library might cover, or reviewing code that may duplicate existing helpers in this repository - text measurement and layout, lyrics timing and segmentation, visualizer runtime, font and color helpers, dialogs, outside links and clipboard, list virtualization, playback identity, service access.
---

# Reuse Project Utilities

写新工具函数之前，先用 rg 在同一个领域里找现成的；项目已装的库能做的事不手写低配版。

- 现成的 helper 不够用：扩展它的参数或返回值（保持现有调用兼容、补单测），不另起一个名字相近的 `formatXxx` / `parseXxx` / `measureXxx` / `mixXxx`。
- 只有职责确实不同、扩展会让原 helper 变乱时才新建。

## 先看哪里

每个文件导出什么，读文件本身；这里只说哪类事去哪找。

| 要做的事 | 去处 |
| --- | --- |
| 文字测量、换行、排版 | `@chenglou/pretext`（见下面“文字测量”） |
| visualizer 的当前行、上一行、下一行、预热窗口 | `src/components/visualizer/runtime.ts`（`useVisualizerRuntime` 等）。不重写扫描逻辑 |
| 一行歌词视觉上何时结束、短行的快速 reveal | `src/utils/lyrics/renderHints.ts`。不直接假设 `line.endTime` 就是渲染结束时间 |
| CJK 语义分组、sticky 标点、英文 contraction | `src/utils/lyrics/cjkSemanticLayout.ts` 的 layout units |
| 按词分词 | `src/utils/lyrics/wordSegmentation.ts`（见下面“按词分词”） |
| 逐字、逐 grapheme 的时间 | `src/utils/lyrics/graphemeTiming.ts`。不用字符串搜索猜重复词、空格、标点的时间范围 |
| 字体栈、字重 | `src/utils/fontStacks.ts`；自定义字体 `src/services/customLyricsFont.ts`。CSS `fontFamily`、canvas `font`、pretext `fontSpec` 都从这里取；字重规则见 `frontend-runtime-guardrails` |
| 颜色混合、加 alpha | `src/utils/colorMix.ts` 的 `colorWithAlpha`、`mixColors`。不重写 hex / rgb 解析 |
| 主题、封面取色、缓存 | `src/hooks/themeControllerState.ts`、`src/utils/colorExtractor.ts`、`src/services/themeCache.ts`、`src/services/coverCache.ts` |
| 弹窗 | `src/components/shared/Sheet.tsx`（见下面“弹窗”） |
| 长列表 | `react-window` 的 `List`、`useListRef`。队列、字体列表、大量歌曲不用普通 `.map()` 渲染 |
| 动画 | `framer-motion`；高频路径见 `frontend-runtime-guardrails` |
| 到应用外面打开一个地址 | `openOutsideLink`（`src/utils/system/outsideLink.ts`）。不自己写 `window.electron?.openExternalUrl` 或 `window.open` |
| 把文字放上剪贴板 | `copyText`（`src/utils/system/clipboard.ts`）。不直接写 `navigator.clipboard`；成功和失败的提示调用方自己管 |
| 把抛出的错拆成字段或一句话 | `errorFields` / `errorMessage`（`src/utils/errorText.ts`）。打日志能直接交 Error 本身就直接交 |
| 这是不是 Mac / Windows | `src/utils/platform.ts` |
| 播放队列、播放结构适配 | `src/services/playbackAdapters.ts`、`src/utils/appPlaybackHelpers.ts` |
| 两首歌是不是同一首、去重 | `src/utils/appPlaybackGuards.ts`（带 `sourceRef` / `providerId`，不只比 `song.id`） |
| 在线歌曲的一切 | `src/services/onlineMusic/omni.ts`，见 `online-song-omni-routing` |
| Navidrome / 本地音乐 | `src/services/navidromeService.ts`、`src/services/localMusicService.ts`；本地库索引 `src/utils/localLibraryIndex.ts` |
| IndexedDB、队列预取 | `src/services/db.ts`、`src/services/prefetchService.ts` |
| 同步服务 | `src/services/sync/*`（动作经 `syncCoordinator.ts`）。不直接对同步服务发 fetch，不直接读写主题同步 registry |
| Stage / OBS / PlayerCap 的数据转换 | `src/utils/appStageHelpers.ts`、`src/utils/stagePlayerSnapshot.ts`、`src/utils/obs*.ts`、`src/utils/playerCap*.ts` |
| app 级的 props、导航和动作组装 | `src/components/app/*/build*.ts`、`create*.ts`。不在 `App.tsx` 再抄一套映射 |
| 设置、命令面板 | 见 `settings-feature-integration` |

新数据流放哪，见 `file-modularization`。

## 文字测量

```ts
import { prepareWithSegments, layoutWithLines } from '@chenglou/pretext';

const prepared = prepareWithSegments(text, fontSpec);
const layout = layoutWithLines(prepared, maxWidth, lineHeightPx);
```

`text.length * fontSize` 只能当 fallback，不当主测量逻辑。

### 测量必须和真实渲染结构一致

`prepareWithSegments(fullText, fontSpec)` 把整行当成一个可以任意断开的字符串，只有 DOM 里这行也是普通 inline 文本流时才成立。

渲染时把每个词包成 `display: inline-block`（逐字扫光、逐词上色、chip 都会这样）时，它是原子行内盒，内部不断行，浏览器只能在 token 之间断。中日文词间没有空格，pretext 会在任意字之间断，行数会少算一两行，预留高度不够，多出来的行压到下一个区块。这时用 rich-inline，把原子 token 标成 `break: 'never'`：

```ts
import { measureRichInlineStats, prepareRichInline, type RichInlineItem } from '@chenglou/pretext/rich-inline';

const items: RichInlineItem[] = tokens.map(token => ({
    text: token.text,
    font: fontSpec,
    break: token.timed ? 'never' : 'normal',   // 'never' == inline-block 原子盒
}));
const { lineCount } = measureRichInlineStats(prepareRichInline(items), maxWidthPx);
```

参考实现：`measureLyricLineStats`（`src/components/visualizer/monet/monetLyricsModel.ts`）。

其它要对齐的地方：

- **`whiteSpace`**：`prepare()` / `prepareWithSegments()` 默认按 `white-space: normal`。DOM 上写了 `whitespace-pre-wrap` 就传 `{ whiteSpace: 'pre-wrap' }`，否则连续空格被折叠，行数少算。
- **`letterSpacing` / `wordBreak`**：CSS 上有 `letter-spacing`、`word-break: keep-all` 时同样作为 options 传进去。
- **零宽字符挡不住断行**：U+2060、U+FEFF 宽度为 0，断点照旧。要原子性就用 rich-inline 的 `break: 'never'`。
- **超宽 token 仍不准**：token 自然宽度超过列宽时，浏览器对 `inline-block` 是溢出而不是内部换行，rich-inline 没有建模。这种情形不靠测量值，改用内容自撑高度。
- **`system-ui` 不可靠**：pretext 不保证对 `system-ui` 的精度，字体栈里优先落到具名字体。
- **单测要 mock 子路径**：`vi.mock('@chenglou/pretext')` 不覆盖 `@chenglou/pretext/rich-inline`，两个都要 mock，否则 node 环境抛 `Text measurement requires OffscreenCanvas or a DOM canvas context.`。

## 按词分词

歌词按词分词只有一个入口 `src/utils/lyrics/wordSegmentation.ts`：`segmentLyricWords(line)`（有用户保存的精细分词就用它，否则 `Intl.Segmenter`）、没有 `Line` 时的 `segmentTextWords(text)`。

不在别处写 `new Intl.Segmenter(..., { granularity: 'word' })`：用户保存的精细分词（命令 `lyric-segmentation`）只有经过这个入口才生效。`granularity: 'grapheme'` 不在此列，走 `graphemeTiming.ts`。

新的按词排版的 visualizer 在 `entry.tsx` 上标 `usesWordSegmentation: true`，面板快捷按钮和命令的可用性读这个字段。

## 颜色

组件颜色从当前 `Theme` / `DualTheme` 派生（`theme.backgroundColor`、`primaryColor`、`accentColor`、`secondaryColor`），不把只适合一种明暗背景的固定 hex / rgba 写死成主色；alpha、shadow、gradient 也从主题色用 `colorWithAlpha` / `mixColors` 生成。明暗两套都要有可读的对比。

## 弹窗

弹窗的外框只有 `src/components/shared/Sheet.tsx`。Esc 只关最上面一层、焦点进出、明暗主题和动效都在外框里，新弹窗不自己写遮罩和键盘监听。

- 一句话加两个按钮的确认：`ConfirmDialog`；会删除或覆盖东西的传 `confirmVariant="danger"`。
- 异步流程中间要问一句：`useConfirmDialog`（`await ask(...)` 得到 true / false）。
- 带标题、说明和自己内容的弹窗：`ThemedDialog`，底部按钮用 `SheetButton`。
- 不用浏览器自带的 `confirm()` / `alert()` / `prompt()`；只是告知结果用 `setStatusMessage`。

## 验证

- 纯工具、歌词、颜色、字体：补或跑相关 Vitest 单测。
- service 改动：照现有 service 单测或相邻的 mock 写法，不打真实的外部服务。
