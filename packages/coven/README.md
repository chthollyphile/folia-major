# Coven

半自动的代码库维护编排。维护者本机的 Claude Code session 当监控者，按 [`skill/SKILL.md`](skill/SKILL.md) 操作，调用这里的确定性脚本：

- 把一批待处理的条目（检查器的基线、lint 抑制……）认领下来；
- 交给只读的 planner 写契约，维护者批准；
- 派 generator 在各自的 worktree 里实现；
- 每一轮新开 evaluator 评审；
- 开只指向本次集成分支的 PR。

写 GitHub 只走脚本，关口由脚本把着，LLM 绕不过去。

这个包不知道自己装在哪个项目里：项目的东西（工作从哪来、怎么验证、哪些路径敏感、角色提示里的项目规则、怎么准备 worktree）全部由**适配层**给。包里只能 import 自己的文件和 Node 内置模块，运行时零依赖，以后可以原样拆成独立仓库。Folia 的适配层在 `dev/coven/`。

## 接入一个项目

1. 写一份配置（字段见下），在宿主仓库根目录的 `package.json` 里指过去：`"coven": { "config": "<路径>" }`。也可以在根目录放一个 `coven.config.json`，或者设环境变量 `COVEN_CONFIG`。
2. 写一个适配层模块，配置里的 `adapter` 指向它（相对配置文件）。模块默认导出 `defineAdapter({...})`（`import { defineAdapter } from 'coven'`），接口见 [`src/adapter.mjs`](src/adapter.mjs) 和下面一节。
3. `.coven/` 加进宿主仓库的 `.gitignore`。
4. 命令行入口是 `coven <命令>`（`bin/coven.mjs`）。监控 session 在宿主仓库的检出里跑全部命令；工作 worktree 里只用得上 `coven setup`（其余命令要 `.coven/state.json`，只在监控 session 那里有）。宿主仓库一般给每个命令配一个 npm script。
5. 监控 session 的操作手册是 [`skill/SKILL.md`](skill/SKILL.md)。宿主仓库自己的 skill 用同一个名字（`coven-supervisor`），只写项目的部分（命令怎么叫、来源、准备 worktree、怎么真跑应用），开头指向这份手册。

### 配置

| 字段 | 内容 |
| --- | --- |
| `adapter` | 适配层模块的路径，相对配置文件 |
| `repo` | `owner/name` |
| `baseBranch` | 集成分支从哪切，默认 `main` |
| `hd0Confirmed` | HD0（模型、预算、身份、签名）定了没有；为 false 时只能干跑 |
| `trackingIssue` | 跟踪 issue 的编号：不属于某个 issue 或 PR 的条目，认领评论发在这里 |
| `prLabels` | Coven 开的 PR 带的标签 |
| `leaseHours`、`timeZone`、`timeZoneLabel` | 认领的租约时长；评论里显示租约用的时区 |
| `concurrency`、`maxReviewRounds` | 同时几个 generator；评审最多几轮（到了报 D811） |
| `budget` | `perTaskTokens`、`perRunTokens`，到了报 D813；`null` 不设 |
| `git.signCommits` | generator 的提交签不签名 |
| `roles` | `planner`、`generator`、`evaluator` 各用什么 `model` 和 `effort` |
| `risk` | 敏感路径表：`r3`、`r4` 两组，每条 `{ prefix 或 pattern, why }` |
| `aeolian` | Aeolian 的标签、代理、角色和上限（见 Aeolian 一节） |

### 适配层接口

| 字段 | 内容 |
| --- | --- |
| `id` | 名字 |
| `sources` | 范围的来源：`{ <名字>: { describe, options?, list({ root, options }), hints?({ root }) } }`。`list` 返回条目 `{ key, kind, paths, code?, riskPaths?, note? }`，`options` 是这个来源收的命令行选项。`hints` 可选，返回 `{ <选项>: [{ value, label?, count? }] }`，Compass 拿它给选项列候选值 |
| `itemKeyPattern` | 可选：维护者手写的认领首行里，条目 key 长什么样（不能带 g、y 标志）；不给就认反引号包着的第一个 token |
| `baseRisk(item)` | 条目本身的基础风险级（R0–R4）；harness 再按 `risk` 表的路径往上调 |
| `ledger` | 可选：“只减不增”的账本，`{ files, growth({ readBase, readHead, renameMap, newFiles }) }`。`files` 是相对文件路径。账本文件任何任务都能改，但 `growth` 报出的增长一律拦下（D841）；删掉账本文件也该报 |
| `checks` | 验收种类：`{ <kind>: { deterministic, run?(ctx), validate?(verify), order?, runsApp? } }`。确定性的由 `coven verify` 跑；`runsApp` 的要 evaluator 真跑应用 |
| `requiredKinds` | 可选：某种动作必须有的验收，例如 `{ refactor: ['baseline'] }`（D806） |
| `worktree` | 可选：`flags` 是 `coven setup` 收的开关；`setup({ root, worktree, flags })` 准备工作 worktree；`inspect(worktree)` 返回要写进 verify 结果的提醒 |
| `prompts` | `planner()`、`generator({ contract })`、`evaluator({ contract })` 各返回一组项目片段（字符串），填进 [`roles/`](roles/) 模板里的 `{{project.*}}`。planner 要 `itemsIntro`、`reading`、`escalateWhen`、`scopeNote`、`criteria`、`extraRules`，可选 `example`（输出格式的例子）；generator 要 `setup`、`steps`（列表）、`commitExample`、`forbidden`、`selfChecks`；evaluator 要 `reviewChecks`、`severity`，可选 `runApp`（怎么真跑应用）。加载适配层时就会用桩数据核对一遍 |

`test/fixtures/adapter.mjs` 是一个和任何项目都无关的最小适配层，测试用它把整条流程走一遍。

## 命令

每个命令都认 `--help`，列出它的子命令和选项。

| 命令 | 做什么 |
| --- | --- |
| `coven scope` | 从适配层的来源生成范围，逐条算风险级（HD1）。`--help` 还会列出来源和它们的选项 |
| `coven state` | 账本 `.coven/state.json`：开始（取作品号、切集成分支）、阶段流转、升级的决定（HD4）、人类介入、用量、收尾、审计 |
| `coven claim` | `coven:` 认领评论：认领、续租、改状态、释放 |
| `coven prompt` | 把角色模板填成提示 |
| `coven contract` | 导入 planner 的契约（给任务编号）、给人看、批准（HD2）、记录评审结论 |
| `coven verify` | 在工作 worktree 里跑关口和确定性验收项 |
| `coven pr` | 开 PR、合并，只进集成分支 |
| `coven setup` | 按适配层准备一个工作 worktree |
| `coven compass` | Coven Compass：本机网页，看运行和认领、划范围、看历史（见下一节） |
| `coven aeolian` | Aeolian：常驻轮询，处理维护者加了 `aeolian: go` 的 issue、`aeolian: review` 的 PR（见 Aeolian 一节） |

写 GitHub 的命令（claim、pr，以及会改认领评论的 state）只在有 `.coven/state.json` 的检出里能跑，也就是监控 session 那里。

## Coven Compass

`coven compass [--port 4317] [--open]` 在监控 session 的检出里起一个本机网页（只听 `127.0.0.1`），给维护者看和划范围用：

| 页 | 内容 |
| --- | --- |
| 运行 | 这次运行的任务、阶段、轮数、用量、PR，升级和维护者的决定，人类介入的时间线；每几秒自动刷新 |
| 认领 | 借本机 `gh` 读跟踪 issue 上的认领评论，用和脚本同一套判定（`resolveClaims`）列出每个条目归谁、租约到几点、有没有冲突和过期；标出哪些是这个检出的 |
| 划范围 | 选适配层的来源，按它的选项（`hints` 给候选值）列出候选，风险级和敏感原因由脚本算；勾选后存成 `.coven/scopes/<名字>.json`：条目和 `coven scope` 生成的一样，`source` 另外记下每组勾选用的来源和选项。读过认领后，候选上会标出谁持有，并写明是什么时候读的 |
| 历史 | `.coven/runs/` 下的运行记录和总结 |

- 它只会写 `.coven/scopes/` 下的范围文件：不写 GitHub，不改 `.coven/state.json`。存范围时按同样的来源和选项重新列一遍：页面传回来的条目对象不算数，有条目已经列不出来（比如刚被修掉），整份拒绝，重新列一次再存。正在跑的运行用的范围不能覆盖；已有的同名范围要页面确认才覆盖；账本读不了时只能存新名字。
- 存好范围不等于开始运行：把范围名交给监控 session，它照常 `coven state init --scope <名字>` 并记 HD1。
- 防护：只认 Host 是 `127.0.0.1` 或 `localhost` 的请求（挡 DNS 重绑定），别的网站发来的请求（Origin 不对）一律拒绝；接口要带页面里的一次性令牌；页面带严格的 CSP，来自 GitHub 和账本的文字都按纯文本放进页面。
- 页面是 `compass/` 下的三个静态文件，没有构建步骤、没有依赖。

## 关口

- **风险级**：由适配层的 `baseRisk` 和配置的 `risk` 路径表确定性地算，planner 只能往上调（D807）。契约的 `scope.paths` 能改到哪一级的路径，风险级就至少是那一级；verify 再按实际改到的路径查一次。R4 只写方案不实现。
- **HD2**：R2 及以上的契约要维护者批准才能开工；R0、R1 用 `approve --auto`。批准记的是契约指纹，批准后改了契约就不算批准；重新批准要维护者 `--reapprove --by`。
- **契约**：
  - 批准后只有验收项的 `passes` 能变（D804）。
  - diff 不能出 `scope.paths`（D803）。
  - 账本不许增长（D841）。
  - 有一项没过就不能开 PR（D802）。
- **verify 的顺序**：clean → D801/D804 → D803 → D807 → D841。前面几道关口没过，就不跑工作区里的代码。
- **评审**：每轮新开 evaluator，最多 `maxReviewRounds` 轮，还不过就 blocked（D811）。结论绑定 verify 跑的那个提交和契约指纹：之后有新提交，就要重新评审。blocked 的任务要维护者 `--unblock-by` 才能回去干活。
- **升级（HD4）**：planner 不能自己定的条目进 `escalations`，导入时编号 `e1`、`e2`……，之后不删。维护者的决定用 `coven state hd HD4 --escalation <编号> --decision replan|release|hold` 记：`replan` 把条目的认领改回 claimed，下一份 planner 提示带上上一轮的问题和这条决定；`release` 释放认领；`hold` 先放着。条目分进任务、被释放、被新的升级取代时，这条升级记下怎么了结的，运行记录里全部保留。
- **预算**：按 token 算，到了就 blocked（D813）。用量用 `coven state cost` 一笔一笔记：属于任务的记到任务上；不属于任务的（planner、监控 session 自己）写 `--role`，记到运行本身，算进整次预算；只拿得到估算值的加 `--approx`，总结里标“约”。
- **开 PR 和合并**：先续租，再核对条目还归自己（D830）。只合目标是集成分支、提交就是评审看过的那个的 PR。

## 代号

按古典乐谱编目（[`src/catalogue.mjs`](src/catalogue.mjs)）。显示名给人读，机器名进分支、文件名和 id。

| 概念 | 显示名 | 机器名 |
| --- | --- | --- |
| 一次真跑 | 作品号 `Op. 3` | `op3`，集成分支 `coven/op3`，占号标签 `coven-op3` |
| 一次干跑 | `WoO 2` | `woo2`，集成分支 `coven/woo2`（只在本地） |
| 任务 | `Op. 3 No. 2 "lyric-match-sources"` | `op3-no2`，工作分支 `coven/op3-no2` |
| 范围 | `Fugue "boundaries"` | `fugue-boundaries`，体裁见 `GENRES` |

- 号只增不回收。占号标签不要删：别的检出取号时，靠它知道这个号用过。
- 风险级在给人看的地方配速度术语：R0 Presto、R1 Allegro、R2 Andante、R3 Adagio、R4 Grave。
- PR 标题末尾会自动加上任务号，例如 `[Op. 3 No. 2]`。

宿主仓库要保护集成分支的话（要求测试通过、禁止强推），分支模式写 `coven/op*`，同时排除任务分支 `coven/op*-no*`：任务分支评审后还要推新提交。

## 干跑

`coven state init` 不加 `--live`（或者配置的 `hd0Confirmed` 为 false），就是干跑：

- 编 WoO 号，集成分支只在本地。
- 认领评论只记在 `.coven/state.json` 的 `dryComments` 里；有跟踪 issue 时，照样读真实的评论。
- `coven pr` 不推送、不开 PR：正文写到 `.coven/prs/`，标题记进账本，给人看的地方写“干跑 PR”。
- `coven pr --merge` 在本地把工作分支合进集成分支（`git merge-tree`，不切换任何检出）。后面依赖前面任务的任务，从集成分支切出时能看到前面的提交。

## 认领协议

多位维护者各自跑监控 session 时，用 `coven:` 评论防撞车。一条认领从头到尾只用同一条评论，状态变了就编辑它：首行给人看，后面跟一个隐藏标记给脚本读。

- 只认维护者（OWNER、MEMBER、COLLABORATOR）发的；别人发的忽略（D831）。
- 租约内的有效认领里，评论创建得最早的持有条目，晚到的让出（D830）。按 `claimId` 区分，同一位维护者开两个监控 session 也不会撞车。
- 租约过期、没人续的可以接手（D832）。接手方在新认领里点名接手了谁，被接手的那条之后再续租也不算数。自己的租约过期了、又没人接手，原地续上。
- 续租时，一小时内续过（或改过状态）的不再编辑评论：监控 session 每次被唤醒都续租，每次都编辑的话，评论的编辑历史全是噪音。续租之后租约总还剩 `leaseHours` 减一小时以上。换状态（working、blocked、done……）总会编辑，顺带续上租约。
- 维护者手动处理时也可以手写一条 `coven: claimed @自己 · \`<条目 key>\``，监控 session 会尊重它。

## Aeolian（标签驱动的 issue、PR 处理）

Aeolian 是常驻在维护者本机的轮询进程：维护者给 issue 加 `aeolian: go`，它就拉下来判断、回复、按情况关掉，真问题转去实现、开 PR、等 CI、合并；给 PR 加 `aeolian: review`，它就评审、按意见修、等 CI、合并。全程只有确定性的编排器写 GitHub（用本机 `gh` 的账号，也就是维护者本人）、提交和推送（本机的 git）；模型在工作区里干活、只返回 JSON。代理进程的环境里，GitHub 令牌换成无效值，`gh` 指向空的配置目录（钥匙串里的登录也用不上），git 的凭据助手被清空、不许走 ssh。

角色只有两个：**worker** 判断 issue、写契约、实现，之后按意见接着改（[`roles/aeolian-worker.md`](roles/aeolian-worker.md)、[`roles/aeolian-worker-fix.md`](roles/aeolian-worker-fix.md)）；**reviewer** 先只读地看外部 PR（screen）、评审 PR、复核 worker 的改动。复核每次新开一个会话，和实现的不是同一个上下文。

两个角色默认是写级别：能改工作区里的文件、跑命令，工作区每次开工前重置。能不能跑某条命令、能不能联网、能不能碰工作区以外的路径，不写死：硬规则（受保护的路径、`denyCommands`、切换权限模式）先拦，工作区里的读写直接放，剩下的交给判断模型（见下面的“权限”）。只有 reviewer 看外部 PR（screen）时固定只读、全是固定规则：那时还没确认 PR 的代码能在本机跑。真正的防线仍是维护者看过 issue 再加标签，以及凭据不在代理的环境里。要收紧某个角色，在 `aeolian.roles.<角色>.access` 写 `read-only`。

```
coven aeolian run [--once] [--dry-run] [--item issue:<n>|pr:<n>] [--agent <代理>|<角色>=<代理>,...] [--poll <秒>]
coven aeolian status        # 本地记着的条目和阶段
coven aeolian labels        # 在仓库里建好 aeolian: 标签（已有的不动）
```

### 标签

| 标签 | 谁加 | 意思 |
| --- | --- | --- |
| `aeolian: go` | 维护者 | 请 Aeolian 处理这个 issue。只认有写权限的人加的（时间线里看是谁加的），别人加的报 D850、不处理 |
| `aeolian: review` | 维护者 | 请 Aeolian 评审、修复并合并这个 PR（`review` 打开时）。同样只认维护者加的 |
| `aeolian: con moto` / `fermata` / `caesura` / `fine` | Aeolian | 正在处理 / 停下等维护者 / 出错停下 / 这一次触发处理完了 |

状态标签和留言沿用 Coven 的乐谱术语：Con moto（进行中）、Fermata（延长记号，停下等维护者）、Caesura（中断，出错停下）、Fine（曲终，也用于合并通知）；给作者的回复和评审意见叫 Recitativo（宣叙），开出 PR 叫 Exposition（呈示部），往别人的 PR 上推修复叫 Variations（变奏）。留言首行是术语加署名 *by Aeolian Composer*；能实现的结论按风险级配速度术语（如 Allegro（R1））。

撤掉触发标签就停（释放认领）；代理正在干活时撤掉的，结论作废（用量照记），不回复、不关闭、不推送。处理完（Fine）或停下（Fermata、Caesura）以后，维护者**重新加一次**触发标签就是新的一次触发。

### 流程

1. 认领：用 `coven:` 认领评论（同一套协议，条目 key 是 `issue:<n>`），多位维护者各跑一个 Aeolian 也不会撞车。等作者补材料时认领会放掉；这时别的维护者的 Aeolian 看到这一次触发里已经有 Aeolian 的回复，就不接手。本机的账本没了（换了检出、清了 `.coven/`）也一样：这一次触发里已经有自己的评论或状态标签的，不再处理，要重来就重新加一次触发标签。
2. intake：worker 一次做完判断、契约和第一轮实现（[`roles/aeolian-worker.md`](roles/aeolian-worker.md)）。`implement` 打开时它在 issue 的 worktree（`<workspace>/issue-<n>`，分支 `aeolian/issue-<n>`，从最新的 `baseBranch` 开，依赖装好）里干活，判成 `actionable` 的接着写契约、实现，编排器按它给的提交信息提交；别的结论改过的文件不采用。`implement` 关着时在一份干净的 `baseBranch` 检出里只判断、写契约。结论：
   - `answer`：用户用法问题或已知问题，回复；把握不低于 `answerCloseConfidence` 时关闭，否则回复后停在 `waiting`。
   - `needs-info`：回复要材料，加 `needsInfoLabels`，等作者。作者在这条回复之后又说了话才再判一次（Aeolian、认领和机器人的评论不算），最多 `maxIntakeRounds` 轮。
   - `duplicate`：回复指向原 issue（原 issue 必须在给它的候选里）；把握不低于 `answerCloseConfidence` 时关闭，否则停在 `waiting`。
   - `actionable`：真问题。`implement` 打开时直接去 verify（下面的“实现”），否则停在 `waiting`（D812），说明里附上契约。
   - `escalate`：要维护者判断，停在 `waiting`。
   - 正文里有冲着代理的指令（提示注入）：停在 `blocked`（D805）。
3. 回复：代理写的回复先经过清洗（项目的凭据清洗、去 HTML 和图片、HTML 实体原样显示；链接只留 `linkPrefixes` 开头的，指向 issue、PR 的还得是这次允许引用的编号；`@`、不相关的 `#编号`、别的仓库的 `owner/repo#编号` 和 `GH-编号` 去掉链接效果），再套上固定的抬头（“**Recitativo** · *by Aeolian Composer*（维护者某某请求处理）”）、页脚和隐藏标记。页脚里说“会先关闭”之前先问过关闭护栏。同一次触发、同一轮的回复只发一次：发之前先找评论里有没有自己的标记。
4. 关闭：先过适配层的 `canClose` 护栏（Folia 用 triage 的同一套），护栏不放行就停在 `waiting`（D852）。关闭时加 `closeLabels[<结论>]`。

### 实现（issue → PR）

1. 契约（worker 在 intake 里写）：目标、不做什么、`scope.paths`、风险级、验收项（适配层登记的检查种类）、PR 标题。issue 正文和讨论里提到的别的 issue（最多 5 个）一并给 worker，由它核对是不是同一个问题：代理不做 GitHub 操作。验收项只能写代理在工作区里做得到的；要管理员身份、真实账号、别的系统、实体设备的实测，写成维护者实测的项（适配层 checks 里 `manual: true` 的种类，Folia 叫 `manual`，只有 Aeolian 的契约能用）。契约照 Coven 的规矩核对（没有任务号和基线条目），风险级取模型写的和路径规则算出的下限里高的。**R4 只出方案**：不提交 worker 的改动，契约贴在说明里，停在 `waiting`（D853）。第一轮的改动按 worker 给的提交信息提交（不签名，除非 `git.signCommits`）。依赖用适配层的 `worktree.setup` 装，锁文件没变就不重装。
2. verify：先跑 Coven 的确定性验收（`coven verify` 的同一套：干净、范围 D803、风险 D807、账本 D841、适配层的检查）；没过就把失败的检查当问题交给下一轮，不调 reviewer。过了再由 reviewer 在新的会话里复核（Coven 的 [`roles/evaluator.md`](roles/evaluator.md)，项目片段用 reviewer 的 `evaluateChecks`），提示里附上 worker 的说明和没做完的项（当数据，只作线索）。维护者实测的项不判。reviewer 改过的文件做完就丢掉，推送的只是被评审的那个提交。
3. build：没过时 worker 接着上一轮的提交按问题改（[`roles/aeolian-worker-fix.md`](roles/aeolian-worker-fix.md)），再回到 verify。最多 `maxBuildRounds` 轮（第一轮算在内），用完停在 `waiting`（D811）。
4. publish：推到 `aeolian/issue-<n>`。账本跨触发记着这个分支上次推的提交，远端是别的提交（维护者推过）就不覆盖，停在 `blocked`（D855）。提交信息和 PR 标题只留一行，别的 issue 的编号和 `@` 去掉链接效果（合进默认分支时 `closes #12` 会关掉别的 issue）。推完等 GitHub 把 PR 的头更新过来再往下走。开 PR（正文 `Closes #<n>` + 契约 + worker 的实现说明、没做完和没证实的 + 维护者实测的清单，加配置的 `prLabels`），issue 下留一条 Exposition。同一个分支已经有开着的 PR 就不重开。
5. ci：等 PR 头上的检查（`ignoreChecks` 里的不算，`requiredChecks` 里的必须出现并成功；fork 的工作流等批准时提示一次）。红了按失败的检查再来一轮（D856）；绿了，风险级（契约的和 PR 实际改到的路径取高的）不超过 `autoMergeMaxRisk` 就合并（`mergeMethod`，带上评审过的提交号，头变了 GitHub 会拒绝），留一条 Fine；超过的停在 `waiting`（D854）等维护者合并。契约里有维护者实测的项时也不自动合并，停在 `waiting`（D854）等维护者实测、合并。PR 的头上有了别人的提交（维护者在接手）也停（D854）。维护者自己合了、关了 PR，这一条随之结束。

R3 照做（开 PR 但默认不自动合并），R4 只出方案。干跑走到推送前为止：停在 `blocked`（D854），不推送、不开 PR。

### PR 评审（`aeolian: review`）

1. screen：先判断这个 PR 的代码能不能在本机跑（装依赖、跑类型检查和单测就是在执行它）。维护者自己的、分支也在维护者手里的 PR 直接过（维护者从贡献者的 fork 开的 PR 照样要读：贡献者还能往上推）。先把 PR 的头检出到一个**从来不装依赖**的目录（`<workspace>/pr-<n>-screen`），按这个提交本身的改动判断：改了 `unsafePaths` 或 `extraUnsafePaths`（`package.json`、锁文件、`.npmrc`、CI、git 钩子、构建和测试的配置、二进制，加上项目自己会在检查时执行的脚本）的不跑，停在 `waiting`（D820）；否则 reviewer 只读地看一遍 diff（[`roles/aeolian-screen.md`](roles/aeolian-screen.md)）。这一步固定按只读跑，不交给判断模型；只读命令表（全局的或 `roles.reviewer.readCommands`）去掉会跑项目代码的（`npm`、`node`、`tsc`……）。有任何疑点、疑似注入都不跑（D820）。
2. review：reviewer 在装好依赖的 PR 检出（`<workspace>/pr-<n>`）里评审（[`roles/aeolian-reviewer.md`](roles/aeolian-reviewer.md)），评审意见作为 Recitativo 贴到 PR 上。没有 medium 及以上的问题就转去等 CI、合并（同上面的第 5 步）；有就把问题拼成一份契约（范围是整个仓库，验收是类型检查、架构检查、reviewer 列的单测和一项“意见都改了”），走 build（worker）→ verify（reviewer 复核）。风险到了 R4 的只贴意见，不改别人的 PR（D853）。评审意见要等代理跑完、重新核对过触发和 PR 的头才发。PR 的分支推不上去（fork 没允许维护者修改）就停在 `waiting`（D855），等作者按意见改。
3. publish：修复推回 PR 的分支（fork 的推到 fork，不强推），留一条 Variations，然后等 CI、合并。评审直接通过、但作者的 CI 没过的，停在 `waiting`（D856）等作者。
4. 评审期间 PR 的头被别人改了（作者又推了），回到 screen 从头看（上一轮的评审意见作废）：新提交也要先读过才在本机跑，合并的永远是这次评审过的头。自己推的提交不算；GitHub 更新 PR 的头有延迟，还看到推之前的头时先等着。

### 出错、预算、说明

出错按 `maxAttempts` 重试，用完停在 `blocked`；超 `budget.perTaskTokens` 直接停在 `blocked`（D813）。用量和 CLI 一个口径：缓存读取不算。停下时贴到 issue 上的说明（Fermata、Caesura）首行只写代码和一句话、下面是模型给维护者的总结（或者方案、没过的验收项），出错的原文（stderr）只在本机日志里；贴出去的文字都去掉本机路径。进新阶段后的同步（状态标签、认领、说明）失败了，下一轮补做。

### 代理

`aeolian.agents` 登记能用的代理，`aeolian.roles.worker`、`aeolian.roles.reviewer` 各选一个；`--agent` 临时换（`--agent codex-acp` 全换，`--agent reviewer=agy-cli` 只换一个角色）。换了代理时，模型和思考档位用那个代理自己的 `model`、`effort`。角色还可以写 `timeoutMinutes`（默认 30）、`access`（默认 `write`）和 `readCommands`（只读时放行的命令，不写用全局的 `readCommands`）。旧配置里的 `intake`、`planner`、`generator`、`evaluator`、`screen` 会报错，提示改成这两个。

| 字段 | 内容 |
| --- | --- |
| `protocol` | `acp`（Agent Client Protocol，stdio 上的 JSON-RPC）或 `cli`（一次性命令行，提示走 stdin） |
| `command`、`args`、`env` | 怎么起；`args` 和 `env` 里可以写 `{{model}}`、`{{effort}}`、`{{cwd}}`，没有值的占位连同前一个 `--选项` 一起去掉 |
| `model`、`effort` | 这个代理的默认模型和思考档位 |
| `accessArgs` | 按访问级别（`read-only`、`write`）追加的参数 |
| `modes` | ACP：按访问级别设的会话模式（`session/set_mode`） |
| `sessionMeta` | ACP：按访问级别放进 `session/new` 的 `_meta`（例如 claude-agent-acp 的 `claudeCode.options.tools` 限定工具） |
| `parse` | CLI：输出怎么读，`claude-json`、`codex-jsonl`、`json`、`text` |

ACP 代理的模型和思考档位按 `configOptions`（`category` 为 `model`、`thought_level`，用 `session/set_config_option`）设，老版本代理退回 `models` / `session/set_model`。配置的名字按精确值、再按包含关系挑；代理没有这个选项就用它的默认值，记一行日志。

### 权限

ACP 代理要权限时，由编排器按访问级别答复（`src/aeolian/agents/policy.mjs`）。

写级别：硬规则先定，拦受保护路径、`denyCommands` 和切换权限模式；工作区内的读、查、改直接放。剩下的（联网、碰工作区以外的路径、跑命令、别的工具）配了 `aeolian.judge` 就交给**判断模型**（`src/aeolian/agents/judge.mjs`）：一个不带工具的便宜模型，拿到角色、阶段、在处理哪个 issue、工作区和这次调用（当数据），回答放不放行和一句理由。为正常开发放行，例如构建、测试、从官方包源装依赖、查公开文档、只读地看本机环境。读或外传凭据、把数据发到别处、改工作区以外的文件、推送和调用写接口、装系统级软件、看不出意图的，都拒绝。出错、超时、回答不合格一律按拒绝算；同一角色、阶段里一样的调用只问一次。没配 `judge` 时退回固定规则：命令放，工作区以外的路径和联网（除非 `allowFetch`）拒。

claude-agent-acp 自带 Claude Code 的 auto 模式（自己的分类器判断权限），写级别的 `modes` 写 `auto` 就由它判断，不来问；设不了这个模式（本机设置禁用了）时退回 `default`，照样来问。没有这种模式的代理（codex、agy）都来问，由上面的规则和判断模型答复。

配成 `read-only` 的角色（以及 screen）只放读、查（路径、Glob 的模式都不能出工作区），以及命中 `readCommands`、参数不出工作区（含 `C:x`、`env:`、`HKCU:` 这类 Windows 写法）、不带会执行程序或写文件的选项（`git grep -O`、`rg --pre`、`--output`、`--ext-diff`……，git 长选项的缩写也算）的命令。代理的命令可能在 bash、PowerShell 或 cmd 里跑，三者的引号和转义规则不同，所以只读命令只认三者都按字面理解的写法：引号只认双引号，引号外只许字母数字和少数标点，双引号里再多空格和 `|()` 这类；反斜杠、单引号、`$`、`%`、智能引号一律拒绝；联网（`fetch`）默认不放，`allowFetch` 打开。

每次工具调用都在终端日志里记一行（命令、文件路径或搜索模式；多行命令只留第一行，写上一共几行），代理自己放行、没来要权限的也记；来要权限的再记一行裁决。

代理自己先放行了的不会来问。Claude Code 会按本机设置（allow 规则、默认权限模式）自己放行，所以 claude-agent-acp 只读时要用 `modes` 把会话模式固定成 `default`，用 `sessionMeta` 的 `claudeCode.options.settingSources: []` 不读本机设置，只读角色再用 `tools` 只开 Read、Grep、Glob、Bash。这样配置后实测：读工作区外的文件、Glob 工作区外的模式、`cat` 工作区外的文件都会来问，都被拒。有的代理（agy）工具一被拒就结束这一轮、什么也不说：回复里没有 JSON 时，在同一个会话里追问，最多两次。几轮的用量相加（claude-agent-acp 报的是每轮的增量；别的代理如果报会话累计值，追问时会多算）。

`cli` 代理（`claude -p`、`codex exec`、`agy -p`）不走权限回调，编排器裁决不了，只能靠它们自己的开关（`--allowedTools`、`--sandbox read-only`、`--mode plan`）。其中 `codex exec --sandbox read-only` 是真的沙箱；`claude -p` 的 Read、Grep、Glob 不限路径，还会读本机设置。所以 `cli` 代理只当 ACP 不可用时的退路。

超时时连同子孙进程一起停掉（Windows 上 `npx`、`codex` 这类 `.cmd` 经 cmd.exe 起，真正干活的是孙进程，用 `taskkill /T`）。排查代理行为时设 `AEOLIAN_ACP_TRACE=<文件>`，双向的 ACP 原始报文都追加进去。

### 配置（`aeolian` 段）

| 字段 | 默认 | 内容 |
| --- | --- | --- |
| `labels` | 见上 | 各标签的名字（字符串）或 `{ name, color, description }` |
| `pollSeconds` | 300 | 轮询间隔 |
| `workspace` | `../coven-worktrees/aeolian` | 代理读代码的检出放哪（相对宿主仓库根目录） |
| `implement` | false | `actionable` 要不要转去实现 |
| `review` | false | 处不处理 `aeolian: review` 的 PR |
| `maxBuildRounds` | 3 | 实现最多几轮（reviewer 复核没过、CI 没过各算一轮） |
| `mergeMethod` | merge | 自动合并的方式（`merge`、`squash`、`rebase`） |
| `ignoreChecks` | 空 | 不算进 CI 的检查名（正则，不分大小写） |
| `requiredChecks` | 空 | 必须出现并成功的检查名（正则），比如分支保护要求的；空时已经出现的检查全绿就算 |
| `unsafePaths` | 见 `config.mjs` | 外部 PR 改了这些路径就不在本机跑（正则） |
| `extraUnsafePaths` | 空 | 项目自己的、检查时会执行的路径，加在 `unsafePaths` 后面 |
| `maxAttempts`、`maxIntakeRounds` | 2、3 | 出错重试几次；needs-info 最多判几轮 |
| `answerCloseConfidence` | 0.8 | `answer` 把握到多少才关闭 |
| `autoMergeMaxRisk` | R2 | PR 到哪个风险级以内自动合并 |
| `linkPrefixes`、`closeLabels`、`needsInfoLabels` | 空 | 回复里留哪些链接；关闭时按结论加的标签；要材料时加的标签 |
| `readCommands`、`denyCommands`、`allowFetch` | 空、空、false | 权限策略（正则） |
| `agents`、`roles` | — | 见上。worker 总要配；`implement`、`review` 打开时 reviewer 也要配 |
| `judge` | 无 | 判断模型：`{ agent, model?, effort?, timeoutSeconds? }`（默认 90 秒），`agent` 是 `agents` 里登记的名字，按只读级别起、不给工具 |

### 适配层的 `aeolian` 段

| 字段 | 内容 |
| --- | --- |
| `prompts.worker({ config, issue?, contract? })` | 必须：worker 模板里的项目片段（字符串）。字段见 `src/aeolian/implement.mjs` 的 `ROLE_FIELDS.worker`：判断用的 `about`、`reading`、`knownIssues`、`replyStyle`，契约用的 `scopeNote`、`criteria`、`prTitle`、`extraRules`，实现用的 `steps`、`scopeException`、`selfChecks`、`commitExample`、`forbidden` |
| `prompts.reviewer({ config, pull?, contract? })` | `implement`、`review` 打开时必须：`reading`、`reviewChecks`（评审 PR）、`evaluateChecks`（复核 worker 的改动）、`severity`、`screenNotes`（只读地看外部 PR），可选 `runApp` |
| `prepare(text)` | 可选：issue 正文和评论交给模型前的整理（截断、去日志噪音） |
| `scrub(text)` | 可选：回复发出前的凭据清洗 |
| `triageFacts(comments)` | 可选：项目已有的分诊结论，一起交给 worker |
| `canClose({ issue, verdict, timeline, closesSoFar, requestedBy })` | 可选：关闭护栏，返回 `{ allowed, blockedBy }`（`blockedBy` 是原因列表）；不给就都放行 |

### 本地文件

`.coven/aeolian/` 下：`state.json`（条目和阶段、契约、轮数、认领）、`log.jsonl`（每一步）、`daemon.lock`（同一个检出只跑一个）。干跑用 `state.dry.json`、`log.dry.jsonl`，GitHub 只读不写，要写的内容记进日志。

## 本地文件（`.coven/`，宿主仓库要 git 忽略）

| 路径 | 内容 |
| --- | --- |
| `state.json` | 本次运行的账本 |
| `scopes/<名字>.json` | 范围 |
| `contracts/<任务>.json`、`<任务>.approved.json` | 契约，和 HD2 批准时的快照 |
| `verify/<任务>-<提交>.json`、`<任务>-latest.json` | 确定性检查的结果 |
| `reviews/<任务>-r<轮>.md` | 评审记录 |
| `prs/<任务>.md` | PR 正文 |
| `runs/` | 运行记录和总结（任务、升级和维护者的决定、每次人类介入的内容、用量）；新开一次运行时，上一次的契约、评审等整批挪进 `runs/<运行>/` |

## 代码

8xx 的定义在 [`src/codes.mjs`](src/codes.mjs)：

- D801–D807：开 PR 前的阻断项；
- D810–D813：任务停下等人；
- D820：外部代码未获准运行；
- D830–D832：认领协议；
- D841：账本增长；
- D850–D856：Aeolian（触发标签不是维护者加的、代理输出不合格、关闭被护栏拦下、R4 只出方案、等维护者合并、PR 分支推不上去、CI 没过）。

## 测试

`test/` 用 vitest（开发依赖），配合 `test/fixtures/adapter.mjs` 这个假适配层。在宿主仓库里由它的 vitest 配置一起跑（Folia：`vitest.config.ts` 的 include 有 `packages/*/test/**/*.test.mjs`）。
