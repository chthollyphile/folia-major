---
name: frontend-runtime-guardrails
description: Use when adding, refactoring, or reviewing frontend runtime behavior in this repository, especially visualizers, lyrics animation, Framer Motion usage, useMotionValueEvent, requestAnimationFrame, ResizeObserver, high CPU reports, jank, per-character or per-frame animation, React state update frequency, and performance-sensitive UI paths.
---

# Frontend Runtime Guardrails

用于歌词 visualizer、全屏播放、预览面板和动画密集的组件：分清「离散 UI 状态」和「逐帧运动数据」，前者进 React state，后者不进。

## React State

高频路径指这些回调：

- `useMotionValueEvent(currentTime, 'change', ...)`
- `requestAnimationFrame`
- `ResizeObserver`
- audio analyser / 播放轮询
- pointer move / scroll / resize

规则：

- 连续变化的值不进 React state、store 或 reducer：当前精确时间（`currentTime.get()`、`audio.currentTime`、RAF 时间戳、MotionValue 的每次变化）、每帧的 `scale` / `opacity` / `transform` / 坐标、逐字符强度数组。它们由 `MotionValue` / `useTransform`、CSS 或 Framer Motion 动画、canvas draw loop，或 `useRef` 加直接写 DOM 来驱动。
- 只有离散变化可以进 state：当前行、播放状态、可见段落、`waiting | active | passed` 这类阶段。
- 在高频回调里更新 state，至少满足一条：先比较新旧值、值没变就不更新；限流到明确的低频节奏；只在可见、active、mounted 且确实变化时更新。更新的是少量稳定标量，不是按字、按词、按像素展开的数组或对象。
- 不让每个字符、每个词各自订阅同一个 MotionValue；不可见或 inactive 的元素不继续更新。
- 高频回调里无条件写 state、注册了不清理，ESLint 会报（D440、D441）；上面其余几条要自己判断。

## Visualizer Patterns

写新模式前先看一个做法相近的现有模式：

- `classic` / `partita`：每个词只持有 `waiting | active | passed`，状态变化时才 `setState`。
- `cappella`：字符数量和时间戳进 state，setter 做相等保护。
- `cadenza` / `fume`：重动画用 refs、缓存、canvas、DOM overlay 和 RAF draw loop。
- `claddagh`：`buildLineGraphemeTimeline` 保留逐字时间，`pretext` 测字符间距，在 `useLayoutEffect` 里直接写有限几条 ring line 的 DOM 样式；中心线的音频响应由独立 RAF 驱动。只渲染中心行附近的有限几行，字符测量走有界缓存。
- `diorama`：React Three Fiber 场景负责粒子、相机和光栅化文字，每帧的场景数据不提升到 React state。
- `pendolo`：`PendoloClockworkCanvas`、timeline 和 bounded text layout 负责连续动画；React 只保留 tuning 与离散的歌词切换。
- `sonnet`：`VisualizerSonnet` 是 React 外壳，`createSonnetPixiRuntime` 是 Pixi director；卸载时销毁 Pixi runtime、纹理池和 RAF。
- `VisPlayground`：预览时间推进 MotionValue，派生到 React state 的只有当前行这类低频状态。

共享运行时边界是 `VisualizerRenderer.tsx` -> `runtime.ts` / `registry.tsx` / `VisualizerShell.tsx`，App、ThemePark、VisPlayground 和 OBS source 共用它。新模式沿 `entry.tsx` 接入 registry，不在各宿主复制渲染分支。加一个模式的完整步骤见 `src/components/visualizer/README.md` 的“加一个歌词动画样式”。

### 字重

歌词和字幕的字重一律用 `src/utils/fontStacks.ts` 的 `resolveThemeFontWeight(theme, modeFallback)`。模式的设计字重只作 fallback，不用 `font-bold`、`font-medium`、固定的内联 `fontWeight` 或字体规格里的硬编码数字盖掉用户设置。DOM、Canvas、pretext 和光栅化用同一个结果；测量规格、memo 依赖和布局缓存键也要包含它。

## 歌词输入契约

renderer 拿到的是整理好的 `LyricData` / `Line` / `Word`，不处理 `.lrc`、`.vtt`、`yrc`、`qrc`，也不做格式识别、翻译对齐、纯音乐判断（解析在 `src/utils/lyrics/parserCore.ts`）。显示文本、布局单元和 `Line.words` 的时序是三层数据，不在 visualizer 里临时猜它们的对应关系。

- `currentLineIndex` 可能是 `-1`，`lines[currentLineIndex]` 可能不存在。
- `translation` 已按行对齐，可能为空；底部字幕和下一句提示交给共享 overlay。
- `fullText` 用于整句布局，不保证等于 `words.map(word => word.text).join('')`：空格、标点和显示文本可能对不齐。
- `words` 的粒度随来源变：标点常是独立的 `Word`，拉丁文本可能整词一个 `Word`。字母级动画在 renderer 内按 `word.text` 再拆。
- 英文 contraction 和 sticky 标点用 `buildPostLyricLayoutUnits` / `buildDisplayWordsFromLayoutUnits`，不手写拼接规则。

`renderHints`：

- `line.endTime` 是安全边界：到这里之前歌词主体必须已经展示完，要退场的模式也应能在这里完成或被截断。
- `renderHints.renderEndTime` 只是尾迹、残影、退场特效可能多出来的时间，不保证可用：多数情况下一句开始时就直接切走。核心 reveal 和排版进入不能依赖它。
- 要清理尾迹或判断「最晚还能留多久」时才用 `getLineRenderEndTime(line)`。

把 segment 或 layout unit 映射回 words 时，用分割函数返回的 `startOffset` / `endOffset`，或按前序 segment 累加游标，对到原始 `Line.words` 的字符范围；不用字符串搜索推断（重复文本会对错）。任何歌词分割都要保证：

- `segments.map(s => s.text).join('') === fullText`，空格、标点、CJK grapheme 不丢；
- 重复片段不复用错误的时间；
- 词级 timing 仍来自 parser。

重复词、CJK、标点、多空格和长句要有单测。

## 布局与测量

- `ResizeObserver` 里只在尺寸真的变了时 `setState`。
- 长文本测量和 `Intl.Segmenter` 的结果不在 render 里反复重算。
- 布局缓存的 key 要包含影响布局的主题、字体（含最终字重）、尺寸、tuning 和歌词内容；缓存要有失效条件。
- RAF、timeout、observer 在 effect cleanup 里释放；旧的 DOM / canvas 节点要清理。

## 代码放哪

- 一个模式的全部代码（entry、tuning、设置面板、渲染器、layout、只给它用的纯函数）放 `src/components/visualizer/<mode>/`；背景放 `backgrounds/<name>/`。当前有哪些模式看 `src/types/visualizerModes.ts` 的 `BUILTIN_VISUALIZER_MODES` 和 `BUILTIN_VISUALIZER_BACKGROUND_MODES`。
- 分词、layout、时序映射的纯函数：只给一个模式用的放那个模式的目录，两个以上模式用到才放 `src/utils/lyrics/*`。
- visualizer 的共享逻辑放 `src/components/visualizer/` 的 runtime、registry、shell 或相邻文件。
- 模式的主文件不继续变大，按 `file-modularization` 在模式目录里拆。

## 验证

- 纯歌词分割、时序映射、layout util：跑相关 Vitest 单测。断言不能比需求宽：放宽断言换来的通过不算验证。
- visualizer 交互、样式、截图回归：按 `testing-strategy` 判断要不要跑 Playwright UI。
- CPU、jank、逐帧动画：说明每秒大约几次 React 更新、更新走哪条路径，并用浏览器 Performance 或 Electron 实测确认；单测证明不了这一类。
