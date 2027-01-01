import {
    createLocalMetadataFillQueue,
    type LocalMetadataFillOutcome,
    type LocalMetadataFillQueue,
} from '../../src/services/localMetadataFillQueue';
import type { FormalAction, FormalModel } from './explorer';

// test/formal/localMetadataFillQueueModel.ts
// 本地歌元数据后台补缺的队列（src/services/localMetadataFillQueue.ts）的有界穷举模型：三首歌各自入队、插队（预取下一首时
// prioritize，单独一遍，见 Variant）、正在跑的那首以 matched / no-match / failed 结束、重试计时器到点、放弃一首（还原那首时）、取消、关掉和打开
// （对应“开关全关 / 有一项打开”），这些动作的所有交错。放弃一首只动那一首：它在跑的 abort，不在等、没有重试，别的歌照常。
// 插队：插队的歌排在等着的最前面（后插的在前），有名额时先于没插队的开跑；只挪位置，失败次数和「放过一次」不从头算，正在跑的
// （没 abort）和等重试的不动，关着时不理；熔断、退避、计数的账照旧（插进来的歌和入队的一样算进这一轮）。名单就是整个插队的
// 位置：名单是空的（下一首里没有要补的本地歌）时，插队还在等的回到普通位置；开跑时是插队的那首被熔断撤回失败（或暂停里失败）
// 回去排队时，回到最前面。
// 要保证的是：同一首同时最多一次在跑，同时在跑的不超过并发数；空着名额又有能跑的歌时一定开跑；关着或取消之后不再开跑新的，
// 在跑的都被 abort（替身按约定 abort 之后不写库），等着的和重试计时器都清掉；no-match 不自己重试；failed 按次数退避重试，
// 连续三次之后不再重试；被 abort 的那次结果作废、不算失败。熔断（模型里阈值取 2）：连续失败的不同的歌到阈值就暂停（同一首再失败
// 不加长这一串），暂停时不开跑；这一串里没被放过的歌的失败撤回（不算进次数、不排重试，歌回去排队，撤回的名单如实告知），暂停里
// 了结的失败同样撤回；每首最多被放过一次（从外面重新入队、放弃、取消后重算）；中间有一次不是失败的结果就从头数；队列报的这一串
// 和规格记的账一致；这一串只在一轮补全之内累计（队列空闲时入队从头数）；取消、关掉结束暂停（手动解除 lift 和暂停到点走同一个
// resume，由单测查）。暂停按指数退避（模型里 1000 → 2000 封顶）：成功（matched / no-match）之前退避只增不减，不超过上限，
// 成功、取消、关掉、空闲时入队、这一轮结束时从头算。这一轮因为音源连不上结束（全部取消，不再暂停）：熔断时没有能撤回的，
// 并且撤回之后无事可做，或上一次暂停已经是上限；或者上限那一档的暂停满了两次（模型里 1000、2000、2000，然后结束）。暂停时
// 一定还有事可做：无事可做时暂停立刻结束；这一轮在上次熔断后没有任何回答就跑完了，也记作音源连不上而不是完成。进度：任何时候
// 0 ≤ completed ≤ total，total − completed 不少于在等的加没 abort 的在跑的。
// 放着不管：都失败、暂停照常放行时这一轮在有限步内结束，每首要么放弃（连续失败三次）要么没失败；曲库无限大（每次了结前都把
// 那首当新歌再入队，次数和「放过一次」都从头算，结束不靠它们）时也在有限步内以音源连不上结束，最多暂停三次；都成功、计时器
// 都到点时最终停下。
//
// process 换成替身：调用时记下来，交回一个由动作来了结的 promise。schedule 换成替身计时器，由动作来触发（暂停的计时器按时长认）。
// 每个动作之后等队列接收这一步的结果。连续失败次数、这一串失败、退避和这一轮怎么结束是模型自己按规格记的账。

const SONGS = ['a', 'b', 'c'] as const;
type Song = typeof SONGS[number];

/**
 * 哪些歌能做哪些动作。插队加进原来那一遍，状态数超过上限，走不完，所以分两遍：原来的一遍不插队；插队的一遍 a、b 入队，c 只插队
 * （也能放弃、开始播放时撤回插队、名单为空时回到普通位置），看插队的歌和没插队的歌谁先开跑、插队不重置次数、熔断和退避照旧、
 * 空闲时上一轮停下或连不上就不插队、熔断撤回时插队开跑的回到最前面。两遍各在自己的文件里，vitest 并行跑。几首插队之间后插的在前、
 * 名单换了之后旧的插队回到普通位置由单测
 * （test/unit/localLibrary/localMetadataFillQueuePriority.test.ts）查。
 * 插队的只有没放弃的歌（localMetadataFill.ts 的 selectSongsToFill 先筛过），所以模型里失败满三次的歌不再插队。
 */
export interface Variant {
    name: string;
    enqueue: readonly Song[];
    prioritize: readonly Song[];
    drop: readonly Song[];
    /** 有没有关掉和打开。 */
    toggle: boolean;
    /** 状态数上限：只是防止观察值里混进只增不减的值，按这一遍真实的状态数留余量。 */
    maxStates: number;
}
export const PLAIN: Variant = { name: 'localMetadataFillQueue', enqueue: SONGS, prioritize: [], drop: SONGS, toggle: true, maxStates: 150000 };
export const WITH_PRIORITY: Variant = { name: 'localMetadataFillQueue（插队）', enqueue: ['a', 'b'], prioritize: ['c'], drop: ['c'], toggle: true, maxStates: 300000 };
const CONCURRENCY = 2;
const MAX_FAILURES = 3;
const BREAKER_THRESHOLD = 2;
const PAUSE_MS = 1000;
const MAX_PAUSE_MS = 2000;
const pauseLength = (pauses: number) => Math.min(PAUSE_MS * 2 ** pauses, MAX_PAUSE_MS);
/** 上限那一档暂停满这么多次就结束这一轮（队列的默认值）。 */
const PAUSES_AT_MAX = 2;
const pausesAtMax = (pauses: number) => Array.from({ length: pauses }, (_, index) => pauseLength(index)).filter(length => length >= MAX_PAUSE_MS).length;
/** 这一轮最多暂停几次：上限之前的每一档各一次，加上上限那一档的次数。 */
const MAX_PAUSES = Array.from({ length: 8 }, (_, index) => pauseLength(index)).filter(length => length < MAX_PAUSE_MS).length + PAUSES_AT_MAX;

interface Run {
    song: Song;
    signal: AbortSignal;
    resolve: (outcome: LocalMetadataFillOutcome) => void;
}

interface Timer {
    callback: () => void;
    delayMs: number;
}

interface System {
    queue: LocalMetadataFillQueue;
    /** 每步稳定后取一次，只在下一次调用真实队列之前使用。 */
    state: ReturnType<LocalMetadataFillQueue['getState']>;
    runs: Run[];
    timers: Timer[];
    /** 按规格记的连续失败次数。 */
    failures: Record<Song, number>;
    /** 按规格记的整队连续失败：不同的歌，按先后，各记它在这一串里失败几次；是否在暂停；已被放过一次的歌。 */
    streak: Array<[Song, number]>;
    paused: boolean;
    forgivenOnce: Song[];
    /** 按规格记的：这一轮里上次成功以来暂停了几次（下一次暂停 pauseLength(pauses)），上一轮怎么结束的。 */
    pauses: number;
    lastEnd: 'finished' | 'stopped' | 'unreachable';
    /** 这一步里按规格退避可以从头算 / 这一轮因为音源连不上结束了。 */
    backoffReset: boolean;
    endedNow: boolean;
    /** 队列告知撤回的失败，和按规格该撤回的，对不上就记一笔。 */
    violations: string[];
    /** 这一步里开跑的歌。 */
    started: Song[];
    /** 按规格记的插队的歌：还在等着的，后插的在前。这一步开始时（含这一步插的）是哪些。 */
    urgent: readonly Song[];
    urgentBefore: readonly Song[];
    /** 这一步里插队的歌还能跑却在等，没插队的倒先开跑了。 */
    outOfTurn: string | null;
    /**
     * 按规格记的：最近一次从插队的位置开跑、还没有回答（matched / no-match）的歌。熔断撤回它的失败（或暂停里失败）时回到最前面；
     * 从普通位置再开跑、开始播放（unprioritize）、不在插队名单里了、放弃、取消、关掉、这一轮结束时忘掉。
     */
    startedUrgent: Song[];
    /** 这一步按规格该撤回的失败。 */
    expectForgiven?: Song[];
    drained?: boolean;
    /** 放着不管时排上并到点的暂停个数，和曲库无限大时有没有喂过新歌。 */
    pausesFired?: number;
    fed?: boolean;
}

interface Observed {
    enabled: boolean;
    paused: boolean;
    streak: Song[];
    forgivenOnce: Song[];
    /** 队列报的下一次暂停时长；按规格记的暂停次数（封顶到能区分是否已到上限）。 */
    backoff: number;
    pauses: number;
    violations: string[];
    pending: readonly string[];
    running: Array<{ song: Song; aborted: boolean }>;
    retry: string[];
    timers: number;
    failures: Record<Song, number>;
    urgent: Song[];
    startedUrgent: Song[];
    /**
     * 上一轮怎么结束的。插队那一遍才进指纹：空闲时插不插队看它；原来那一遍里它只影响下一轮记成什么，不进指纹（不改原来那一遍）。
     */
    lastEnd?: 'finished' | 'stopped' | 'unreachable';
    /** 不可枚举，不算进状态的指纹。 */
    started?: Song[];
    progress?: ReturnType<LocalMetadataFillQueue['getProgress']>;
    backoffReset?: boolean;
    endedNow?: boolean;
    outOfTurn?: string | null;
}

const setup = (): System => {
    const system = {
        runs: [],
        timers: [],
        failures: { a: 0, b: 0, c: 0 },
        streak: [],
        paused: false,
        forgivenOnce: [],
        pauses: 0,
        lastEnd: 'finished',
        backoffReset: false,
        endedNow: false,
        violations: [],
        started: [],
        urgent: [],
        urgentBefore: [],
        outOfTurn: null,
        startedUrgent: [],
    } as unknown as System;
    system.queue = createLocalMetadataFillQueue({
        process: (songId, signal) => new Promise<LocalMetadataFillOutcome>((resolve) => {
            system.started.push(songId as Song);
            system.runs.push({ song: songId as Song, signal, resolve });
        }),
        schedule: (callback, delayMs) => {
            const timer = { callback, delayMs };
            system.timers.push(timer);
            return () => {
                system.timers = system.timers.filter(candidate => candidate !== timer);
            };
        },
        now: () => 0,
        concurrency: CONCURRENCY,
        maxFailures: MAX_FAILURES,
        retryBaseMs: 1,
        breakerThreshold: BREAKER_THRESHOLD,
        breakerPauseMs: PAUSE_MS,
        breakerMaxPauseMs: MAX_PAUSE_MS,
        onFailuresForgiven: (failed) => {
            const songIds = failed.map(failure => failure.songId);
            const expected = system.expectForgiven ?? [];
            system.expectForgiven = undefined;
            if (songIds.join() !== expected.join()) {
                system.violations.push(`撤回了 ${songIds.join('、') || '无'}，按规格该撤回 ${expected.join('、') || '无'}`);
            }
        },
    });
    system.state = system.queue.getState();
    return system;
};

const step = async (system: System, act: () => void | Promise<void>) => {
    system.started = [];
    system.backoffReset = false;
    system.endedNow = false;
    system.urgentBefore = system.urgent;
    // 只有交回运行结果会排入 settle 微任务。其他动作同步完成，新启动的运行要等模型显式交回。
    const settled = act();
    if (settled) await settled;
    // 离开等着的（开跑、放弃、取消）就不再算插队的歌：之后再回来排队（重试到点、从外面入队）排在后面；熔断撤回的
    // 开跑时插队的那首例外（finish 里放回 urgent 的最前面）。
    system.state = system.queue.getState();
    const state = system.state;
    system.outOfTurn = null;
    if (system.urgentBefore.length || system.urgent.length || system.startedUrgent.length) {
        system.urgent = system.urgent.filter(song => state.pendingSongIds.includes(song));
        if (system.started.length) {
            const urgentBefore = system.urgentBefore.concat(system.urgent);
            const jumped = system.started.filter(song => !urgentBefore.includes(song));
            const waiting = system.urgent.filter(song => !state.runningSongIds.includes(song));
            system.outOfTurn = jumped.length > 0 && waiting.length > 0 ? `${jumped.join('、')} 开跑了，插队的 ${waiting.join('、')} 还在等` : null;
            system.started.forEach((song) => {
                system.startedUrgent = system.startedUrgent.filter(candidate => candidate !== song);
                if (urgentBefore.includes(song)) system.startedUrgent.push(song);
            });
        }
    }
    // 无事可做：暂停立刻结束；上次熔断后没有回答就跑完的这一轮记作音源连不上。
    if (isIdle(system)) {
        system.paused = false;
        if (system.lastEnd === 'finished' && system.pauses > 0) system.lastEnd = 'unreachable';
    }
};

/** 这一轮因为音源连不上结束：全部取消。 */
const endUnreachable = (system: System) => {
    resetLedger(system);
    system.lastEnd = 'unreachable';
    system.endedNow = true;
};

const firePause = (system: System, timer: Timer) => {
    system.timers = system.timers.filter(candidate => candidate !== timer);
    if (pausesAtMax(system.pauses) >= PAUSES_AT_MAX) endUnreachable(system);
    else system.paused = false;
    timer.callback();
};

const resetLedger = (system: System) => {
    SONGS.forEach(song => { system.failures[song] = 0; });
    system.urgent = [];
    system.startedUrgent = [];
    system.streak = [];
    system.paused = false;
    system.forgivenOnce = [];
    system.pauses = 0;
    system.backoffReset = true;
};

const isIdle = (system: System) => {
    const state = system.state;
    return state.pendingSongIds.length === 0 && state.runningSongIds.length === 0 && state.retrySongIds.length === 0;
};

/** 撤回了失败、回去排队的歌里开跑时是插队的：按撤回的先后放回插队的最前面（还在不在等着由 step 按队列筛）。 */
const backToFront = (system: System, sentBack: readonly Song[]) => {
    const front = sentBack.filter((song, index) => system.startedUrgent.includes(song) && sentBack.indexOf(song) === index);
    system.urgent = [...front, ...system.urgent.filter(song => !front.includes(song))];
};

const finish = (system: System, run: Run, outcome: LocalMetadataFillOutcome) => {
    system.runs = system.runs.filter(candidate => candidate !== run);
    if (!run.signal.aborted) {
        if (outcome !== 'failed') {
            system.startedUrgent = system.startedUrgent.filter(song => song !== run.song);
            system.failures[run.song] = 0;
            system.streak = [];
            system.pauses = 0;
            system.backoffReset = true;
        } else if (system.paused && !system.forgivenOnce.includes(run.song)) {
            system.expectForgiven = [run.song];
            system.forgivenOnce.push(run.song);
            backToFront(system, [run.song]);
        } else {
            system.failures[run.song] += 1;
            if (!system.paused) {
                const entry = system.streak.find(([song]) => song === run.song);
                if (entry) entry[1] += 1;
                else system.streak.push([run.song, 1]);
                if (system.streak.length >= BREAKER_THRESHOLD) {
                    const forgiven: Song[] = [];
                    system.streak.forEach(([song, times]) => {
                        if (system.forgivenOnce.includes(song)) return;
                        system.forgivenOnce.push(song);
                        system.failures[song] = Math.max(0, system.failures[song] - times);
                        for (let index = 0; index < times; index += 1) forgiven.push(song);
                    });
                    system.streak = [];
                    // 撤回之后还有没有事可做：别的在跑的（含已 abort 的）、在等的、重试，和这一首自己的重试。
                    const state = system.state;
                    const ownRetry = system.failures[run.song] < MAX_FAILURES && state.enabled && !state.pendingSongIds.includes(run.song);
                    const busy = system.runs.length > 0 || state.pendingSongIds.length > 0 || state.retrySongIds.length > 0 || ownRetry;
                    if (forgiven.length === 0 && (!busy || (system.pauses > 0 && pauseLength(system.pauses - 1) >= MAX_PAUSE_MS))) {
                        endUnreachable(system);
                    } else {
                        system.expectForgiven = forgiven.length > 0 ? forgiven : undefined;
                        system.paused = true;
                        system.pauses += 1;
                        backToFront(system, forgiven);
                    }
                }
            }
        }
    }
    run.resolve(outcome);
    // queue.start 直接在这份 Promise 上注册 settle，它会先于 step 的续体运行。
    return Promise.resolve();
};

const isPauseTimer = (timer: { delayMs: number }) => timer.delayMs >= PAUSE_MS;

const actionsFor = (variant: Variant) => (source: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = variant.enqueue.map(song => ({
        label: `enqueue ${song}`,
        run: system => step(system, () => {
            if (system.state.enabled) {
                // 空闲时入队是新的一轮：这一串和退避从头算。
                if (isIdle(system)) {
                    system.streak = [];
                    system.pauses = 0;
                    system.backoffReset = true;
                }
                system.lastEnd = 'finished';
                system.failures[song] = 0;
                system.forgivenOnce = system.forgivenOnce.filter(candidate => candidate !== song);
            }
            system.queue.enqueue([song]);
        }),
    }));
    variant.prioritize.filter(song => source.failures[song] < MAX_FAILURES).forEach(song => list.push({
        label: `prioritize ${song}`,
        run: system => step(system, () => {
            // 名单就是整个插队的位置：之前插队、这次不在名单里的回到普通位置，在跑的也不再算插队开跑的（插队的只有 c，
            // 这里不会有）。
            system.urgent = system.urgent.filter(candidate => candidate === song);
            system.startedUrgent = system.startedUrgent.filter(candidate => candidate === song);
            system.urgentBefore = system.urgent;
            const state = system.state;
            const live = system.runs.some(run => run.song === song && !run.signal.aborted);
            // 空闲（abort 了还没了结的不算在跑）且上一轮是停下或连不上结束的：不插队，不开新的一轮。
            const underWay = state.pendingSongIds.length > 0 || state.retrySongIds.length > 0
                || system.runs.some(run => !run.signal.aborted);
            if (state.enabled && (underWay || system.lastEnd === 'finished') && !live && !state.retrySongIds.includes(song)) {
                // 加进等着的才算这一轮的一首：空闲时是新的一轮（这一串和退避从头算）。失败次数和「放过一次」不动。
                if (!state.pendingSongIds.includes(song)) {
                    if (isIdle(system)) {
                        system.streak = [];
                        system.pauses = 0;
                        system.backoffReset = true;
                    }
                    system.lastEnd = 'finished';
                }
                system.urgent = [song];
                system.urgentBefore = system.urgent;
            }
            system.queue.prioritize([song]);
        }),
    }));
    // 插队的歌开始播了：撤回插队的位置（排到等着的最后面），只撤位置；它在跑的那次也不再算插队开跑的。
    variant.prioritize.forEach(song => list.push({
        label: `unprioritize ${song}`,
        run: system => step(system, () => {
            system.urgent = system.urgent.filter(candidate => candidate !== song);
            system.urgentBefore = system.urgent;
            system.startedUrgent = system.startedUrgent.filter(candidate => candidate !== song);
            system.queue.unprioritize([song]);
        }),
    }));
    // 下一首里没有要补的本地歌：插队名单是空的，之前插队还在等的都回到普通位置（排到最后），在跑的那次也不再算插队开跑的
    // （和开始播放一样，熔断撤回时回普通位置）。
    if (variant.prioritize.length > 0) {
        list.push({
            label: 'prioritize none',
            run: system => step(system, () => {
                system.urgent = [];
                system.urgentBefore = [];
                system.startedUrgent = [];
                system.queue.prioritize([]);
            }),
        });
    }
    source.runs.forEach(({ song }) => {
        (['matched', 'no-match', 'failed'] as const).forEach(outcome => list.push({
            label: `${song} ${outcome}`,
            run: target => step(target, () => {
                const current = target.runs.find(candidate => candidate.song === song);
                if (!current) throw new Error(`没有在跑的 ${song}`);
                return finish(target, current, outcome);
            }),
        }));
    });
    source.timers.forEach((entry, index) => {
        const pause = isPauseTimer(entry);
        list.push({
            label: pause ? 'pause over' : `fire timer ${index}`,
            run: system => step(system, () => {
                const timer = pause ? system.timers.find(isPauseTimer) : system.timers[index];
                if (!timer || isPauseTimer(timer) !== pause) throw new Error('重放时计时器不匹配');
                if (pause) {
                    firePause(system, timer);
                    return;
                }
                system.timers = system.timers.filter(candidate => candidate !== timer);
                timer.callback();
            }),
        });
    });
    const reset = (system: System) => {
        if (!isIdle(system)) system.lastEnd = 'stopped';
        resetLedger(system);
    };
    variant.drop.forEach(song => list.push({
        label: `drop ${song}`,
        run: system => step(system, () => {
            system.failures[song] = 0;
            system.streak = system.streak.filter(([candidate]) => candidate !== song);
            system.forgivenOnce = system.forgivenOnce.filter(candidate => candidate !== song);
            system.startedUrgent = system.startedUrgent.filter(candidate => candidate !== song);
            system.queue.drop([song]);
        }),
    }));
    list.push({ label: 'cancel', run: system => step(system, () => { reset(system); system.queue.cancel(); }) });
    if (variant.toggle) {
        list.push({
            label: source.state.enabled ? 'disable' : 'enable',
            run: system => step(system, () => {
                const enabled = system.state.enabled;
                if (enabled) reset(system);
                system.queue.setEnabled(!enabled);
            }),
        });
    }
    return list;
};

const observeFor = (variant: Variant) => (system: System): Observed => {
    const state = system.queue.getState();
    const violations = [...system.violations];
    if (system.expectForgiven) violations.push(`按规格该撤回 ${system.expectForgiven.join('、')}，队列没说`);
    if (state.paused !== system.paused) violations.push(`队列${state.paused ? '' : '没'}在暂停，按规格${system.paused ? '' : '不'}该暂停`);
    const ledger = system.streak.map(([song]) => song);
    if (state.streak.join() !== ledger.join()) violations.push(`队列记的这一串是 ${state.streak.join('、') || '无'}，按规格是 ${ledger.join('、') || '无'}`);
    if (state.backoffMs !== pauseLength(system.pauses)) {
        violations.push(`队列的下一次暂停 ${state.backoffMs}，按规格 ${pauseLength(system.pauses)}`);
    }
    const progress = system.queue.getProgress();
    if (progress.lastEnd !== system.lastEnd) violations.push(`队列说上一轮 ${progress.lastEnd}，按规格 ${system.lastEnd}`);
    const observed: Observed = {
        enabled: state.enabled,
        paused: state.paused,
        streak: ledger,
        forgivenOnce: [...system.forgivenOnce].sort(),
        backoff: state.backoffMs,
        pauses: Math.min(system.pauses, 2),
        violations,
        pending: state.pendingSongIds,
        running: system.runs.map(run => ({ song: run.song, aborted: run.signal.aborted })),
        retry: [...state.retrySongIds].sort(),
        timers: system.timers.filter(timer => !isPauseTimer(timer)).length,
        failures: { ...system.failures },
        urgent: [...system.urgent],
        startedUrgent: [...system.startedUrgent],
        ...(variant.prioritize.length > 0 ? { lastEnd: system.lastEnd } : {}),
    };
    Object.defineProperty(observed, 'started', { value: [...system.started], enumerable: false });
    Object.defineProperty(observed, 'progress', { value: { ...progress }, enumerable: false });
    Object.defineProperty(observed, 'backoffReset', { value: system.backoffReset, enumerable: false });
    Object.defineProperty(observed, 'endedNow', { value: system.endedNow, enumerable: false });
    Object.defineProperty(observed, 'outOfTurn', { value: system.outOfTurn, enumerable: false });
    return observed;
};

/** 放着不管：在跑的都以 outcome 了结、计时器（暂停的也算）都到点，直到没有事可做。 */
const drain = (outcome: LocalMetadataFillOutcome, fresh = false) => async (system: System) => {
    system.pausesFired = 0;
    // 开始放着不管之前就排着的暂停不算：它可能早于一次回答（回答之后退避从头算）。
    const before = new Set(system.timers);
    let feeding = fresh;
    for (let guard = 0; guard < 300; guard += 1) {
        if (system.fed && system.lastEnd === 'unreachable') feeding = false;
        const run = system.runs[0];
        if (run) {
            // 曲库无限大：每了结一次之前，三首都当新歌再入队（次数和「放过一次」从头算，在跑的排进在等的），直到这一轮结束。
            if (feeding && !run.signal.aborted && system.state.enabled) {
                system.fed = true;
                await step(system, () => {
                    if (isIdle(system)) {
                        system.streak = [];
                        system.pauses = 0;
                        system.backoffReset = true;
                    }
                    SONGS.forEach((song) => {
                        system.failures[song] = 0;
                        system.forgivenOnce = system.forgivenOnce.filter(candidate => candidate !== song);
                    });
                    system.lastEnd = 'finished';
                    system.queue.enqueue(SONGS);
                });
            }
            await step(system, () => finish(system, run, outcome));
            continue;
        }
        const timer = system.timers[0];
        if (timer) {
            await step(system, () => {
                if (isPauseTimer(timer)) {
                    if (!before.has(timer)) system.pausesFired! += 1;
                    firePause(system, timer);
                    return;
                }
                system.timers = system.timers.filter(candidate => candidate !== timer);
                timer.callback();
            });
            continue;
        }
        system.drained = true;
        return;
    }
};

const completedOutcome = (label: string): { song: Song; outcome: string } | null => {
    const match = /^([abc]) (matched|no-match|failed)$/.exec(label);
    return match ? { song: match[1] as Song, outcome: match[2] } : null;
};

/**
 * 只认不会结束运行、触发计时器或重置整轮的局部空操作。还要由探索器核对完整指纹。
 * started、urgentBefore 等单步记录在下一步入口重建；进度不进指纹，单独核对。
 * 取消、开关、计时器、运行结束即使指纹相同也不能共用：可能清掉退避、改变计时器次序或换了 signal。
 */
const isStutter = (before: Observed, label: string, after: Observed) => {
    if (after.started?.length || after.backoffReset || after.endedNow || after.outOfTurn) return false;
    const song = label.slice(-1) as Song;
    let candidate = false;
    if (label.startsWith('enqueue ')) {
        // 已在等，且没有失败、放过一次或重试的账要清。
        candidate = !before.enabled || (before.pending.includes(song) && !before.failures[song]
            && !before.forgivenOnce.includes(song) && !before.retry.includes(song));
    } else if (label.startsWith('drop ')) {
        // 只放弃没在队里的歌，不 abort、不撤计时器，也不让空队列重新记结束时间。
        candidate = before.progress!.active && !before.pending.includes(song) && !before.retry.includes(song)
            && !before.running.some(run => run.song === song) && !before.streak.includes(song)
            && !before.failures[song] && !before.forgivenOnce.includes(song)
            && !before.startedUrgent.includes(song);
    } else if (label === 'unprioritize c' || label === 'prioritize none') {
        candidate = !before.urgent.length && !before.startedUrgent.length;
    } else if (label === 'prioritize c') {
        // 插队模型只有 c 能插队，不会顺便撤掉别的歌。
        candidate = !before.enabled || before.retry.includes('c')
            || before.running.some(run => run.song === 'c' && !run.aborted);
    }
    return candidate && JSON.stringify(before.progress) === JSON.stringify(after.progress);
};

/** 一遍模型：交给 explore()，两遍各在自己的文件里跑（localMetadataFillQueue*.model.test.ts），vitest 并行跑这两个文件。 */
export const fillQueueModel = (variant: Variant): FormalModel<System, Observed> => ({
    name: variant.name,
    maxDepth: 40,
    maxStates: variant.maxStates,
    setup,
    actions: actionsFor(variant),
    pureObservation: true,
    reusableActions: true,
    reuseForLiveness: true,
    isStutter,
    observe: observeFor(variant),
    invariants: {
        '同一首同时最多一次在跑': ({ running }) => {
            const songs = running.map(run => run.song);
            return new Set(songs).size === songs.length ? null : `同时在跑：${songs.join('、')}`;
        },
        '同时在跑的不超过并发数': ({ running }) => (running.length <= CONCURRENCY ? null : `${running.length} 个在跑`),
        '退避不超过上限': ({ backoff }) => (backoff <= MAX_PAUSE_MS ? null : `下一次暂停 ${backoff}，超过上限 ${MAX_PAUSE_MS}`),
        '暂停时一定还有事可做': ({ paused, pending, running, retry }) => (
            paused && pending.length + running.length + retry.length === 0 ? '暂停着，却没有在等、在跑或等重试的' : null
        ),
        '撤回和暂停如规格': ({ violations }) => (violations.length > 0 ? violations.join('；') : null),
        '空着名额又有能跑的歌时一定开跑（暂停时除外）': ({ enabled, paused, pending, running }) => {
            if (!enabled || paused || running.length >= CONCURRENCY) return null;
            const runnable = pending.filter(song => !running.some(run => run.song === song));
            return runnable.length > 0 ? `名额空着，${runnable.join('、')} 却在等` : null;
        },
        '关着时没有在等的、没有重试计时器、在跑的都已 abort': ({ enabled, pending, retry, running }) => {
            if (enabled) return null;
            if (pending.length > 0) return `关着还有在等的：${pending.join('、')}`;
            if (retry.length > 0) return `关着还有重试计时器：${retry.join('、')}`;
            const live = running.filter(run => !run.aborted);
            return live.length > 0 ? `关着还有没 abort 的：${live.map(run => run.song).join('、')}` : null;
        },
        '插队的歌排在等着的最前面，后插的在前；熔断撤回的、开跑时插队的那首回到最前面': ({ pending, urgent }) => (
            pending.slice(0, urgent.length).join() === urgent.join()
                ? null
                : `等着的是 ${pending.join('、') || '无'}，插队的 ${urgent.join('、')} 该排在最前面`
        ),
        '重试计时器只给失败不到三次的歌，且和替身计时器一一对应': ({ retry, timers, failures }) => {
            if (retry.length !== timers) return `队列记着 ${retry.length} 个重试，替身计时器 ${timers} 个`;
            const bad = retry.filter(song => failures[song as Song] < 1 || failures[song as Song] >= MAX_FAILURES);
            return bad.length > 0 ? `${bad.join('、')} 的失败次数不该有重试` : null;
        },
    },
    transitions: {
        // 进度不进指纹（只增不减会撑爆状态），所以按每一步查，不按每个新状态查。
        '进度：0 ≤ completed ≤ total，total − completed 不少于在等的加没 abort 的在跑的': (_before, _label, after) => {
            const { completed, total } = after.progress!;
            if (completed < 0 || completed > total) return `completed ${completed}，total ${total}`;
            const outstanding = after.pending.length + after.running.filter(run => !run.aborted).length;
            return total - completed < outstanding ? `total − completed = ${total - completed}，在等和在跑的有 ${outstanding}` : null;
        },
        '成功之前退避只增不减': (before, label, after) => (
            after.backoff < before.backoff && !after.backoffReset ? `${label} 让下一次暂停从 ${before.backoff} 变成 ${after.backoff}` : null
        ),
        '只在开着时开跑': (before, _label, after) => (
            (after.started?.length ?? 0) > 0 && !(before.enabled && after.enabled) ? `关着时开跑了 ${after.started!.join('、')}` : null
        ),
        '插队的歌先开跑：插队的还能跑却在等时，没插队的不开跑': (_before, _label, after) => after.outOfTurn ?? null,
        '撤回插队（开始播放，或插队名单是空的）：插队还在等的排到最后，别的不动；不是插队在等的什么都不动': (before, label, after) => {
            const songs = label === 'prioritize none' ? before.urgent : [/^unprioritize ([abc])$/.exec(label)?.[1] as Song | undefined];
            if (songs.length > 0 && songs[0] === undefined) return null;
            if ((after.started?.length ?? 0) > 0) return `${label} 这一步开跑了 ${after.started!.join('、')}`;
            const moved = (songs as Song[]).filter(song => before.urgent.includes(song) && before.pending.includes(song));
            const expected = [...before.pending.filter(candidate => !moved.includes(candidate as Song)), ...moved];
            return after.pending.join() === expected.join() ? null : `${label} 之后等着的是 ${after.pending.join('、')}，该是 ${expected.join('、')}`;
        },
        '空闲且上一轮停下或连不上时，插队什么都不动': (before, label, after) => {
            if (!/^prioritize /.test(label)) return null;
            const underWay = before.pending.length > 0 || before.retry.length > 0 || before.running.some(run => !run.aborted);
            if (underWay || before.lastEnd === undefined || before.lastEnd === 'finished') return null;
            return after.pending.length > 0 || (after.started?.length ?? 0) > 0 || after.lastEnd !== before.lastEnd
                ? `上一轮以 ${before.lastEnd} 结束，${label} 却排上了或开了新的一轮`
                : null;
        },
        '插队：关着、正在跑（没 abort）、等重试的，或空闲时上一轮停下或连不上，都不动；其余的排到最前面或开跑': (before, label, after) => {
            const song = /^prioritize ([abc])$/.exec(label)?.[1] as Song | undefined;
            if (!song) return null;
            const live = before.running.some(run => run.song === song && !run.aborted);
            const underWay = before.pending.length > 0 || before.retry.length > 0 || before.running.some(run => !run.aborted);
            const ended = !underWay && before.lastEnd !== undefined && before.lastEnd !== 'finished';
            if (!before.enabled || live || before.retry.includes(song) || ended) {
                const moved = after.pending.join() !== before.pending.join() || (after.started?.length ?? 0) > 0;
                return moved ? `${label} 不该动等着的，却动了` : null;
            }
            return after.pending[0] === song || after.started?.includes(song) ? null : `${label} 之后它不在最前面也没开跑`;
        },
        '暂停时不开跑': (_before, _label, after) => (
            (after.started?.length ?? 0) > 0 && after.paused ? `暂停着开跑了 ${after.started!.join('、')}` : null
        ),
        '熔断这一步：撤回的歌都回去排队或还在跑，不排重试': (before, label, after) => {
            if (before.paused || !after.paused || !completedOutcome(label)) return null;
            const forgiven = before.streak.concat(completedOutcome(label)!.song)
                .filter(song => !before.forgivenOnce.includes(song as Song));
            const lost = forgiven.filter(song => !after.pending.includes(song) && !after.running.some(run => run.song === song));
            if (lost.length > 0) return `${lost.join('、')} 被撤回了却没回去排队`;
            const retried = forgiven.filter(song => after.retry.includes(song));
            return retried.length > 0 ? `撤回的 ${retried.join('、')} 还排着重试` : null;
        },
        '取消和关掉：不开跑新的，在跑的都 abort，等着的和计时器清空': (_before, label, after) => {
            if (label !== 'cancel' && label !== 'disable') return null;
            if ((after.started?.length ?? 0) > 0) return `${label} 这一步开跑了 ${after.started!.join('、')}`;
            if (after.running.some(run => !run.aborted)) return `${label} 之后还有没 abort 的`;
            return after.pending.length > 0 || after.retry.length > 0 ? `${label} 之后还有在等的或重试` : null;
        },
        '放弃一首（还原）：它在跑的 abort、不在等、没有重试、这一步不开跑它，别的歌不受影响': (before, label, after) => {
            const dropped = /^drop ([abc])$/.exec(label)?.[1] as Song | undefined;
            if (!dropped) return null;
            if (after.started?.includes(dropped)) return `drop ${dropped} 这一步又开跑了它`;
            if (after.pending.includes(dropped) || after.retry.includes(dropped)) return `drop ${dropped} 之后它还在等或有重试`;
            if (after.running.some(run => run.song === dropped && !run.aborted)) return `drop ${dropped} 之后它在跑的没 abort`;
            const othersAborted = after.running.filter(run => run.song !== dropped && run.aborted
                && !before.running.some(prior => prior.song === run.song && prior.aborted));
            return othersAborted.length > 0 ? `drop ${dropped} 把 ${othersAborted.map(run => run.song).join('、')} 也 abort 了` : null;
        },
        'no-match 不自己重试': (before, label, after) => {
            const completed = completedOutcome(label);
            if (!completed || completed.outcome !== 'no-match') return null;
            if (after.retry.includes(completed.song)) return `${completed.song} no-match 之后有了重试`;
            const wasPending = before.pending.includes(completed.song);
            return !wasPending && (after.pending.includes(completed.song) || after.started?.includes(completed.song))
                ? `${completed.song} no-match 之后又排上了`
                : null;
        },
        '失败按次数退避重试，连续三次后不再重试；abort 的那次结果作废': (before, label, after) => {
            const completed = completedOutcome(label);
            if (!completed) return null;
            const run = before.running.find(candidate => candidate.song === completed.song);
            if (!run) return `${label} 了结的那次不在跑`;
            const gainedRetry = !before.retry.includes(completed.song) && after.retry.includes(completed.song);
            if (run.aborted || completed.outcome !== 'failed') {
                return gainedRetry ? `${label}（${run.aborted ? '已 abort' : '没失败'}）之后有了重试` : null;
            }
            // 这一轮因为音源连不上结束：全部取消，不排重试（取消那条的道理）。
            if (after.endedNow) {
                return after.retry.length > 0 || after.pending.length > 0 ? `${label} 结束了这一轮却还有在等的或重试` : null;
            }
            // 熔断撤回了这次失败，或暂停里失败、这首还没被放过：不排重试，回去排队（上面那条查）。
            if (after.paused && !before.forgivenOnce.includes(completed.song)) {
                return gainedRetry ? `${label} 熔断或暂停时排了重试` : null;
            }
            const count = after.failures[completed.song];
            if (count < MAX_FAILURES && before.enabled && !gainedRetry && !after.pending.includes(completed.song)
                && !after.started?.includes(completed.song)) {
                return `${completed.song} 第 ${count} 次失败，没有排重试`;
            }
            return count >= MAX_FAILURES && gainedRetry ? `${completed.song} 连续失败 ${count} 次还在重试` : null;
        },
    },
    eventually: {
        '放着不管、都失败、暂停照常放行：这一轮在有限步内结束，每首要么放弃要么没失败': {
            drive: drain('failed'),
            holds: (observed, system) => {
                if (!system.drained) return '200 步之内没停下';
                if (observed.running.length > 0 || observed.pending.length > 0 || observed.timers > 0 || observed.paused) {
                    return `停下时还有在跑 ${observed.running.length}、在等 ${observed.pending.length}、计时器 ${observed.timers}、暂停 ${observed.paused}`;
                }
                const halfway = SONGS.filter(song => observed.failures[song] > 0 && observed.failures[song] < MAX_FAILURES);
                if (halfway.length > 0) return `${halfway.join('、')} 失败了却既没放弃也没再试`;
                return system.queue.getProgress().active ? '没事可做了，进度还说 active' : null;
            },
        },
        [`曲库无限大、都失败：这一轮在有限步内结束，最多暂停 ${MAX_PAUSES} 次`]: {
            drive: drain('failed', true),
            holds: (observed, system) => {
                if (!system.drained) return '300 步之内没停下';
                if (observed.running.length > 0 || observed.pending.length > 0 || observed.timers > 0 || observed.paused) {
                    return `停下时还有在跑 ${observed.running.length}、在等 ${observed.pending.length}、计时器 ${observed.timers}、暂停 ${observed.paused}`;
                }
                if (system.pausesFired! > MAX_PAUSES) return `暂停了 ${system.pausesFired} 次，多于 ${MAX_PAUSES}`;
                if (system.fed && system.lastEnd !== 'unreachable') return `这一轮以 ${system.lastEnd} 结束，不是音源连不上`;
                return system.queue.getProgress().active ? '没事可做了，进度还说 active' : null;
            },
        },
        '放着不管、都成功：最终停下': {
            drive: drain('matched'),
            holds: (observed, system) => {
                if (!system.drained) return '200 步之内没停下';
                if (observed.running.length > 0 || observed.pending.length > 0 || observed.timers > 0 || observed.paused) {
                    return `停下时还有在跑 ${observed.running.length}、在等 ${observed.pending.length}、计时器 ${observed.timers}、暂停 ${observed.paused}`;
                }
                return system.queue.getProgress().active ? '没事可做了，进度还说 active' : null;
            },
        },
    },
});
