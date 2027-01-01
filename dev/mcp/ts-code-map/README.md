# ts-code-map

把 TypeScript 的编译器能力包成命令行和 MCP 工具：按语义找符号、引用、调用链和模块依赖，不用全库 grep 和通读大文件。`docs/CODEMAP.md` 也由这里的 `codemap.mjs` 生成（`npm run codemap`）。

什么时候用它、什么时候用 rg，见 `skills/codebase-navigation/SKILL.md`。

## 用法

不用装新依赖：用的是仓库里已有的 `typescript@7`，它的原生二进制自带 LSP 模式。

```bash
node dev/mcp/ts-code-map/cli.mjs list                # 全部工具和各自的参数
node dev/mcp/ts-code-map/cli.mjs <tool> '<JSON>'
node dev/mcp/ts-code-map/cli.mjs doctor              # 环境检查：tsgo / git / rg 是否可用
node dev/mcp/ts-code-map/smoke.mjs                   # 跑全部工具，逐个报耗时和输出体积
```

工具的清单和 schema 以 `tools/` 下的文件和 `server.mjs` 的 `TOOLS` 为准。作为 MCP server 挂载用 `server.mjs`。

- 工具行为异常时先跑 `doctor`，它会说是环境问题还是代码问题。
- 已经知道接下来要问哪几个问题时，用一次 `batch` 问完：贵的是每次工具调用的往返，不是服务端的计算。

## 环境依赖

只有 tsgo 是硬依赖，其余缺了会降级：

| 缺什么 | 后果 |
| --- | --- |
| tsgo 二进制 | 所有工具不可用，先 `npm install` |
| `git` | `change_context` 不可用；其余工具改为扫文件系统（会多收一些未跟踪文件） |
| `rg` | `search` 的全文兜底改用纯 JS 扫描，慢一些 |

## 已知限制

- `references` 分三段报：语义引用（精确）、同名的其他声明、仅文本命中（要人工确认）。对象展开（`...typography`）和局部别名会切断语义引用，所以功能面的完整性靠后两段补；文件列表不截断，截断只作用于每组的代码行。
- `references` 的 write / read 判定来自 LSP，准确；type 判定是行级正则，只认无歧义的标记（`<`、`extends`、`as` 等），宁可漏判成 read。引用文件超过 25 个时，靠后的文件不做 write 判定，归入 read，输出里会提示。
- `impact` 和 `change_context` 给的是传递闭包的上界，会高估影响面，输出里标明 depth 和截断情况。
- 模块图只收 git 跟踪的源文件。`.css`、`.png`、`.json` 这类资源 import 不进图。
- 读 import 只切词、不建语法树：`/` 是除号还是正则按前一个词猜（`)`、`]`、`}` 后面一律当除号）；JSX 文本按普通代码切词，落单的引号只影响到行尾，落单的反引号会一直吞到下一个反引号。
- 类型位置的 `import()` 靠前后的词认：前一个词是 `typeof`，或 `import('./x')` 后面接 `.名字` 而不是调用，就和 `import type` 一样算仅类型；带 options 的 `import('./x', {...}).T` 认不出，按动态 import 算。测试里经 `vi.mock` / `vi.importActual` 的字符串加载的模块不算 import。
- 运行时按字符串拼出来的注册关系还原不了（`import.meta.glob` 已展开）。
- `callees` 默认略过 `node_modules/` 和 `.d.ts` 里的条目，略过的数量在输出末尾说明。模块顶层的调用显示成 `<模块顶层> 文件名`。
- 只覆盖 TS/TSX/JS（`allowJs: true`，`electron/*.cjs` 也在内）。`.md`、`.json`、shader 字符串查不到，用 rg。

## 文件同步

工具访问文件前比对 mtime，变了就整篇重推给 tsgo，边查边改不会拿到过期结果。同时打开的文档超过 40 个时按 LRU 关闭最旧的。

## 改这个工具时要知道的

LSP 一侧：

1. **服务端会反过来请求客户端。** `initialized` 之后 tsgo 会发 `workspace/configuration` 和 `client/registerCapability`，不应答它就一直等，之后所有请求挂起。见 `lsp/client.mjs` 的 `#dispatch`。
2. **`workspace/symbol` 在没有任何 `didOpen` 之前恒返回 `[]`。** 必须先推一个种子文件把 project 拉起来（用 `src/types.ts`，不用 `App.tsx`：后者把全量加载压在第一次调用上）。
3. **`start()` 和 `ensureOpen()` 会自锁。** `#boot` 推种子文件时不能走 `ensureOpen`（它会 `await start()`，而当时正在 `start()` 里），所以有一个不 await 的 `#syncDoc`。
4. **`documentSymbol` 把 import 说明符当成 Variable 符号返回。** `resolve.mjs` 的 `importLineSet` 负责滤掉，支持跨行 import。
5. **SymbolKind 对 TS 写法很粗糙。** `const f = () => {}` 报成 var，类型别名报成 class；`format.mjs` 的 `refineKind` 读声明行来纠正。
6. **函数的 `children` 是解构出来的参数，不是成员。** 只有 class / interface / enum 这类容器才展开 children。
7. **tsgo 捕获 SIGTERM，光 `child.kill()` 杀不掉它**，会留下孤儿进程。`dispose()` 先按协议发 `exit` 再 SIGKILL 兜底，每条退出路径（SIGTERM / SIGINT / SIGHUP / stdin 关闭 / `process.exit`）都挂了 handler。验证：跑完 `smoke.mjs` 后 `pgrep -f "lib/ts[c] --lsp"` 应为空。

模块图一侧（`graph/`）：

1. **`import type` 和值导入分开。** 一对文件之间全是 `import type`（或类型位置的 `import('./x').T`、`typeof import('./x')`）才算纯类型边；只要还有一条值导入（含动态 `import()`、glob），就是运行时依赖。分层检查依赖这个区分。
2. **`git diff` 一律加 `--no-prefix`。** 开了 `diff.mnemonicPrefix` 的仓库前缀是 `w/` 而不是 `b/`，写死剥 `b/` 会得到错的路径。
3. **import 按词读，不用逐行正则。** `graph/specifiers.mjs` 先切词再读语句：多行 import、只为副作用的 `import './x'` 都要进图，注释、字符串、模板串里的「import」不算。切词是自己写的，因为生成 CODEMAP 的 workflow 不装依赖，生成器只能用 Node 内置模块。
