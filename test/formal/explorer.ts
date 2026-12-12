// test/formal/explorer.ts
// 有界穷举检查器：把一个模块的真实代码当成状态机，按动作表穷举到给定深度内所有能走到的状态，逐个核对不变量。
// 和单测的区别：单测走作者想到的几条顺序，这里走全部顺序（含作者没想到的交错），出错时给出最短的那条动作序列。
//
// 被检查的模块多半把状态藏在闭包和模块变量里，克隆不了，所以每条路径都从头重放：setup() 建一份新的，再把路径上的
// 动作依次做一遍。observe() 给出的观察值相同的两个状态当成同一个状态，只展开一次；按广度优先走，第一次到达时路径最短，
// 所以在深度上限内不会漏状态。观察值要包含所有影响后续行为的东西（漏了会少查），又不能包含只增不减的计数（多了查不完）。
// 模块把状态藏起来、观察值只能靠模型自己记账时，一次“按说什么都不该变”的调用若改坏了藏着的状态，会被并回调用前的
// 状态而不展开：这种模型在观察值里再记上最近一次调用的动作名（见 syncCoordinator 的模型）。
//
// 怎么写一个模型、哪些模块必须有模型，见 AGENTS.md 的“形式化检查”和 dev/dedicatus/formalModels.mjs。

export interface FormalAction<S> {
    /** 动作的名字。同一个状态下不能重名；重放时按名字找回这个动作。 */
    label: string;
    run: (system: S) => void | Promise<void>;
}

export interface FormalModel<S, O> {
    name: string;
    /** 建一份全新的被检查对象。每条路径重放前调用一次，模块级状态要在这里清掉（vi.resetModules 后重新 import）。 */
    setup: () => S | Promise<S>;
    teardown?: (system: S) => void | Promise<void>;
    /** 当前状态下能做的动作。顺序和名字必须只取决于状态。 */
    actions: (system: S) => FormalAction<S>[];
    /** 能决定后续行为的观察值，必须能 JSON.stringify。 */
    observe: (system: S) => O;
    /** 每个到达的状态都要成立。返回一句话说明哪里不对，成立时返回 null。 */
    invariants: Record<string, (observed: O, system: S) => string | null>;
    /** 每一步都要成立：做动作之前和之后的观察值。 */
    transitions?: Record<string, (before: O, label: string, after: O) => string | null>;
    /**
     * 活性：从每个到达的状态出发，不再有外部动作、只让它自己跑完（drive：放完计时器、等完挂起的 promise），
     * 最后必须停在 holds 认可的状态。用来抓“卡住不动”“永远忙”这一类。
     */
    eventually?: Record<string, { drive: (system: S) => void | Promise<void>; holds: (observed: O, system: S) => string | null }>;
    /** 路径最长多少步。 */
    maxDepth: number;
    /** 状态数上限，超过就报错：多半是观察值里混进了只增不减的东西。默认 20000。 */
    maxStates?: number;
}

export interface FormalResult {
    states: number;
    transitions: number;
    /** 深度上限内是不是已经没有新状态了（true 时结论对任意长的序列都成立）。 */
    exhausted: boolean;
}

export class FormalViolation extends Error {
    constructor(model: string, property: string, detail: string, public readonly trace: string[], observed: unknown) {
        super(`[formal] ${model}：${property} 不成立：${detail}\n  动作序列：${trace.length ? trace.join(' → ') : '（初始状态）'}\n  观察值：${JSON.stringify(observed)}`);
        this.name = 'FormalViolation';
    }
}

/** 穷举模型在 maxDepth 步以内能到达的所有状态；有性质不成立就抛 FormalViolation，带上最短的动作序列。 */
export const explore = async <S, O>(model: FormalModel<S, O>): Promise<FormalResult> => {
    const maxStates = model.maxStates ?? 20000;
    const seen = new Set<string>();
    let transitions = 0;
    let exhausted = true;
    let frontier: string[][] = [[]];

    /** 重放一条路径，交回最后一步之前和之后的观察值，以及停在那里的对象。 */
    const replay = async (path: string[]) => {
        const system = await model.setup();
        let before = model.observe(system);
        let after = before;
        try {
            for (const label of path) {
                const action = model.actions(system).find(candidate => candidate.label === label);
                if (!action) throw new Error(`[formal] ${model.name}：重放时找不到动作「${label}」，actions() 不是只由状态决定的（路径 ${path.join(' → ')}）`);
                before = after;
                await action.run(system);
                after = model.observe(system);
            }
        } catch (error) {
            await model.teardown?.(system);
            throw error;
        }
        return { system, before, after };
    };

    for (let depth = 0; depth <= model.maxDepth && frontier.length > 0; depth += 1) {
        const next: string[][] = [];
        for (const path of frontier) {
            const { system, before, after } = await replay(path);
            try {
                if (path.length > 0) {
                    transitions += 1;
                    for (const [name, check] of Object.entries(model.transitions ?? {})) {
                        const problem = check(before, path[path.length - 1], after);
                        if (problem) throw new FormalViolation(model.name, name, problem, path, after);
                    }
                }
                const fingerprint = JSON.stringify(after);
                if (seen.has(fingerprint)) continue;
                seen.add(fingerprint);
                if (seen.size > maxStates) {
                    throw new Error(`[formal] ${model.name}：状态数超过 ${maxStates}，检查 observe() 里有没有只增不减的值`);
                }
                for (const [name, check] of Object.entries(model.invariants)) {
                    const problem = check(after, system);
                    if (problem) throw new FormalViolation(model.name, name, problem, path, after);
                }
                const labels = model.actions(system).map(action => action.label);
                if (new Set(labels).size !== labels.length) {
                    throw new Error(`[formal] ${model.name}：同一个状态下动作重名：${labels.join('、')}`);
                }
                if (depth < model.maxDepth) next.push(...labels.map(label => [...path, label]));
                else if (labels.length > 0) exhausted = false;
            } finally {
                await model.teardown?.(system);
            }
            // 活性另起一份重放：drive 会把对象推走，不能和上面展开用的那份混用。
            for (const [name, { drive, holds }] of Object.entries(model.eventually ?? {})) {
                const fresh = await replay(path);
                try {
                    await drive(fresh.system);
                    const settled = model.observe(fresh.system);
                    const problem = holds(settled, fresh.system);
                    if (problem) throw new FormalViolation(model.name, name, problem, [...path, '（自己跑完）'], settled);
                } finally {
                    await model.teardown?.(fresh.system);
                }
            }
        }
        frontier = next;
    }
    // 最后一层出现过还能继续做动作的新状态，就是没走完；最后一层全是见过的状态（或循环提前结束）才算穷尽。
    return { states: seen.size, transitions, exhausted };
};
