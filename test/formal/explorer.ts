import { setImmediate as scheduleImmediate } from 'node:timers';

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

// 在模型启用假时钟前保存真实调度器，穷举器让出事件循环不依赖模型推进时间。
const yieldToRunner = scheduleImmediate;

export interface FormalAction<S> {
    /** 动作的名字。同一个状态下不能重名；重放时按名字找回这个动作。 */
    label: string;
    run: (system: S) => void | Promise<void>;
}

export interface FormalModel<S, O> {
    name: string;
    /** 建一份全新的被检查对象。每条路径重放前调用一次，模块级状态需用复位接口清空或 vi.resetModules 后重新 import。 */
    setup: () => S | Promise<S>;
    teardown?: (system: S) => void | Promise<void>;
    /** 当前状态下能做的动作。顺序和名字必须只取决于状态。 */
    actions: (system: S) => FormalAction<S>[];
    /** 同名动作在所有状态下是同一个操作，只读取 run 的实参，不捕获某条路径的队列、请求或计时器。 */
    reusableActions?: boolean;
    /** 能决定后续行为的观察值，必须能 JSON.stringify。 */
    observe: (system: S) => O;
    /** observe 只读、无副作用时，重放已检查的前缀不用反复构造快照。 */
    pureObservation?: boolean;
    /** 枚举动作、检查不变量和转移都不改变系统时，可用刚展开的实例做第一项活性检查。 */
    reuseForLiveness?: boolean;
    /**
     * 只对不改变系统的动作返回 true（包括指纹之外的内部状态和后续检查会读的字段）。
     * 该边仍照常执行和检查。前后指纹也相同，才允许下一条同源出边省去重放前缀。
     */
    isStutter?: (before: O, label: string, after: O) => boolean;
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
    // 只缓存操作，不缓存系统、观察值或执行结果。可用动作仍按每个新状态各自枚举。
    const operations = model.reusableActions ? new Map<string, FormalAction<S>>() : null;
    let transitions = 0;
    let exhausted = true;
    const transitionsToCheck = Object.entries(model.transitions ?? {});
    const invariants = Object.entries(model.invariants);
    const eventual = Object.entries(model.eventually ?? {});
    const reuseFirst = model.reuseForLiveness && model.pureObservation && eventual.length > 0;
    const remaining = reuseFirst ? eventual.slice(1) : eventual;
    const checkLiveness = async (system: S, path: string[], [name, { drive, holds }]: typeof eventual[number]) => {
        await drive(system);
        const settled = model.observe(system);
        const problem = holds(settled, system);
        if (problem) throw new FormalViolation(model.name, name, problem, [...path, '（自己跑完）'], settled);
    };
    // 同一状态的出边共用前缀，到访问这条边时才拼路径。宽层只保留每个新状态的一条路径。
    type Branch = { path: string[]; labels: string[] };
    let frontier: Branch[] = [];
    function* paths(depth: number) {
        if (depth === 0) yield { path: [] as string[], hasSibling: false };
        for (const { path, labels } of frontier) {
            for (let i = 0; i < labels.length; i += 1) {
                yield { path: [...path, labels[i]], hasSibling: i + 1 < labels.length };
            }
        }
    }

    // 连续自环共用的是同一条前缀。保留它原来的快照，避免自环覆盖上一步的不可枚举记录。
    type Prefix = { system: S; before: O };
    const replay = async (path: string[], prefix?: Prefix) => {
        const system = prefix ? prefix.system : await model.setup();
        try {
            if (!prefix) {
                for (let index = 0; index < path.length - 1; index += 1) {
                    if (!model.pureObservation) model.observe(system);
                    await findAction(system, path, index).run(system);
                }
            }
            const before = prefix ? prefix.before : model.observe(system);
            if (!path.length) return { system, before, after: before };
            await findAction(system, path, path.length - 1).run(system);
            return { system, before, after: model.observe(system) };
        } catch (error) {
            await model.teardown?.(system);
            throw error;
        }
    };

    const findAction = (system: S, path: string[], index: number) => {
        const label = path[index];
        const action = operations ? operations.get(label) : model.actions(system).find(candidate => candidate.label === label);
        if (!action) throw new Error(`[formal] ${model.name}：重放时找不到动作「${label}」，actions() 不是只由状态决定的（路径 ${path.join(' → ')}）`);
        return action;
    };

    // 不能让复用中的实例跨过事件循环的让出点。
    const shouldYield = () => model.pureObservation && transitions > 0 && transitions % 2048 === 0;
    for (let depth = 0; depth <= model.maxDepth; depth += 1) {
        const next: Branch[] = [];
        let prefix: Prefix | undefined;
        for (const { path, hasSibling } of paths(depth)) {
            // 仅用微任务驱动的长模型也要给测试超时、取消和进度上报留出事件循环。
            if (shouldYield()) {
                await new Promise<void>(resolve => { yieldToRunner(resolve); });
            }
            const { system, before, after } = await replay(path, prefix);
            prefix = undefined;
            try {
                if (path.length > 0) {
                    transitions += 1;
                    for (const [name, check] of transitionsToCheck) {
                        const problem = check(before, path[path.length - 1], after);
                        if (problem) throw new FormalViolation(model.name, name, problem, path, after);
                    }
                }
                const fingerprint = JSON.stringify(after);
                if (seen.has(fingerprint)) {
                    // 只有自环可复用。到达另一个已见状态的边（包括汇合的两种顺序）也必须从头重放。
                    if (hasSibling && model.pureObservation && model.isStutter && !shouldYield()
                        && model.isStutter(before, path[path.length - 1], after)
                        && JSON.stringify(before) === fingerprint) {
                        prefix = { system, before };
                    }
                    continue;
                }
                seen.add(fingerprint);
                if (seen.size > maxStates) {
                    throw new Error(`[formal] ${model.name}：状态数超过 ${maxStates}，检查 observe() 里有没有只增不减的值`);
                }
                for (const [name, check] of invariants) {
                    const problem = check(after, system);
                    if (problem) throw new FormalViolation(model.name, name, problem, path, after);
                }
                const actions = model.actions(system);
                const labels = actions.map(action => action.label);
                if (operations) {
                    for (const action of actions) {
                        if (!operations.has(action.label)) operations.set(action.label, action);
                    }
                }
                if (new Set(labels).size !== labels.length) {
                    throw new Error(`[formal] ${model.name}：同一个状态下动作重名：${labels.join('、')}`);
                }
                if (labels.length > 0) {
                    if (depth < model.maxDepth) next.push({ path, labels });
                    else exhausted = false;
                }
                // 已经记录所有出边，之后不再读这个实例。每个 drive 仍然独占一份系统。
                if (reuseFirst) await checkLiveness(system, path, eventual[0]!);
            } finally {
                if (!prefix) await model.teardown?.(system);
            }
            for (const property of remaining) {
                const fresh = await replay(path);
                try {
                    await checkLiveness(fresh.system, path, property);
                } finally {
                    await model.teardown?.(fresh.system);
                }
            }
        }
        if (!next.length) break;
        frontier = next;
    }
    // 最后一层出现过还能继续做动作的新状态，就是没走完；最后一层全是见过的状态（或循环提前结束）才算穷尽。
    return { states: seen.size, transitions, exhausted };
};
