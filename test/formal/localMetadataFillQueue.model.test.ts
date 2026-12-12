import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    createLocalMetadataFillQueue,
    type LocalMetadataFillOutcome,
    type LocalMetadataFillQueue,
} from '../../src/services/localMetadataFillQueue';
import { explore, type FormalAction } from './explorer';

// test/formal/localMetadataFillQueue.model.test.ts
// 本地歌元数据后台补缺的队列（src/services/localMetadataFillQueue.ts）的有界穷举模型：三首歌各自入队、正在跑的那首以
// matched / no-match / failed 结束、重试计时器到点、放弃一首（还原那首时）、取消、关掉和打开（对应“开关全关 / 有一项打开”），
// 这些动作的所有交错。放弃一首只动那一首：它在跑的 abort，不在等、没有重试，别的歌照常。
// 要保证的是：同一首同时最多一次在跑，同时在跑的不超过并发数；空着名额又有能跑的歌时一定开跑；关着或取消之后不再开跑新的，
// 在跑的都被 abort（替身按约定 abort 之后不写库），等着的和重试计时器都清掉；no-match 不自己重试；failed 按次数退避重试，
// 连续三次之后不再重试；被 abort 的那次结果作废、不算失败。熔断（模型里阈值取 2）：连续失败的不同的歌到阈值就暂停（同一首再失败
// 不加长这一串），暂停时不开跑；这一串里没被放过的歌的失败撤回（不算进次数、不排重试，歌回去排队，撤回的名单如实告知），暂停里
// 了结的失败同样撤回；每首最多被放过一次（从外面重新入队、放弃、取消后重算）；中间有一次不是失败的结果就从头数；队列报的这一串
// 和规格记的账一致；取消、关掉结束暂停（手动解除 lift 和暂停到点走同一个 resume，由单测查）。放着不管：都失败、暂停照常放行时最终停下，每首要么放弃（连续失败三次）
// 要么没失败；都成功、计时器都到点时最终停下。
//
// process 换成替身：调用时记下来，交回一个由动作来了结的 promise。schedule 换成替身计时器，由动作来触发（暂停的计时器按时长认）。
// 每个动作之后等到微任务全部跑完再看结果。连续失败次数和这一串失败是模型自己按规格记的账（入队、取消、非失败的结果清零）。

const SONGS = ['a', 'b', 'c'] as const;
type Song = typeof SONGS[number];
const CONCURRENCY = 2;
const MAX_FAILURES = 3;
const BREAKER_THRESHOLD = 2;
const PAUSE_MS = 1000;

interface Run {
    song: Song;
    signal: AbortSignal;
    resolve: (outcome: LocalMetadataFillOutcome) => void;
}

interface System {
    queue: LocalMetadataFillQueue;
    runs: Run[];
    timers: Array<{ callback: () => void; delayMs: number }>;
    /** 按规格记的连续失败次数。 */
    failures: Record<Song, number>;
    /** 按规格记的整队连续失败：不同的歌，按先后，各记它在这一串里失败几次；是否在暂停；已被放过一次的歌。 */
    streak: Array<[Song, number]>;
    paused: boolean;
    forgivenOnce: Song[];
    /** 队列告知撤回的失败，和按规格该撤回的，对不上就记一笔。 */
    violations: string[];
    /** 这一步里开跑的歌。 */
    started: Song[];
    /** 这一步按规格该撤回的失败。 */
    expectForgiven?: Song[];
    drained?: boolean;
}

interface Observed {
    enabled: boolean;
    paused: boolean;
    streak: Song[];
    forgivenOnce: Song[];
    violations: string[];
    pending: string[];
    running: Array<{ song: Song; aborted: boolean }>;
    retry: string[];
    timers: number;
    failures: Record<Song, number>;
    /** 不可枚举，不算进状态的指纹。 */
    started?: Song[];
}

const quiesce = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const setup = (): System => {
    const system = {
        runs: [],
        timers: [],
        failures: { a: 0, b: 0, c: 0 },
        streak: [],
        paused: false,
        forgivenOnce: [],
        violations: [],
        started: [],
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
        onFailuresForgiven: (songIds) => {
            const expected = system.expectForgiven ?? [];
            system.expectForgiven = undefined;
            if (songIds.join() !== expected.join()) {
                system.violations.push(`撤回了 ${songIds.join('、') || '无'}，按规格该撤回 ${expected.join('、') || '无'}`);
            }
        },
    });
    return system;
};

const step = async (system: System, act: () => void) => {
    system.started = [];
    act();
    await quiesce();
};

const finish = (system: System, run: Run, outcome: LocalMetadataFillOutcome) => {
    system.runs = system.runs.filter(candidate => candidate !== run);
    if (!run.signal.aborted) {
        if (outcome !== 'failed') {
            system.failures[run.song] = 0;
            system.streak = [];
        } else if (system.paused && !system.forgivenOnce.includes(run.song)) {
            system.expectForgiven = [run.song];
            system.forgivenOnce.push(run.song);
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
                    system.expectForgiven = forgiven.length > 0 ? forgiven : undefined;
                    system.streak = [];
                    system.paused = true;
                }
            }
        }
    }
    run.resolve(outcome);
};

const isPauseTimer = (timer: { delayMs: number }) => timer.delayMs === PAUSE_MS;

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = SONGS.map(song => ({
        label: `enqueue ${song}`,
        run: () => step(system, () => {
            if (system.queue.getState().enabled) {
                system.failures[song] = 0;
                system.forgivenOnce = system.forgivenOnce.filter(candidate => candidate !== song);
            }
            system.queue.enqueue([song]);
        }),
    }));
    system.runs.forEach(run => {
        (['matched', 'no-match', 'failed'] as const).forEach(outcome => list.push({
            label: `${run.song} ${outcome}`,
            run: () => step(system, () => finish(system, run, outcome)),
        }));
    });
    system.timers.forEach((timer, index) => list.push({
        label: isPauseTimer(timer) ? 'pause over' : `fire timer ${index}`,
        run: () => step(system, () => {
            system.timers = system.timers.filter(candidate => candidate !== timer);
            if (isPauseTimer(timer)) system.paused = false;
            timer.callback();
        }),
    }));
    const reset = () => {
        SONGS.forEach(song => { system.failures[song] = 0; });
        system.streak = [];
        system.paused = false;
        system.forgivenOnce = [];
    };
    SONGS.forEach(song => list.push({
        label: `drop ${song}`,
        run: () => step(system, () => {
            system.failures[song] = 0;
            system.streak = system.streak.filter(([candidate]) => candidate !== song);
            system.forgivenOnce = system.forgivenOnce.filter(candidate => candidate !== song);
            system.queue.drop([song]);
        }),
    }));
    list.push(
        { label: 'cancel', run: () => step(system, () => { reset(); system.queue.cancel(); }) },
        {
            label: system.queue.getState().enabled ? 'disable' : 'enable',
            run: () => step(system, () => {
                const enabled = system.queue.getState().enabled;
                if (enabled) reset();
                system.queue.setEnabled(!enabled);
            }),
        },
    );
    return list;
};

const observe = (system: System): Observed => {
    const state = system.queue.getState();
    const violations = [...system.violations];
    if (system.expectForgiven) violations.push(`按规格该撤回 ${system.expectForgiven.join('、')}，队列没说`);
    if (state.paused !== system.paused) violations.push(`队列${state.paused ? '' : '没'}在暂停，按规格${system.paused ? '' : '不'}该暂停`);
    const ledger = system.streak.map(([song]) => song);
    if (state.streak.join() !== ledger.join()) violations.push(`队列记的这一串是 ${state.streak.join('、') || '无'}，按规格是 ${ledger.join('、') || '无'}`);
    const observed: Observed = {
        enabled: state.enabled,
        paused: state.paused,
        streak: system.streak.map(([song]) => song),
        forgivenOnce: [...system.forgivenOnce].sort(),
        violations,
        pending: [...state.pendingSongIds],
        running: system.runs.map(run => ({ song: run.song, aborted: run.signal.aborted })),
        retry: [...state.retrySongIds].sort(),
        timers: system.timers.filter(timer => !isPauseTimer(timer)).length,
        failures: { ...system.failures },
    };
    Object.defineProperty(observed, 'started', { value: [...system.started], enumerable: false });
    return observed;
};

/** 放着不管：在跑的都以 outcome 了结、计时器（暂停的也算）都到点，直到没有事可做。 */
const drain = (outcome: LocalMetadataFillOutcome) => async (system: System) => {
    for (let guard = 0; guard < 200; guard += 1) {
        const run = system.runs[0];
        if (run) {
            await step(system, () => finish(system, run, outcome));
            continue;
        }
        const timer = system.timers[0];
        if (timer) {
            await step(system, () => {
                system.timers = system.timers.filter(candidate => candidate !== timer);
                if (isPauseTimer(timer)) system.paused = false;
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

describe('formal: local metadata fill queue', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('runs each song once at a time, stops on cancel or disable, retries failures a bounded number of times, pauses on a run of failures, and settles', async () => {
        const result = await explore<System, Observed>({
            name: 'localMetadataFillQueue',
            maxDepth: 40,
            maxStates: 60000,
            setup,
            actions,
            observe,
            invariants: {
                '同一首同时最多一次在跑': ({ running }) => {
                    const songs = running.map(run => run.song);
                    return new Set(songs).size === songs.length ? null : `同时在跑：${songs.join('、')}`;
                },
                '同时在跑的不超过并发数': ({ running }) => (running.length <= CONCURRENCY ? null : `${running.length} 个在跑`),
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
                '重试计时器只给失败不到三次的歌，且和替身计时器一一对应': ({ retry, timers, failures }) => {
                    if (retry.length !== timers) return `队列记着 ${retry.length} 个重试，替身计时器 ${timers} 个`;
                    const bad = retry.filter(song => failures[song as Song] < 1 || failures[song as Song] >= MAX_FAILURES);
                    return bad.length > 0 ? `${bad.join('、')} 的失败次数不该有重试` : null;
                },
            },
            transitions: {
                '只在开着时开跑': (before, _label, after) => (
                    (after.started?.length ?? 0) > 0 && !(before.enabled && after.enabled) ? `关着时开跑了 ${after.started!.join('、')}` : null
                ),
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
                '放着不管、都失败、暂停照常放行：最终停下，每首要么放弃要么没失败': {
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
        expect(result.exhausted).toBe(true);
    }, 600_000);
});
