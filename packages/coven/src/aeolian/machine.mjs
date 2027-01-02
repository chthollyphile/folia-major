import { tempoLabel } from '../catalogue.mjs';
import { maxRisk, riskRank } from '../risk.mjs';
// packages/coven/src/aeolian/machine.mjs
// 一个条目（打了触发标签的 issue 或 PR）在 Aeolian 里的阶段，纯函数：decide 看当前阶段和 GitHub 上的事实给出下一步动作，
// reduce 按动作的结果算出新的阶段。守护进程（daemon.mjs）只负责执行动作、把事实和结果喂回来。
//
// 对外的承诺（test/aeolian/machine.test.mjs 穷举核对）：
//   - 写 GitHub 的动作（认领、回复、关闭）只在触发标签还在、而且是维护者加的、条目还开着的时候发出。
//   - 关闭只发生在同一次触发里已经成功回复之后，而且结论是可以关的（answer 且置信度够、duplicate）。
//   - 每个阶段失败最多重试 maxAttempts 次，用完停在 blocked；外部事实不变时，反复 decide/reduce 一定会停在 idle。
//   - 标签被撤掉（或换成不是维护者加的）时停下，之后什么都不做，直到维护者重新加标签（新的一次触发，从头开始）。
//   - 合并只发生在 CI 全绿、风险不超过 autoMergeMaxRisk、契约里没有要维护者实测的项、PR 的头正是这次触发里 reviewer 复核或评审通过的那个提交时。
//   - 实现的轮数（reviewer 复核没过、CI 没过各算一轮）不超过 maxBuildRounds；R4 不实现。
//   - PR 评审：PR 的头被别人改了，就回到 screen 从头看（新提交也要先静态读过才在本机跑）。
//
// 两条路（两个角色：worker 判断、写契约、实现；reviewer 筛查、评审、复核）：
//   issue：new → intake（worker 一次做完判断、契约、实现）→（回复、关闭那一套）或 actionable → verify ⇄ build → publish → ci → 合并
//   PR：   new → screen（reviewer 只读地看，判断在本机跑安全不安全）→ review → 通过就 ci；要改就 build ⇄ verify → publish → ci → 合并

/** 进行中的阶段：标签被撤或条目关掉时要收尾。 */
// plan 是旧版本（单独的 planner）的阶段，账本里留着的按 intake 重来
export const ACTIVE_PHASES = new Set(['new', 'intake', 'reply', 'close', 'author-wait', 'plan', 'screen', 'review', 'build', 'verify', 'publish', 'ci']);
/** PR 评审里和 PR 的头绑在一起的阶段：头被别人改了要重新 screen。 */
const HEAD_BOUND = new Set(['review', 'build', 'verify', 'publish', 'ci']);
/** 停下等人的阶段（waiting：要维护者决定；blocked：出错重试用完）和结束的阶段。重新加标签才会再动。 */
export const RESTING_PHASES = new Set(['waiting', 'blocked', 'done', 'stopped', 'skipped']);
/** intake 的结论。 */
export const VERDICTS = ['answer', 'needs-info', 'duplicate', 'actionable', 'escalate'];
/** 会写 GitHub 的动作。 */
export const WRITE_ACTIONS = new Set(['claim', 'reply', 'close', 'review', 'publish', 'merge']);

/**
 * @typedef {{ at: string, by: string }} Trigger
 * @typedef {{
 *   key: string, kind: 'issue'|'pr', number: number, trigger: Trigger, phase: string,
 *   attempts: number, intakeRounds: number, verdict: any, seenAuthorAt: string|null,
 *   code: string|null, note: string|null, tokens: number,
 *   round: number, contract: any, risk: string|null, pr: number|null, head: string|null, built: string|null, feedback: string|null,
 *   question: string|null, previousHead: string|null, manual?: string[], report?: { summary: string, notDone: string[] }|null,
 * }} AeolianItem
 * round：实现到第几轮；contract：worker 第一轮写的契约（PR 评审时由编排器按评审意见拼）；risk：风险级；
 * pr：PR 号（issue 这条路是 Aeolian 开的那个，PR 这条路就是它自己）；head：PR 上和这次评审绑定的提交（PR 这条路是 screen 过的头，
 * 推过修复以后是推上去的提交）；built：本地 verify 通过的提交；feedback：下一轮 worker 要处理的问题；
 * question：旧版本 planner 要维护者决定的事（停在 waiting 时贴出来，现在由 verdict.summary 说明）；previousHead：推之前 PR 的头（GitHub 更新 PR 的头有延迟，
 * 还看到它时等一下）；manual：契约里要维护者实测的验收项（有就不自动合并）；report：最近一轮 generator 的说明（进 evaluator 的提示和 PR 正文）。
 * @typedef {{ state: 'open'|'merged'|'closed', head: string, ci: 'pending'|'success'|'failure', risk: string|null, failing?: string[] }} PrFacts
 * @typedef {{ trigger: (Trigger & { byMaintainer: boolean })|null, open: boolean, lastAuthorAt: string|null, pr?: PrFacts|null }} ItemFacts
 * @typedef {{ maxAttempts: number, maxIntakeRounds: number, answerCloseConfidence: number, implement: boolean,
 *   maxBuildRounds?: number, autoMergeMaxRisk?: string }} Limits
 */

/** 新的一次触发：从头开始。 */
export function newItem({ kind, number, trigger }) {
    return {
        key: `${kind}:${number}`, kind, number, trigger: { at: trigger.at, by: trigger.by }, phase: 'new', attempts: 0, intakeRounds: 0, verdict: null, seenAuthorAt: null, code: null, note: null, tokens: 0,
        round: 0, contract: null, risk: null, pr: kind === 'pr' ? number : null, head: null, previousHead: null, built: null, feedback: null, question: null,
        manual: [], report: null,
    };
}

/** 事实里的触发是不是这个条目的这一次。 */
export const sameTrigger = (item, facts) => Boolean(item && facts.trigger && item.trigger.at === facts.trigger.at);

/** 两个 ISO 时间（到秒、Z 结尾，可以按字典序比）里晚的那个。 */
const laterOf = (a, b) => (!a ? b ?? null : !b ? a : a > b ? a : b);

/**
 * 下一步做什么。
 * @param {AeolianItem|null} item 没有记录时是 null
 * @param {ItemFacts} facts
 * @param {Partial<Limits>} [limits] 等 CI 时决定合不合要 autoMergeMaxRisk
 * @returns {{ type: string, reason?: string, code?: string }}
 */

export function decide(item, facts, limits = {}) {
    const valid = facts.trigger?.byMaintainer === true;
    if (!valid) {
        if (item && ACTIVE_PHASES.has(item.phase)) return { type: 'stop', reason: facts.trigger ? '触发标签不是维护者加的（D850）' : '触发标签被撤掉了' };
        return { type: 'idle', reason: facts.trigger ? 'D850' : 'no-trigger' };
    }
    if (!item || !sameTrigger(item, facts)) return facts.open ? { type: 'start' } : { type: 'idle', reason: 'closed' };
    if (!facts.open) return ACTIVE_PHASES.has(item.phase) ? { type: 'finish', reason: '条目已经关了' } : { type: 'idle', reason: 'closed' };
    // Aeolian 开的 PR 被维护者合了、关了（不只是等 CI 的时候：CI 红了正在修下一轮时也一样）
    if (item.kind === 'issue' && item.pr && ACTIVE_PHASES.has(item.phase) && facts.pr && facts.pr.state !== 'open') {
        return facts.pr.state === 'merged' ? { type: 'finish', reason: `PR #${item.pr} 已经合并` } : { type: 'stop', reason: `PR #${item.pr} 被关了` };
    }
    // 刚推上去，GitHub 还没把 PR 的头更新过来（还是推之前的那个）：等一下，不算别人改了
    if (facts.pr && item.previousHead && item.previousHead !== item.head && facts.pr.head === item.previousHead && HEAD_BOUND.has(item.phase)) return { type: 'idle', reason: 'head-sync' };
    // 评审的 PR 上有了别人的新提交：从头看。头是自己 verify 过、正要推（或推了还没记账）的那个提交不算
    if (item.kind === 'pr' && HEAD_BOUND.has(item.phase) && facts.pr && item.head && facts.pr.head !== item.head && facts.pr.head !== item.built) return { type: 'rescreen' };
    switch (item.phase) {
        case 'new': return { type: 'claim' };
        case 'intake': return { type: 'intake' };
        case 'reply': return { type: 'reply' };
        case 'close': return { type: 'close' };
        case 'plan': return { type: 'intake' };
        case 'screen': return { type: 'screen' };
        case 'review': return { type: 'review' };
        case 'build': return { type: 'build' };
        case 'verify': return { type: 'verify' };
        case 'publish': return { type: 'publish' };
        case 'ci': return ciStep(item, facts, limits);
        case 'author-wait':
            return facts.lastAuthorAt && (!item.seenAuthorAt || facts.lastAuthorAt > item.seenAuthorAt) ? { type: 'reintake' } : { type: 'idle', reason: 'author-wait' };
        default: return { type: 'idle', reason: item.phase };
    }
}

/** 等 CI：绿了按风险决定合不合，红了再来一轮，还在跑就等。 */
function ciStep(item, facts, limits) {
    const pr = facts.pr;
    if (!pr) return { type: 'idle', reason: 'ci-unknown' };
    // issue 这条路的分支上有了别人的提交（维护者自己推了修改）：那是维护者在接手，不自动合
    if (pr.head !== item.head) return { type: 'hold', code: 'D854', reason: `PR #${item.pr} 上有别人的新提交，等维护者` };
    if (pr.ci === 'pending') return { type: 'idle', reason: 'ci-pending' };
    if (pr.ci === 'failure') return { type: 'cifail' };
    // 代理做不到的实测（manual）还没做：CI 绿了也等维护者实测、合并
    if ((item.manual ?? []).length > 0) return { type: 'hold', code: 'D854', reason: `${item.manual.join('、')} 要维护者实测，PR #${item.pr} 等维护者实测后合并` };
    const risk = maxRisk(item.risk ?? 'R4', pr.risk ?? 'R0');
    if (riskRank(risk) > riskRank(limits.autoMergeMaxRisk ?? 'R2')) return { type: 'hold', code: 'D854', reason: `${tempoLabel(risk)}，PR #${item.pr} 等维护者合并` };
    return { type: 'merge' };
}

/** 再来一轮实现；轮数用完停下等维护者。 */
function nextRound(item, limits, feedback, code) {
    if (item.round >= (limits.maxBuildRounds ?? 3)) return { ...item, attempts: 0, phase: 'waiting', code, note: `实现了 ${item.round} 轮还没过`, feedback };
    return { ...item, attempts: 0, phase: 'build', round: item.round + 1, feedback, built: null };
}

/** 失败一次：重试用完（或 fatal，比如预算用完 D813，重试也没用）就停在 blocked。 */
// 出错的原文（stderr、被拒工具、本机路径）只进 error，留在本机；note 是会公开贴到 issue 上的说明，这里不放
const failed = (item, limits, code, error, fatal = false) => {
    const attempts = item.attempts + 1;
    return fatal || attempts >= limits.maxAttempts ? { ...item, attempts, phase: 'blocked', code, error, note: null } : { ...item, attempts, error };
};

/**
 * worker 第一轮之后去哪。actionable 时 outcome 里有契约，要实现的还有提交（head）和说明（report）。
 * @param {AeolianItem} item
 * @param {{ verdict: any, contract?: any, risk?: string|null, manual?: string[], head?: string|null, report?: any }} outcome
 */
function routeWork(item, outcome, limits) {
    const { verdict } = outcome;
    if (verdict.injection) return { ...item, phase: 'blocked', code: 'D805', note: '正文像是在对代理下指令' };
    // note 只放一句原因；模型写的总结在 verdict.summary 里，说明里单独排
    if (verdict.verdict === 'escalate') return { ...item, phase: 'waiting', code: 'D812', note: '要维护者拿主意' };
    if (verdict.verdict !== 'actionable') return { ...item, phase: 'reply' };
    const contracted = { ...item, contract: outcome.contract ?? null, risk: outcome.risk ?? verdict.risk ?? null, manual: outcome.manual ?? [] };
    if (!limits.implement) return { ...contracted, phase: 'waiting', code: 'D812', note: verdict.risk ? `可以实现，${tempoLabel(verdict.risk)}，等维护者安排` : '可以实现，等维护者安排' };
    if (contracted.risk === 'R4') return { ...contracted, phase: 'waiting', code: 'D853', note: `${tempoLabel('R4')}：只出方案，不自动实现` };
    return { ...contracted, phase: 'verify', round: 1, report: outcome.report ?? null, feedback: null, built: null };
}

/** 结论本身够不够关：answer、duplicate 都要把握到 answerCloseConfidence。 */
export function closeIntended(verdict, limits) {
    return ['answer', 'duplicate'].includes(verdict?.verdict) && (verdict.confidence ?? 0) >= limits.answerCloseConfidence;
}

/** 回复之后：能关的去关，缺信息的等作者，没把握的停下等维护者。 */
export function afterReply(verdict, limits) {
    if (verdict.verdict === 'needs-info') return 'author-wait';
    return closeIntended(verdict, limits) ? 'close' : 'waiting';
}

/**
 * 动作做完之后的新状态。
 * @param {AeolianItem|null} item
 * @param {{ type: string }} action
 * @param {any} outcome 动作的结果（形状见各分支）
 * @param {ItemFacts} facts
 * @param {Limits} limits
 * @returns {AeolianItem|null}
 */
export function reduce(item, action, outcome, facts, limits) {
    const tokens = (item?.tokens ?? 0) + (outcome?.tokens ?? 0);
    switch (action.type) {
        case 'start': return newItem({ kind: outcome.kind, number: outcome.number, trigger: facts.trigger });
        case 'stop': return { ...item, phase: 'stopped', note: action.reason ?? null };
        case 'finish': return { ...item, phase: 'done', note: action.reason ?? null };
        case 'claim':
            if (!outcome.won) return { ...item, phase: 'skipped', note: outcome.reason ?? '别的维护者已经认领' };
            return { ...item, phase: item.kind === 'pr' ? 'screen' : 'intake', attempts: 0 };
        case 'reintake':
            // 等作者期间认领已经释放（不占 12 小时租约等一个不知道什么时候回来的人）：重新认领再判断
            return { ...item, phase: 'new', attempts: 0, seenAuthorAt: facts.lastAuthorAt };
        case 'intake': {
            if (!outcome.ok) return { ...failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal), tokens };
            if (item.intakeRounds + 1 > limits.maxIntakeRounds) return { ...item, tokens, phase: 'waiting', code: 'D810', note: `已经判断了 ${item.intakeRounds} 轮` };
            // 作者的话以 intake 实际读到的最后一条为准：之后（包括代理在跑的时候）作者再说的，等作者时算新回复
            const next = { ...item, tokens, attempts: 0, intakeRounds: item.intakeRounds + 1, verdict: outcome.verdict, seenAuthorAt: laterOf(item.seenAuthorAt, outcome.authorSeenAt) };
            return routeWork(next, outcome, limits);
        }
        case 'reply':
            if (!outcome.ok) return failed(item, limits, 'D810', outcome.error ?? null);
            return { ...item, attempts: 0, phase: afterReply(item.verdict, limits), code: null };
        case 'close':
            if (outcome.closed) return { ...item, attempts: 0, phase: 'done', code: null };
            if (outcome.error) return failed(item, limits, 'D810', outcome.error);
            return { ...item, phase: 'waiting', code: 'D852', note: (outcome.blockedBy ?? []).join('；') || null };
        case 'screen':
            if (!outcome.ok) return { ...failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal), tokens };
            if (!outcome.safe) return { ...item, tokens, attempts: 0, phase: 'waiting', code: 'D820', note: outcome.reason ?? '没判定为可以在本机运行' };
            return { ...item, tokens, attempts: 0, phase: 'review', head: outcome.head, risk: outcome.risk, round: 0, feedback: null, built: null };
        case 'review':
            if (!outcome.ok) return { ...failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal), tokens };
            if (outcome.injection) return { ...item, tokens, attempts: 0, phase: 'blocked', code: 'D805', note: 'PR 里有像是在对代理下指令的内容' };
            // 评审直接通过：Aeolian 没改它，契约清掉（之前那一轮的评审意见不再算数）
            if (outcome.approve) return { ...item, tokens, attempts: 0, phase: 'ci', contract: null, risk: maxRisk(item.risk ?? 'R0', outcome.risk ?? 'R0') };
            // R4（项目规则、CI、依赖……）：评审意见已经贴出，不自动改别人的 PR
            if (riskRank(maxRisk(item.risk ?? 'R0', outcome.risk ?? 'R0')) >= riskRank('R4')) return { ...item, tokens, attempts: 0, phase: 'waiting', code: 'D853', risk: 'R4', note: `${tempoLabel('R4')}：评审意见已经贴出，不自动修改` };
            if (!outcome.canPush) return { ...item, tokens, attempts: 0, phase: 'waiting', code: 'D855', note: '评审意见已经贴出；PR 分支推不上去，等作者或维护者改' };
            return { ...item, tokens, attempts: 0, phase: 'build', round: 1, contract: outcome.contract, risk: maxRisk(item.risk ?? 'R0', outcome.risk ?? 'R0'), manual: [], report: null, feedback: outcome.feedback, built: null };
        case 'build':
            if (!outcome.ok) return { ...failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal), tokens };
            return { ...item, tokens, attempts: 0, phase: 'verify', report: outcome.report ?? null };
        case 'verify':
            if (!outcome.ok) return { ...failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal), tokens };
            if (outcome.pass) return { ...item, tokens, attempts: 0, phase: 'publish', built: outcome.head, feedback: null };
            if (outcome.escalate) return { ...item, tokens, attempts: 0, phase: 'waiting', code: 'D812', note: outcome.reason ?? '评审要维护者拿主意' };
            return { ...nextRound(item, limits, outcome.feedback ?? null, 'D811'), tokens };
        case 'publish':
            if (!outcome.ok) return failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal);
            return { ...item, attempts: 0, phase: 'ci', pr: outcome.pr, head: outcome.head, previousHead: outcome.previousHead ?? null };
        case 'cifail': {
            const feedback = `CI 没过：${(facts.pr?.failing ?? []).join('、') || '见 PR 的检查'}`;
            // 评审直接通过的 PR 没有契约（Aeolian 没改过它）：CI 红了是作者的事，停下等作者或维护者
            if (!item.contract) return { ...item, attempts: 0, phase: 'waiting', code: 'D856', note: '评审通过了，但 CI 没过', feedback };
            return nextRound(item, limits, feedback, 'D856');
        }
        case 'hold':
            return { ...item, attempts: 0, phase: 'waiting', code: action.code ?? 'D854', note: action.reason ?? null };
        case 'merge':
            if (!outcome.ok) return failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null);
            return { ...item, attempts: 0, phase: 'done', code: null, note: `PR #${item.pr} 已合并` };
        case 'rescreen':
            return { ...item, attempts: 0, phase: 'screen', round: 0, feedback: null, built: null, contract: null, previousHead: null };
        default:
            return item;
    }
}
