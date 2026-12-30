---
name: testing-strategy
description: Use when deciding whether a change needs a new test, which kind (unit test, formal model, Dedicatus rule, browser component test), how to validate a change, or whether a failing test was broken by your change.
---

# Testing Strategy

什么样的测试该写、不该写，规则在 `AGENTS.md` 的“测试”和“形式化检查”。这里是怎么选和怎么跑。

## 写哪一种

| 要保证的是 | 写成 |
| --- | --- |
| 具体输入得到具体输出（分支规则、换算、存下来的数据） | Vitest 单测，`test/unit/<区域>/` |
| 修好的毛病复发时没人会马上看到 | 一个能抓住它的单测 |
| 动作先后不同结果不同（状态机、调度、令牌、并发的异步） | 形式化模型，`test/formal/`，登记在 `dev/dedicatus/formalModels.mjs` |
| “这里不许引用那里”“这种写法只能在某处” | Dedicatus 规则，不是测试 |
| “每个 X 都登记在表里” | 登记表加契约测试，`test/unit/dedicatus/contracts/` |
| 只在真浏览器里出现的毛病（层叠与命中、Tailwind 类名语法、StrictMode 双调用、props 晚到的中间态） | Playwright component test，`test/component/` |
| 靠看来判断的（布局、动效、时间感） | 不加测试，交给维护者看；截图测试只在维护者要求时加 |

一个测试失败，先当作是你的改动弄坏的。在你改动之前的那个提交上跑一次：那里也失败，才说明不是你弄的，在交接里写一句。

## 怎么验证

- 已经有热加载的开发服务器在跑（`vite`、`npm run dev`、`npm run dev:electron`、`vercel dev`）时，读它的报错和浏览器里的反馈，不另跑 `npm run build`，也不再起第二个。
- 逻辑改动：`npm run test:unit:changed` 比较 origin/main 的合并基点和当前工作区，包含未跟踪文件。用 `npm run test:unit:changed -- HEAD --dry-run` 预览未提交改动的清单。只验证指定文件用 `npm run test:unit -- <路径>`。
- PR 与本地共用 `dev/testing/selectTests.mjs`。模块图无法识别所有运行时拼接的路径。改到这类依赖时用 `npm run test:unit` 全量验证。
- 形式化模型：日常改动跑 `npm run test:formal:changed`，改了共用部分跑全量 `npm run test:formal`；PR 按影响范围选测，main 跑全量。
- 界面回归：`npm run test:ui`（整页和组件两种都跑）；基线在 `test/ui/*.spec.ts-snapshots/`，`test-results/` 是临时产物不提交。
- Electron、打包、发布流程：先读 workflow、脚本和日志；只有问题只在打包阶段出现或任务明确要求时才跑对应的构建。主进程和 IPC 的改动按 `run-desktop` 在真桌面版里看。
- 只改文档：核对提到的路径和命令（`npm run dedicatus` 的 D703 会查规则文档）。
- 同步相关的测试 mock 本地存储、IndexedDB 和远端 client，不连真实的同步服务。

## 浏览器里的开发捷径

只在开发构建里有（`src/dev/devLaunchFlags.ts`），可以一起用，如 `http://localhost:3000/?skipStartup&mockSong`：

- `?skipStartup`：不弹更新说明、界面选择、思索引导；不写 localStorage，去掉参数就恢复。
- `?mockSong`（或 `await window.__foliaDev.playMockSong()`）：一段合成音频加逐字歌词和封面，写进 OPFS 后按本地文件夹导入再播放，走真实的本地播放和歌词链路，不需要网络和登录。浏览器拦自动播放时点一下播放键。
- `?mockLibrary`（或 `await window.__foliaDev.loadMockLibrary()`）：一套多歌手多专辑的短曲入队，用来测队列、打乱和随机播放。

## Component test

用 `@playwright/test` 内置的 `mount` fixture，`dev-probe.html` 是它的 gallery 页。

- 用例：`test/component/*.spec.ts`，从 `./fixtures` 取 `test` / `expect`；`const component = await mount('<探针 id>')` 返回 `#root` 的 Locator。参考 `test/component/trackTitleNavigator.spec.ts`。
- 探针：`dev/probes/*.probe.tsx`，默认导出 `ProbeDefinition` 即自动注册。探针页开着 `React.StrictMode`，用真实的 vite 和 Tailwind，不加载首页数据和背景。
- 命令：`npm run test:component`；人工调试 `npm run dev:probe`，`?probe=<id>` 挂单个组件。
- 探针里要复刻真实环境的异步时序（例如切歌的 props 晚几帧到），否则中间态的毛病复现不出来。
- `mount(id, props)` 的 props 要跨页面序列化：`motionValue`、组件、回调都过不去。复杂场景把 props 写死在探针里；组件要回调时，探针自己持有状态、把结果记进一个隐藏表单，用例断言那个值。
- 改 localStorage 走 `page.addInitScript`，并排在 `fixtures` 的种子脚本之后：store 在模块 import 时就读 localStorage，种子脚本会先清空。`page.reload()` 不会重新挂载探针，要重挂就再 `mount()` 一次。
