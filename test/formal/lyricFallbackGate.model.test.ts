import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createLyricFallbackGate,
    type LyricFallbackGate,
    type LyricFallbackGatePlatformView,
} from '../../src/services/lyricFallback/gate';
import { OnlineProviderError } from '../../src/types/onlineMusic';
import { explore, type FormalAction } from './explorer';

// test/formal/lyricFallbackGate.model.test.ts
// The anonymous lyric fallback's gate (src/services/lyricFallback/gate.ts) as a bounded exhaustive model, on the real
// module with a fake clock: every timer the gate sets is an entry the model fires in time order (`tick` moves the clock to
// the earliest one and fires all that are due). Two models:
//
// The calls: up to three calls of three keys at foreground or background priority, each started call (its work) ended as
// an answer, a rate-limited, a network or another failure (a broken answer), and the clock's ticks, in every order. A
// second, smaller exploration has calls at all three priorities (foreground, prefetch, background), each answered, for
// the order and the time limits of prefetch. How long an empty answer is kept is gate.test.ts's. Small limits (two at
// once, one tick apart, three per four ticks, a three-tick time limit, two network failures to pause, a five-tick pause)
// so that each mechanism is reached within the bound. The gate's logging is silenced. What the file header promises:
//   - never more than `concurrency` calls running; never a start while the breaker is open, nor while half-open unless
//     nothing runs (the probe runs alone); starts at least `spacingMs` apart and at most `perWindow` in a window;
//   - a start takes the most urgent waiting call (foreground, prefetch, background): a waiting call is never passed over
//     for a less urgent one;
//   - the breaker opens on a counted rate-limited failure, and while open nothing waits (the waiting calls were answered);
//     a half-open one closes only on an answer: another failure of the probe leaves it half-open;
//   - a kept answer is given again without a start; a waiter is answered once and never again; a foreground or prefetch
//     waiter is answered by its time limit;
//   - left alone (every running call answers, the clock runs on), every waiter is answered, nothing waits or runs, and
//     the breaker is closed or half-open (at rest: a half-open breaker waits for the next call to probe with).
//
// The source's breaker: failures of the source (counted ones, and an auth-required one that does not count), answers,
// and ticks. It pauses after two counted failures in a row, keeps the pause whatever happens until its time is up, and
// then asks the source again first (sourcePaused false); left alone it is not paused.

const P = 'p';
const KEYS = ['a', 'b', 'c'] as const;
const MAX_CALLS = 3;
const LIMITS = {
    concurrency: 2,
    spacingMs: 1,
    perWindow: 3,
    windowMs: 4,
    searchTimeoutMs: 3,
    timeoutMs: 3,
    pauseMs: 5,
    networkFailuresToPause: 2,
    sourceFailuresToPause: 2,
    sourcePauseMs: 5,
};
const CACHE = {
    entries: {
        search: { max: 1, ttlMs: 2 },
        lyrics: { max: 1, ttlMs: 2 },
        detail: { max: 1, ttlMs: 2 },
        chorus: { max: 1, ttlMs: 2 },
    },
    emptyTtlMs: 1,
};
const RANK = { foreground: 0, prefetch: 1, background: 2 } as const;

interface Timer { due: number; seq: number; callback: () => void; live: boolean }

interface Work {
    key: string;
    resolve: (value: string[]) => void;
    reject: (error: unknown) => void;
}

interface Waiter {
    key: string;
    priority: 'foreground' | 'prefetch' | 'background';
    status: string;
    at: number;
}

interface Start {
    at: number;
    breaker: string;
    /** Calls running when it started, itself left out. */
    runningBefore: number;
    priority: string;
    /** The most urgent priority still waiting once it started. */
    bestWaiting: string | null;
}

interface System {
    gate: LyricFallbackGate;
    now: number;
    timers: Timer[];
    timerSeq: number;
    works: Work[];
    waiters: Waiter[];
    starts: Start[];
    /** The starts made by the last action. */
    lastStarts: Start[];
    calls: number;
    /** Set by a call action: whether its key had a kept answer just before. */
    callHadCache: boolean | null;
}

const quiesce = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const newSystem = (): System => {
    const system = { now: 0, timers: [], timerSeq: 0, works: [], waiters: [], starts: [], lastStarts: [], calls: 0, callHadCache: null } as unknown as System;
    system.gate = createLyricFallbackGate({
        clock: {
            now: () => system.now,
            schedule: (callback, ms) => {
                system.timerSeq += 1;
                const timer: Timer = { due: system.now + ms, seq: system.timerSeq, callback, live: true };
                system.timers.push(timer);
                return () => {
                    timer.live = false;
                    system.timers = system.timers.filter(candidate => candidate !== timer);
                };
            },
        },
        limits: LIMITS,
        cache: CACHE,
    });
    return system;
};

/** Moves the clock to the earliest timer and fires every timer due by then, in order. */
const tick = async (system: System) => {
    const due = Math.min(...system.timers.map(timer => timer.due));
    system.now = due;
    for (;;) {
        const next = system.timers.filter(timer => timer.due <= system.now).sort((a, b) => a.due - b.due || a.seq - b.seq)[0];
        if (!next) break;
        system.timers = system.timers.filter(timer => timer !== next);
        next.live = false;
        next.callback();
        await quiesce();
    }
};

const step = async (system: System, act: () => void | Promise<void>) => {
    system.lastStarts = [];
    system.callHadCache = null;
    await act();
    await quiesce();
};

const call = (system: System, key: string, priority: Waiter['priority']) => {
    const waiter: Waiter = { key, priority, status: 'pending', at: system.now };
    system.waiters.push(waiter);
    system.calls += 1;
    system.callHadCache = system.gate.view(P).cached.some(entry => entry.key === key);
    system.gate.run(P, {
        kind: 'search',
        key,
        priority,
        empty: value => value.length === 0,
        work: () => new Promise<string[]>((resolve, reject) => {
            const view = system.gate.view(P);
            const me = view.running.find(job => job.key === key);
            const best = view.queued.reduce<string | null>((found, job) => (
                found === null || RANK[job.priority] < RANK[found as keyof typeof RANK] ? job.priority : found
            ), null);
            const start: Start = {
                at: system.now,
                breaker: view.breaker,
                runningBefore: view.running.length - 1,
                priority: me?.priority ?? 'unknown',
                bestWaiting: best,
            };
            system.starts.push(start);
            system.lastStarts.push(start);
            system.works.push({ key, resolve, reject });
        }),
    }).then(
        () => { waiter.status = 'answered'; },
        (error: unknown) => {
            const reason = (error as { reason?: string; kind?: string }).reason ?? (error as { kind?: string }).kind ?? 'error';
            waiter.status = `failed:${reason}`;
        },
    );
};

const failure = (kind: string) => Object.assign(new Error(kind), { kind });

const observeCalls = (system: System) => {
    const view: LyricFallbackGatePlatformView = system.gate.view(P);
    const live = system.timers.filter(timer => timer.live);
    return {
        queued: view.queued.map(job => `${job.key}:${job.priority}:${job.waiters}`),
        running: view.running.map(job => `${job.key}:${job.priority}:${job.waiters}${job.stale ? ':stale' : ''}`),
        works: system.works.map(work => work.key),
        breaker: view.breaker,
        pausedIn: view.pausedUntil === null ? null : view.pausedUntil - system.now,
        networkFailures: view.networkFailures,
        cached: view.cached.map(entry => `${entry.key}:${entry.expires - system.now}`),
        timers: live.map(timer => timer.due - system.now).sort((a, b) => a - b),
        recentStarts: system.starts.filter(start => start.at > system.now - LIMITS.windowMs).map(start => system.now - start.at),
        waiters: system.waiters.map(waiter => `${waiter.key}:${waiter.priority}:${waiter.status}${waiter.status === 'pending' ? `:${system.now - waiter.at}` : ''}`),
        calls: system.calls,
        // Not part of the state: read by the step checks.
        lastStarts: system.lastStarts.map(start => ({ ...start, age: system.now - start.at })),
        callHadCache: system.callHadCache,
        allStarts: system.starts.map(start => start.at),
    };
};

type CallsObserved = ReturnType<typeof observeCalls>;

// The step checks read these; they are left out of a state's fingerprint (explore stringifies the observation).
const hide = (observed: CallsObserved): CallsObserved => {
    Object.defineProperty(observed, 'lastStarts', { enumerable: false });
    Object.defineProperty(observed, 'callHadCache', { enumerable: false });
    Object.defineProperty(observed, 'allStarts', { enumerable: false });
    return observed;
};

const settleAll = async (system: System) => {
    for (let round = 0; round < 50; round += 1) {
        if (system.works.length > 0) {
            const works = system.works.splice(0);
            works.forEach(work => work.resolve(['x']));
            await quiesce();
            continue;
        }
        if (system.timers.length > 0) {
            await tick(system);
            continue;
        }
        return;
    }
};

type Outcome = 'answers' | 'rate-limited' | 'network' | 'other';

/** The calls model (the top of this file) over `priorities` and the `outcomes` a started call may end with. */
const exploreCalls = (
    name: string,
    priorities: readonly Waiter['priority'][],
    outcomes: readonly Outcome[],
    reached: Set<string>,
    maxStates: number,
) => {
    return explore<System, CallsObserved>({
        name,
        setup: () => {
            const system = newSystem();
            // view 首次读取时创建平台状态。先建好，此后的观察只读。
            system.gate.view(P);
            return system;
        },
        pureObservation: true,
        reusableActions: true,
        actions: (system) => {
            const list: FormalAction<System>[] = [];
            if (system.calls < MAX_CALLS) {
                // The keys already asked, and the next one: which letter a fresh key gets makes no difference.
                const used = KEYS.filter(key => system.waiters.some(waiter => waiter.key === key));
                const keys = used.length < KEYS.length ? [...used, KEYS[used.length]] : used;
                keys.forEach(key => priorities.forEach(priority => list.push({
                    label: `call ${key} ${priority}`,
                    run: s => step(s, () => call(s, key, priority)),
                })));
            }
            system.works.forEach((work, index) => {
                const end = (outcome: string, settle: (w: Work) => void) => list.push({
                    label: `${work.key}#${index} ${outcome}`,
                    run: s => step(s, () => {
                        const [taken] = s.works.splice(index, 1);
                        settle(taken);
                    }),
                });
                outcomes.forEach(outcome => end(outcome, w => (outcome === 'answers' ? w.resolve(['x']) : w.reject(failure(outcome)))));
            });
            if (system.timers.length > 0) list.push({ label: 'tick', run: s => step(s, () => tick(s)) });
            return list;
        },
        observe: system => hide(observeCalls(system)),
        invariants: {
            '（记下走到过的情形）': (observed) => {
                reached.add(`breaker ${observed.breaker}`);
                if (observed.running.length === LIMITS.concurrency && observed.queued.length > 0) reached.add('full');
                if (observed.cached.length > 0) reached.add('cached');
                if (observed.running.some(job => job.endsWith(':stale'))) reached.add('stale');
                observed.waiters.forEach(waiter => reached.add(waiter.replace(/^[abc]:/, '').replace(/:\d+$/, '')));
                if (observed.lastStarts.some(start => start.breaker === 'half-open')) reached.add('probe');
                if (observed.breaker === 'half-open' && observed.waiters.some(waiter => waiter.endsWith(':failed:other'))) reached.add('half-open after other');
                if (observed.callHadCache) reached.add('cache hit');
                return null;
            },
            '同时在跑的不超过并发数': observed => (observed.running.length <= LIMITS.concurrency ? null : `在跑 ${observed.running.length} 个`),
            '在跑的就是没了结的请求': observed => (observed.running.length === observed.works.length ? null : `gate 说在跑 ${observed.running.length} 个，没了结的请求有 ${observed.works.length} 个`),
            '熔断开着时没有排着的': observed => (observed.breaker !== 'open' || observed.queued.length === 0 ? null : '熔断开着，还有排着的调用'),
            '试探期间只有一个在算数': observed => (observed.breaker !== 'half-open' || observed.running.filter(job => !job.endsWith(':stale')).length <= 1
                ? null : '半开时有不止一个算数的调用在跑'),
            '前台和预取调用到时限就有回答': observed => {
                const late = observed.waiters.find(waiter => /:(?:foreground|prefetch):pending:/.test(waiter) && Number(waiter.split(':').at(-1)) >= LIMITS.searchTimeoutMs);
                return late ? `调用 ${late} 过了时限还在等` : null;
            },
            '速率：间隔与窗口': (observed) => {
                const starts = observed.allStarts;
                for (let i = 1; i < starts.length; i += 1) {
                    if (starts[i] - starts[i - 1] < LIMITS.spacingMs) return `两次开始只隔 ${starts[i] - starts[i - 1]}`;
                    const inWindow = starts.filter(at => at > starts[i] - LIMITS.windowMs && at <= starts[i]).length;
                    if (inWindow > LIMITS.perWindow) return `${LIMITS.windowMs} 之内开始了 ${inWindow} 次`;
                }
                return null;
            },
        },
        transitions: {
            '熔断开着时不开始，半开时只在空着时开始': (_before, _label, after) => {
                const bad = after.lastStarts.find(start => start.breaker === 'open' || (start.breaker === 'half-open' && start.runningBefore > 0));
                return bad ? `在 ${bad.breaker} 时开始了一个（之前在跑 ${bad.runningBefore} 个）` : null;
            },
            '先开始最急的': (_before, _label, after) => {
                const bad = after.lastStarts.find(start => start.bestWaiting !== null
                    && RANK[start.bestWaiting as keyof typeof RANK] < RANK[start.priority as keyof typeof RANK]);
                return bad ? `开始了 ${bad.priority}，还有 ${bad.bestWaiting} 在等` : null;
            },
            '回答只有一次': (before, _label, after) => {
                const changed = before.waiters.findIndex((waiter, index) => !waiter.includes(':pending') && after.waiters[index] !== waiter);
                return changed >= 0 ? `第 ${changed} 个调用回答了两次：${before.waiters[changed]} → ${after.waiters[changed]}` : null;
            },
            '留着的回答直接给，不开始': (_before, label, after) => {
                if (!label.startsWith('call ') || !after.callHadCache) return null;
                if (after.lastStarts.length > 0) return '有留着的回答还开始了请求';
                return after.waiters.at(-1)?.endsWith(':answered') ? null : `有留着的回答却答了 ${after.waiters.at(-1)}`;
            },
            '半开只因回答关上': (before, label, after) => {
                if (before.breaker !== 'half-open' || after.breaker !== 'closed') return null;
                return label.endsWith(' answers') || label.endsWith(' empty') ? null : `${label} 让半开的熔断关上了`;
            },
            '半开时试探的其他失败不动熔断': (before, label, after) => {
                if (before.breaker !== 'half-open' || !label.endsWith(' other')) return null;
                return after.breaker === 'half-open' ? null : `${label} 之后熔断是 ${after.breaker}`;
            },
            '算数的限流失败打开熔断': (before, label, after) => {
                if (!label.endsWith(' rate-limited')) return null;
                const index = Number(label.split('#')[1].split(' ')[0]);
                const job = before.running[index];
                if (!job || job.endsWith(':stale') || before.breaker === 'open') return null;
                return after.breaker === 'open' ? null : `${label} 之后熔断是 ${after.breaker}`;
            },
        },
        eventually: {
            '放着不管都有回答、最终静止': {
                drive: settleAll,
                holds: (observed) => {
                    if (observed.waiters.some(waiter => waiter.includes(':pending'))) return `还有在等的：${observed.waiters.join('、')}`;
                    if (observed.queued.length > 0 || observed.running.length > 0) return '还有排着或在跑的';
                    if (observed.timers.length > 0) return `还有计时器 ${observed.timers.join('、')}`;
                    return observed.breaker === 'open' ? '熔断一直开着' : null;
                },
            },
        },
        maxDepth: 14,
        maxStates,
    });
};

describe('lyricFallbackGate model', () => {
    // The gate logs every pause and probe: hundreds of thousands of lines over an exploration.
    beforeEach(() => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('explores every order of calls, answers, failures and the clock', async () => {
        // What the exploration has to reach for its checks to mean anything.
        const reached = new Set<string>();
        const result = await exploreCalls('lyricFallbackGate calls', ['foreground', 'background'], ['answers', 'rate-limited', 'network', 'other'], reached, 60_000);
        expect(result.exhausted).toBe(true);
        expect([...reached].sort()).toEqual(expect.arrayContaining([
            'breaker closed', 'breaker open', 'breaker half-open', 'full', 'cached', 'cache hit', 'stale', 'probe',
            'foreground:failed:timeout', 'background:failed:paused', 'foreground:failed:rate-limited', 'background:answered',
            'foreground:failed:other', 'half-open after other',
        ]));
    }, 600_000);

    it('explores every order of calls at the three priorities, answered, and the clock', async () => {
        const reached = new Set<string>();
        const result = await exploreCalls('lyricFallbackGate priorities', ['foreground', 'prefetch', 'background'], ['answers'], reached, 15_000);
        expect(result.exhausted).toBe(true);
        expect([...reached].sort()).toEqual(expect.arrayContaining([
            'full', 'cached', 'prefetch:answered', 'prefetch:failed:timeout', 'background:answered', 'foreground:failed:timeout',
        ]));
    }, 600_000);

    it('explores every order of the source\'s failures, answers and the clock', async () => {
        interface SourceSystem { gate: LyricFallbackGate; inner: System; events: number }
        const MAX_EVENTS = 5;
        const counted = () => new OnlineProviderError('network', 'down', 'p');
        const notCounted = () => new OnlineProviderError('auth-required', 'sign in', 'p');
        const observeSource = (system: SourceSystem) => {
            const view = system.gate.view(P);
            return {
                paused: system.gate.sourcePaused(P),
                pausedIn: view.sourcePausedUntil === null ? null : view.sourcePausedUntil - system.inner.now,
                failures: view.sourceFailures,
                timers: system.inner.timers.map(timer => timer.due - system.inner.now).sort((a, b) => a - b),
                events: system.events,
            };
        };
        type SourceObserved = ReturnType<typeof observeSource>;
        const result = await explore<SourceSystem, SourceObserved>({
            name: 'lyricFallbackGate source breaker',
            setup: () => {
                const inner = newSystem();
                return { gate: inner.gate, inner, events: 0 };
            },
            actions: (system) => {
                const list: FormalAction<SourceSystem>[] = [];
                if (system.events < MAX_EVENTS) {
                    const note = (label: string, outcome: Parameters<LyricFallbackGate['noteSourceOutcome']>[1]) => list.push({
                        label,
                        run: (s) => { s.events += 1; s.gate.noteSourceOutcome(P, outcome); },
                    });
                    note('fails (counted)', { ok: false, error: counted() });
                    note('fails (auth)', { ok: false, error: notCounted() });
                    note('answers', { ok: true });
                }
                if (system.inner.timers.length > 0) list.push({ label: 'tick', run: s => tick(s.inner) });
                return list;
            },
            observe: observeSource,
            invariants: {
                '暂停与到期时间一致': observed => (observed.paused === (observed.pausedIn !== null) ? null : '暂停与到期时间说法不一'),
                '暂停时有到期的计时器': observed => (!observed.paused || observed.timers.includes(observed.pausedIn ?? -1) ? null : '暂停了却没有到期的计时器'),
            },
            transitions: {
                '连续两次算数的失败就暂停': (before, label, after) => (
                    label === 'fails (counted)' && !before.paused && before.failures === LIMITS.sourceFailuresToPause - 1 && !after.paused
                        ? '连续两次失败没有暂停' : null
                ),
                '只有算数的失败才暂停': (before, label, after) => (
                    !before.paused && after.paused && label !== 'fails (counted)' ? `${label} 让模组暂停了` : null
                ),
                '暂停只在到期时结束，到期就回模组': (before, label, after) => {
                    if (!before.paused) return null;
                    if (label !== 'tick') return after.paused ? null : `${label} 结束了暂停`;
                    if (before.pausedIn === before.timers[0]) return after.paused ? '到期了还在暂停' : null;
                    return after.paused ? null : '没到期就结束了暂停';
                },
            },
            eventually: {
                '放着不管最终回模组': {
                    drive: async (system) => { while (system.inner.timers.length > 0) await tick(system.inner); },
                    holds: observed => (observed.paused ? '一直暂停' : null),
                },
            },
            maxDepth: MAX_EVENTS + 3,
        });
        expect(result.exhausted).toBe(true);
    });
});
