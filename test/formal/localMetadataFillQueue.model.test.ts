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
// 连续三次之后不再重试；被 abort 的那次结果作废、不算失败；放着不管（在跑的都失败、计时器都到点）最终停下。
//
// process 换成替身：调用时记下来，交回一个由动作来了结的 promise。schedule 换成替身计时器，由动作来触发。
// 每个动作之后等到微任务全部跑完再看结果。连续失败次数是模型自己按规格记的账（入队、取消、非失败的结果清零）。

const SONGS = ['a', 'b', 'c'] as const;
type Song = typeof SONGS[number];
const CONCURRENCY = 2;
const MAX_FAILURES = 3;

interface Run {
    song: Song;
    signal: AbortSignal;
    resolve: (outcome: LocalMetadataFillOutcome) => void;
}

interface System {
    queue: LocalMetadataFillQueue;
    runs: Run[];
    timers: Array<{ callback: () => void }>;
    /** 按规格记的连续失败次数。 */
    failures: Record<Song, number>;
    /** 这一步里开跑的歌。 */
    started: Song[];
    drained?: boolean;
}

interface Observed {
    enabled: boolean;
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
        started: [],
    } as unknown as System;
    system.queue = createLocalMetadataFillQueue({
        process: (songId, signal) => new Promise<LocalMetadataFillOutcome>((resolve) => {
            system.started.push(songId as Song);
            system.runs.push({ song: songId as Song, signal, resolve });
        }),
        schedule: (callback) => {
            const timer = { callback };
            system.timers.push(timer);
            return () => {
                system.timers = system.timers.filter(candidate => candidate !== timer);
            };
        },
        now: () => 0,
        concurrency: CONCURRENCY,
        maxFailures: MAX_FAILURES,
        retryBaseMs: 1,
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
    if (!run.signal.aborted) system.failures[run.song] = outcome === 'failed' ? system.failures[run.song] + 1 : 0;
    run.resolve(outcome);
};

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = SONGS.map(song => ({
        label: `enqueue ${song}`,
        run: () => step(system, () => {
            if (system.queue.getState().enabled) system.failures[song] = 0;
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
        label: `fire timer ${index}`,
        run: () => step(system, () => {
            system.timers = system.timers.filter(candidate => candidate !== timer);
            timer.callback();
        }),
    }));
    const reset = () => SONGS.forEach(song => { system.failures[song] = 0; });
    SONGS.forEach(song => list.push({
        label: `drop ${song}`,
        run: () => step(system, () => { system.failures[song] = 0; system.queue.drop([song]); }),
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
    const observed: Observed = {
        enabled: state.enabled,
        pending: [...state.pendingSongIds],
        running: system.runs.map(run => ({ song: run.song, aborted: run.signal.aborted })),
        retry: [...state.retrySongIds].sort(),
        timers: system.timers.length,
        failures: { ...system.failures },
    };
    Object.defineProperty(observed, 'started', { value: [...system.started], enumerable: false });
    return observed;
};

/** 放着不管：在跑的都以失败了结、计时器都到点，直到没有事可做。 */
const drainWithFailures = async (system: System) => {
    for (let guard = 0; guard < 200; guard += 1) {
        const run = system.runs[0];
        if (run) {
            await step(system, () => finish(system, run, 'failed'));
            continue;
        }
        const timer = system.timers[0];
        if (timer) {
            await step(system, () => {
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

describe('formal: local metadata fill queue', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('runs each song once at a time, stops on cancel or disable, retries failures a bounded number of times, and settles', async () => {
        const result = await explore<System, Observed>({
            name: 'localMetadataFillQueue',
            maxDepth: 40,
            maxStates: 20000,
            setup,
            actions,
            observe,
            invariants: {
                '同一首同时最多一次在跑': ({ running }) => {
                    const songs = running.map(run => run.song);
                    return new Set(songs).size === songs.length ? null : `同时在跑：${songs.join('、')}`;
                },
                '同时在跑的不超过并发数': ({ running }) => (running.length <= CONCURRENCY ? null : `${running.length} 个在跑`),
                '空着名额又有能跑的歌时一定开跑': ({ enabled, pending, running }) => {
                    if (!enabled || running.length >= CONCURRENCY) return null;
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
                    const count = after.failures[completed.song];
                    if (count < MAX_FAILURES && before.enabled && !gainedRetry && !after.pending.includes(completed.song)
                        && !after.started?.includes(completed.song)) {
                        return `${completed.song} 第 ${count} 次失败，没有排重试`;
                    }
                    return count >= MAX_FAILURES && gainedRetry ? `${completed.song} 连续失败 ${count} 次还在重试` : null;
                },
            },
            eventually: {
                '放着不管最终停下': {
                    drive: drainWithFailures,
                    holds: (observed, system) => {
                        if (!system.drained) return '200 步之内没停下';
                        if (observed.running.length > 0 || observed.pending.length > 0 || observed.timers > 0) {
                            return `停下时还有在跑 ${observed.running.length}、在等 ${observed.pending.length}、计时器 ${observed.timers}`;
                        }
                        return system.queue.getProgress().active ? '没事可做了，进度还说 active' : null;
                    },
                },
            },
        });
        expect(result.exhausted).toBe(true);
    }, 600_000);
});
