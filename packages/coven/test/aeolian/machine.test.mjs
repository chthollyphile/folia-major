import { describe, expect, it } from 'vitest';
import { ACTIVE_PHASES, decide, reduce, WRITE_ACTIONS } from '../../src/aeolian/machine.mjs';

// packages/coven/test/aeolian/machine.test.mjs
// Aeolian 条目状态机的有界穷举：GitHub 上的事实（标签加上、撤掉、换成非维护者加的，关掉、重开，作者回复）
// 和每个动作的所有结果任意交错，核对 machine.mjs 文件头的承诺：
//   写 GitHub 只在触发有效、条目开着时；关闭只在同一次触发里回复成功之后、结论可以关时；
//   重试有上限；外部不变时一定停在 idle；标签撤掉后不再动作。

const LIMITS = { maxAttempts: 2, maxIntakeRounds: 2, answerCloseConfidence: 0.8, implement: false };
const ENV_EVENTS = 3;

const verdict = (kind, extra = {}) => ({ verdict: kind, confidence: 0.9, duplicateOf: null, risk: null, reply: 'r', summary: 's', injection: false, ...extra });
const VERDICTS = [
    verdict('answer'),
    verdict('answer', { confidence: 0.5 }),
    verdict('needs-info'),
    verdict('duplicate', { duplicateOf: 2 }),
    verdict('duplicate', { duplicateOf: 2, confidence: 0.5 }),
    verdict('actionable'),
    verdict('escalate'),
    verdict('answer', { injection: true }),
];

/** 每个动作可能的结果。 */
function outcomesOf(action, model) {
    switch (action.type) {
        case 'start': return [{ kind: 'issue', number: 1 }];
        case 'claim': return [{ won: true }, { won: false, reason: 'x' }];
        // intake 读到的作者的话：就是当时 GitHub 上的
        case 'intake': return [{ ok: false, error: 'e' }, { ok: false, fatal: true, code: 'D813' }, ...VERDICTS.map(entry => ({ ok: true, verdict: entry, tokens: 1, authorSeenAt: model.facts.lastAuthorAt }))];
        case 'reply': return [{ ok: true, at: stamp(model.clock) }, { ok: false, error: 'e' }];
        case 'close': return [{ closed: true }, { closed: false, blockedBy: ['guard'] }, { closed: false, error: 'e' }];
        default: return [{}];
    }
}

const stamp = clock => String(clock).padStart(2, '0');
const closable = entry => entry && ['duplicate', 'answer'].includes(entry.verdict) && entry.confidence >= LIMITS.answerCloseConfidence;
const valid = facts => facts.trigger?.byMaintainer === true;

/** 外部事件：各种标签变化、开关、作者回复。时间用两位数字的字符串，按字典序比较。 */
function envEvents(model) {
    const { facts, clock } = model;
    const at = stamp(clock + 1);
    const next = patch => ({ ...model, clock: clock + 1, budget: model.budget - 1, facts: { ...facts, ...patch } });
    return [
        next({ trigger: null }),
        next({ trigger: { at, by: 'maintainer', byMaintainer: true } }),
        next({ trigger: { at, by: 'stranger', byMaintainer: false } }),
        next({ open: !facts.open }),
        next({ lastAuthorAt: at }),
    ];
}

/** 系统的一步：decide 出动作，按每种结果 reduce。顺带记下“这一次触发里回复成功过没有”（幽灵变量）。 */
function systemSteps(model) {
    const action = decide(model.item, model.facts);
    if (action.type === 'idle') return { action, next: [] };
    return {
        action,
        next: outcomesOf(action, model).map(outcome => {
            const item = reduce(model.item, action, outcome, model.facts, LIMITS);
            const repliedNow = action.type === 'reply' && outcome.ok === true;
            const replied = action.type === 'start' ? false : model.replied || repliedNow;
            // 幽灵变量：这一次触发里交给 intake 看过的作者最后一条话
            const seenNow = action.type === 'intake' && outcome.ok ? outcome.authorSeenAt : undefined;
            const lastSeenAuthor = action.type === 'start' ? null : seenNow !== undefined && seenNow !== null && !(model.lastSeenAuthor && model.lastSeenAuthor > seenNow) ? seenNow : model.lastSeenAuthor;
            return { ...model, item, replied, lastSeenAuthor };
        }),
    };
}

const keyOf = model => JSON.stringify([model.item && { ...model.item, tokens: 0 }, model.facts, model.replied, model.budget, model.lastSeenAuthor]);

function explore() {
    const initial = { item: null, facts: { trigger: null, open: true, lastAuthorAt: null }, replied: false, lastSeenAuthor: null, budget: ENV_EVENTS, clock: 0 };
    const seen = new Set([keyOf(initial)]);
    const queue = [initial];
    const violations = [];
    const check = (condition, message, model) => {
        if (!condition && violations.length < 5) violations.push(`${message}：${keyOf(model)}`);
    };
    while (queue.length > 0) {
        const model = queue.shift();
        const { action, next } = systemSteps(model);
        if (WRITE_ACTIONS.has(action.type)) check(valid(model.facts) && model.facts.open, `${action.type} 在触发无效或条目关着时发出`, model);
        if (action.type === 'close') check(model.replied && closable(model.item.verdict), '没有回复过、或结论不能关就关闭', model);
        // 等作者时只有作者说了 intake 没看过的话才再判（触发之前的旧评论不算；代理在跑时作者补的算）
        const authorSaidMore = model.facts.lastAuthorAt !== null && (model.lastSeenAuthor === null || model.facts.lastAuthorAt > model.lastSeenAuthor);
        if (model.item?.phase === 'author-wait' && valid(model.facts) && model.facts.open && model.facts.trigger.at === model.item.trigger.at && authorSaidMore) {
            check(action.type === 'reintake', '作者说了 intake 没看过的话却不再判', model);
        }
        if (action.type === 'reintake') check(model.facts.lastAuthorAt !== null && (model.lastSeenAuthor === null || model.facts.lastAuthorAt > model.lastSeenAuthor), '作者没有新的话就再判', model);
        if (!valid(model.facts) && !(model.item && ACTIVE_PHASES.has(model.item.phase))) check(action.type === 'idle', '触发无效、条目没在进行中还在动作', model);
        for (const successor of next) {
            check(successor.item.attempts <= LIMITS.maxAttempts, '重试超过上限', successor);
            check(successor.item.intakeRounds <= LIMITS.maxIntakeRounds, '判断轮数超过上限', successor);
        }
        const successors = [...next, ...(model.budget > 0 ? envEvents(model) : [])];
        for (const successor of successors) {
            const key = keyOf(successor);
            if (seen.has(key)) continue;
            seen.add(key);
            queue.push(successor);
        }
    }
    return { states: seen, violations };
}

/** 外部不动时，系统自己走的步数有上限（没有环）：从每个状态起，任意结果序列都在 limit 步内停在 idle。 */
function longestSystemRun(model, limit, memo = new Map()) {
    const key = keyOf(model);
    if (memo.has(key)) return memo.get(key);
    if (limit === 0) return Number.POSITIVE_INFINITY;
    memo.set(key, Number.POSITIVE_INFINITY);
    const { next } = systemSteps(model);
    const longest = next.length === 0 ? 0 : 1 + Math.max(...next.map(successor => longestSystemRun(successor, limit - 1, memo)));
    memo.set(key, longest);
    return longest;
}

describe('aeolian item machine (bounded exhaustive model)', () => {
    const { states, violations } = explore();

    it('explores the whole bounded space', () => {
        // 走完了才算数：BFS 的队列清空，状态数有限（ENV_EVENTS 限住外部事件的次数）
        expect(states.size).toBeGreaterThan(1000);
    });

    it('keeps every promise in the file header', () => {
        expect(violations).toEqual([]);
    });

    it('always settles when nothing outside changes', () => {
        const memo = new Map();
        let worst = 0;
        for (const key of states) {
            const [item, facts, replied, , lastSeenAuthor] = JSON.parse(key);
            const steps = longestSystemRun({ item, facts, replied, lastSeenAuthor, budget: 0, clock: 99 }, 40, memo);
            worst = Math.max(worst, steps);
        }
        expect(worst).toBeLessThan(40);
    });
});

describe('aeolian item machine (examples)', () => {
    const maintainer = { at: '01', by: 'm', byMaintainer: true };
    const facts = { trigger: maintainer, open: true, lastAuthorAt: null };
    const run = (item, outcomes) => {
        let current = item;
        const actions = [];
        for (const outcome of outcomes) {
            const action = decide(current, facts);
            actions.push(action.type);
            current = reduce(current, action, outcome, facts, LIMITS);
        }
        return { item: current, actions };
    };

    it('answers and closes a confident user error', () => {
        const { item, actions } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: VERDICTS[0], tokens: 10 }, { ok: true }, { closed: true }]);
        expect(actions).toEqual(['start', 'claim', 'intake', 'reply', 'close']);
        expect(item.phase).toBe('done');
        expect(item.tokens).toBe(10);
    });

    it('replies but waits for a maintainer when the answer is not confident', () => {
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: VERDICTS[1] }, { ok: true }]);
        expect(item.phase).toBe('waiting');
        expect(decide(item, facts).type).toBe('idle');
    });

    it('parks actionable issues for a maintainer while implementation is off', () => {
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: VERDICTS.find(entry => entry.verdict === 'actionable') }]);
        expect(item).toMatchObject({ phase: 'waiting', code: 'D812' });
    });

    it('judges again only on author words intake has not read yet', () => {
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: VERDICTS[2], authorSeenAt: '03' }, { ok: true, at: '05' }]);
        expect(item).toMatchObject({ phase: 'author-wait', seenAuthorAt: '03' });
        // 触发之前说过、intake 已经读过的不算；代理在跑时（回复之前）作者补的算
        expect(decide(item, { ...facts, lastAuthorAt: '03' }).type).toBe('idle');
        expect(decide(item, { ...facts, lastAuthorAt: '04' }).type).toBe('reintake');
    });

    it('closes duplicates only with enough confidence', () => {
        const unsure = VERDICTS.find(entry => entry.verdict === 'duplicate' && entry.confidence < LIMITS.answerCloseConfidence);
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: unsure }, { ok: true, at: '02' }]);
        expect(item.phase).toBe('waiting');
    });

    it('re-claims and re-judges after the author answers a needs-info reply', () => {
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: VERDICTS[2] }, { ok: true }]);
        expect(item.phase).toBe('author-wait');
        const answered = { ...facts, lastAuthorAt: '05' };
        expect(decide(item, answered).type).toBe('reintake');
        const again = reduce(item, { type: 'reintake' }, {}, answered, LIMITS);
        expect(again.phase).toBe('new');
        expect(decide(again, answered).type).toBe('claim');
    });

    it('starts over when a maintainer re-adds the label', () => {
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }, { ok: true, verdict: VERDICTS.find(entry => entry.verdict === 'escalate') }]);
        expect(item.phase).toBe('waiting');
        expect(decide(item, { ...facts, trigger: { at: '09', by: 'm', byMaintainer: true } }).type).toBe('start');
    });

    it('stops when the label is removed mid-flight', () => {
        const { item } = run(null, [{ kind: 'issue', number: 7 }, { won: true }]);
        const action = decide(item, { ...facts, trigger: null });
        expect(action.type).toBe('stop');
        expect(reduce(item, action, {}, facts, LIMITS).phase).toBe('stopped');
    });
});
