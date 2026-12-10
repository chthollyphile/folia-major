import { tempoLabel } from '../catalogue.mjs';
// packages/coven/src/aeolian/machine.mjs
// 一个条目（打了触发标签的 issue 或 PR）在 Aeolian 里的阶段，纯函数：decide 看当前阶段和 GitHub 上的事实给出下一步动作，
// reduce 按动作的结果算出新的阶段。守护进程（daemon.mjs）只负责执行动作、把事实和结果喂回来。
//
// 对外的承诺（test/aeolian/machine.test.mjs 穷举核对）：
//   - 写 GitHub 的动作（认领、回复、关闭）只在触发标签还在、而且是维护者加的、条目还开着的时候发出。
//   - 关闭只发生在同一次触发里已经成功回复之后，而且结论是可以关的（answer 且置信度够、duplicate）。
//   - 每个阶段失败最多重试 maxAttempts 次，用完停在 blocked；外部事实不变时，反复 decide/reduce 一定会停在 idle。
//   - 标签被撤掉（或换成不是维护者加的）时停下，之后什么都不做，直到维护者重新加标签（新的一次触发，从头开始）。

/** 进行中的阶段：标签被撤或条目关掉时要收尾。 */
export const ACTIVE_PHASES = new Set(['new', 'intake', 'reply', 'close', 'author-wait', 'plan']);
/** 停下等人的阶段（waiting：要维护者决定；blocked：出错重试用完）和结束的阶段。重新加标签才会再动。 */
export const RESTING_PHASES = new Set(['waiting', 'blocked', 'done', 'stopped', 'skipped']);
/** intake 的结论。 */
export const VERDICTS = ['answer', 'needs-info', 'duplicate', 'actionable', 'escalate'];
/** 会写 GitHub 的动作。 */
export const WRITE_ACTIONS = new Set(['claim', 'reply', 'close']);

/**
 * @typedef {{ at: string, by: string }} Trigger
 * @typedef {{
 *   key: string, kind: 'issue'|'pr', number: number, trigger: Trigger, phase: string,
 *   attempts: number, intakeRounds: number, verdict: any, seenAuthorAt: string|null,
 *   code: string|null, note: string|null, tokens: number,
 * }} AeolianItem
 * @typedef {{ trigger: (Trigger & { byMaintainer: boolean })|null, open: boolean, lastAuthorAt: string|null }} ItemFacts
 * @typedef {{ maxAttempts: number, maxIntakeRounds: number, answerCloseConfidence: number, implement: boolean }} Limits
 */

/** 新的一次触发：从头开始。 */
export function newItem({ kind, number, trigger }) {
    return { key: `${kind}:${number}`, kind, number, trigger: { at: trigger.at, by: trigger.by }, phase: 'new', attempts: 0, intakeRounds: 0, verdict: null, seenAuthorAt: null, code: null, note: null, tokens: 0 };
}

/** 事实里的触发是不是这个条目的这一次。 */
export const sameTrigger = (item, facts) => Boolean(item && facts.trigger && item.trigger.at === facts.trigger.at);

/**
 * 下一步做什么。
 * @param {AeolianItem|null} item 没有记录时是 null
 * @param {ItemFacts} facts
 * @returns {{ type: string, reason?: string }}
 */
/** 两个 ISO 时间（到秒、Z 结尾，可以按字典序比）里晚的那个。 */
const laterOf = (a, b) => (!a ? b ?? null : !b ? a : a > b ? a : b);

export function decide(item, facts) {
    const valid = facts.trigger?.byMaintainer === true;
    if (!valid) {
        if (item && ACTIVE_PHASES.has(item.phase)) return { type: 'stop', reason: facts.trigger ? '触发标签不是维护者加的（D850）' : '触发标签被撤掉了' };
        return { type: 'idle', reason: facts.trigger ? 'D850' : 'no-trigger' };
    }
    if (!item || !sameTrigger(item, facts)) return facts.open ? { type: 'start' } : { type: 'idle', reason: 'closed' };
    if (!facts.open) return ACTIVE_PHASES.has(item.phase) ? { type: 'finish', reason: '条目已经关了' } : { type: 'idle', reason: 'closed' };
    switch (item.phase) {
        case 'new': return { type: 'claim' };
        case 'intake': return { type: 'intake' };
        case 'reply': return { type: 'reply' };
        case 'close': return { type: 'close' };
        case 'plan': return { type: 'plan' };
        case 'author-wait':
            return facts.lastAuthorAt && (!item.seenAuthorAt || facts.lastAuthorAt > item.seenAuthorAt) ? { type: 'reintake' } : { type: 'idle', reason: 'author-wait' };
        default: return { type: 'idle', reason: item.phase };
    }
}

/** 失败一次：重试用完（或 fatal，比如预算用完 D813，重试也没用）就停在 blocked。 */
// 出错的原文（stderr、被拒工具、本机路径）只进 error，留在本机；note 是会公开贴到 issue 上的说明，这里不放
const failed = (item, limits, code, error, fatal = false) => {
    const attempts = item.attempts + 1;
    return fatal || attempts >= limits.maxAttempts ? { ...item, attempts, phase: 'blocked', code, error, note: null } : { ...item, attempts, error };
};

/** intake 结论之后去哪。 */
function routeVerdict(item, verdict, limits) {
    if (verdict.injection) return { ...item, phase: 'blocked', code: 'D805', note: '正文像是在对代理下指令' };
    // note 只放一句原因；模型写的总结在 verdict.summary 里，说明里单独排
    if (verdict.verdict === 'escalate') return { ...item, phase: 'waiting', code: 'D812', note: '要维护者拿主意' };
    if (verdict.verdict === 'actionable') {
        return limits.implement ? { ...item, phase: 'plan' } : { ...item, phase: 'waiting', code: 'D812', note: verdict.risk ? `可以实现，${tempoLabel(verdict.risk)}，等维护者安排` : '可以实现，等维护者安排' };
    }
    return { ...item, phase: 'reply' };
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
            return outcome.won ? { ...item, phase: 'intake', attempts: 0 } : { ...item, phase: 'skipped', note: outcome.reason ?? '别的维护者已经认领' };
        case 'reintake':
            // 等作者期间认领已经释放（不占 12 小时租约等一个不知道什么时候回来的人）：重新认领再判断
            return { ...item, phase: 'new', attempts: 0, seenAuthorAt: facts.lastAuthorAt };
        case 'intake': {
            if (!outcome.ok) return { ...failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null, outcome.fatal), tokens };
            if (item.intakeRounds + 1 > limits.maxIntakeRounds) return { ...item, tokens, phase: 'waiting', code: 'D810', note: `已经判断了 ${item.intakeRounds} 轮` };
            // 作者的话以 intake 实际读到的最后一条为准：之后（包括代理在跑的时候）作者再说的，等作者时算新回复
            const next = { ...item, tokens, attempts: 0, intakeRounds: item.intakeRounds + 1, verdict: outcome.verdict, seenAuthorAt: laterOf(item.seenAuthorAt, outcome.authorSeenAt) };
            return routeVerdict(next, outcome.verdict, limits);
        }
        case 'reply':
            if (!outcome.ok) return failed(item, limits, 'D810', outcome.error ?? null);
            return { ...item, attempts: 0, phase: afterReply(item.verdict, limits), code: null };
        case 'close':
            if (outcome.closed) return { ...item, attempts: 0, phase: 'done', code: null };
            if (outcome.error) return failed(item, limits, 'D810', outcome.error);
            return { ...item, phase: 'waiting', code: 'D852', note: (outcome.blockedBy ?? []).join('；') || null };
        case 'plan':
            // 实现这条路（planner → generator → evaluator → PR）由 pipeline 接管；这里只记下结果
            return outcome.phase ? { ...item, ...outcome.patch, phase: outcome.phase, tokens } : failed(item, limits, outcome.code ?? 'D810', outcome.error ?? null);
        default:
            return item;
    }
}
