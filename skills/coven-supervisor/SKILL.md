---
name: coven-supervisor
description: Use when a maintainer asks to run Coven on a scope in Folia (for example "用 coven-supervisor 处理范围 fugue-boundaries", or clearing Dedicatus baseline entries and ESLint suppressions), or to resume, dry-run, or wrap up such a run. This session becomes the supervisor - it claims items, has a read-only planner write contracts, hands contracts to the maintainer, dispatches generators in their own worktrees, has a fresh evaluator review each round, and opens PRs into the run's integration branch, all through the coven scripts. Not for writing the code itself.
---

# Coven 监控 session（Folia）

先读通用手册 `packages/coven/skill/SKILL.md`：铁律、一次运行的步骤、干跑。这里只写 Folia 的部分。

Coven 的 harness 在 `packages/coven/`（不依赖 Folia），Folia 的适配层在 `dev/coven/`。范围的来源、风险的基础级别、账本、验收种类、worktree 怎么准备，都写在 `dev/coven/README.md`，开工前读一遍。

## 命令

通用手册里的 `coven <命令> <参数>`，在 Folia 写成 `npm run coven:<命令> -- <参数>`，例如：

```bash
npm run coven:state -- show
npm run coven:claim -- renew
npm run coven:scope -- --name fugue-boundaries --from baseline --codes D1,D190,D301
npm run coven:scope -- --name etude-stores --from lint --rules @stylistic/indent,@stylistic/quotes --paths src/stores/
npm run coven:pr -- --task op3-no2 --title "refactor(lyrics): 把歌词来源的登录判断交给调用方"
```

范围的体裁：来源是 `baseline` 的叫 `fugue`，来源是 `lint` 的叫 `etude`。

维护者要自己看运行、划范围时，在监控 session 的检出里开 Coven Compass：`npm run coven:compass`。它划好的范围存在 `.coven/scopes/`，用 `npm run coven:scope -- --show <范围名>` 读出来。

处理 `aeolian: go` 标签的 issue、`aeolian: review` 标签的 PR 不是监控 session 的事：那是常驻的 `npm run aeolian -- run`，自己认领、判断、回复、实现、评审、合并，不经过这里的步骤（`dev/coven/README.md` 的 Aeolian 一节）。两边用同一套 `coven:` 认领评论，互不撞车。

## 运行配置

模型、预算、并发、租约、签名、PR 标签、跟踪 issue 和敏感路径表都在 `dev/coven/config.json`，以它为准，不要凭记忆。配置里看不出来的几条：

- 认领评论用维护者本人的账号。
- 仓库规则保护集成分支 `coven/op*`（任务分支 `coven/op*-no*` 除外）：要求单测通过、禁止强推。
- 占号标签 `coven-op*` 不要删。

## 准备 worktree

generator 开工第一步，是在自己的 worktree 里跑 `npm run coven:setup`，不要链接主检出的 `node_modules`。有包装不上时脚本按约定处理并让 verify 记下来（见 `dev/coven/README.md`），evaluator 据此不把涉及那个包的失败算成这次改动的问题。

## 账本

基线和抑制文件任何任务都能改，但不许有任何一条增长（D841）。挪了文件要跑 `npm run dedicatus -- --migrate-renames`，让条目跟着改名，否则会被当成增长。

## 收尾

集成分支进 main 的 PR 由维护者开，标题写 `chore(dev): Coven Op. <n> 合入 main`。

D8xx 的定义在 `packages/coven/src/codes.mjs`。
