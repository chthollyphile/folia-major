import { OnlineProviderError } from '../../types/onlineMusic';
import type {
    LyricSourceCallOutcome,
    LyricSourceFallbackAccess,
    LyricSourceFallbackPriority,
    LyricSourceLyrics,
} from '../../utils/lyrics/lyricSources';

// src/services/lyricFallback/gate.ts
// The gate every call of the host's anonymous lyric fallback goes through (the policy's `reach`, lyricSources.ts), and the
// two breakers the fallback's routing reads (policy.ts). Per platform:
//
// - Calls: one call is one member of the fallback's access (a search, a lyric, a detail, a chorus), however many requests
//   it makes. At most `concurrency` run at once, starts are `spacingMs` apart and at most `perWindow` in any `windowMs`.
//   These limits count calls, not HTTP requests: a platform's lyric call can make several in a row (a search for its
//   candidate, the download, the chorus beside it), which go out as one call's and are not spaced. Waiting calls start
//   by priority (foreground, then prefetch, then background), in the order they came within one.
// - The same call (platform, member, arguments) while one is waiting or running joins it: one request, and the joined
//   call's priority raises the waiting one's. A finished call's answer is kept in memory for a while (CACHE below), so
//   asking again sends nothing; a failure is not kept.
// - Time limits: a foreground or prefetch call is answered with a timeout once its limit (3.5 s for a search, 5 s for the
//   rest, autoMatchBestLyric's) has passed since it was made, waiting or running; a background call's limit counts from its
//   start, so a long queue of a batch does not time out. A call that times out while waiting is dropped unsent once no
//   one waits for it; a running one keeps its place until its request ends (the relay has a time limit of its own, so it
//   does): the count of calls at once is the count of requests out.
// - The fallback's breaker: a call that fails as rate-limited (HTTP 429 / 403, a platform's risk code), or the third
//   network failure in a row (not reached, or a 5xx or redirect: transport.ts), opens it for `pauseMs`: nothing is
//   sent, the waiting calls are answered 'paused', and the policy says 'paused' (crossSource.ts then leaves the fallback
//   out). When the pause ends it is half-open: one call (the probe) is let through alone; an answer closes the breaker,
//   a failure as above opens it again, any other failure (a broken answer) leaves it half-open for the next call to
//   probe. A call that started before a change of the breaker does not count towards the next state, nor does one the
//   policy refused at its start (nothing was sent), which gives its place in the rate limit back too.
// - The source's breaker (the source mod the fallback stands by for, lyricMatchSources.ts tells its outcomes): two
//   failures in a row of network, invalid-response or rate-limited kind pause the source for `sourcePauseMs`, and its
//   fallback stands in; any other outcome ends the run. The pause only ends by its time: then the source is asked again
//   first. No single failure is retried at once (the automatic match goes on to the next source anyway).
//
// What a failure is reads `kind` off what a call throws: 'rate-limited', or 'network' / 'timeout'; the transport's
// LyricFallbackRequestError has it, and a platform's code may throw any error with it (a risk code). Without one, an
// HTTP status of 429 / 403 is rate-limited and a fetch's TypeError, TimeoutError or AbortError a network failure.

/** The member of the fallback's access a call is. */
export type LyricFallbackCallKind = 'search' | 'lyrics' | 'detail' | 'chorus';

export interface LyricFallbackGateLimits {
    concurrency: number;
    spacingMs: number;
    perWindow: number;
    windowMs: number;
    searchTimeoutMs: number;
    timeoutMs: number;
    pauseMs: number;
    networkFailuresToPause: number;
    sourceFailuresToPause: number;
    sourcePauseMs: number;
}

export const LYRIC_FALLBACK_GATE_LIMITS: LyricFallbackGateLimits = Object.freeze({
    concurrency: 2,
    spacingMs: 250,
    perWindow: 30,
    windowMs: 60_000,
    searchTimeoutMs: 3_500,
    timeoutMs: 5_000,
    pauseMs: 5 * 60_000,
    networkFailuresToPause: 3,
    sourceFailuresToPause: 2,
    sourcePauseMs: 10 * 60_000,
});

/** How many answers of each member are kept, and for how long; an empty answer is kept `emptyTtlMs` whatever its member. */
export interface LyricFallbackCacheLimits {
    entries: Record<LyricFallbackCallKind, { max: number; ttlMs: number }>;
    emptyTtlMs: number;
}

export const LYRIC_FALLBACK_CACHE_LIMITS: LyricFallbackCacheLimits = Object.freeze({
    entries: {
        search: { max: 200, ttlMs: 10 * 60_000 },
        lyrics: { max: 100, ttlMs: 30 * 60_000 },
        detail: { max: 200, ttlMs: 30 * 60_000 },
        // A chorus does not change: kept for the whole run.
        chorus: { max: 500, ttlMs: Number.POSITIVE_INFINITY },
    },
    emptyTtlMs: 10 * 60_000,
});

export interface LyricFallbackGateClock {
    now(): number;
    /** Calls `callback` once `ms` have passed; returns the function that cancels it. */
    schedule(callback: () => void, ms: number): () => void;
}

/** The gate's own answer to a call: the fallback is paused or off (policy.ts), or the call's time limit has passed. */
export class LyricFallbackGateError extends Error {
    constructor(public readonly reason: 'paused' | 'off' | 'timeout', message: string) {
        super(message);
        this.name = 'LyricFallbackGateError';
    }
}

/** What a failure of a fallback call counts as for its breaker. */
export type LyricFallbackFailure = 'rate-limited' | 'network' | 'other';

const fieldOf = (value: unknown, field: string): unknown => (
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[field] : undefined
);

/** What `error`, thrown by a fallback call, counts as (the top of this file). */
export const lyricFallbackFailureOf = (error: unknown): LyricFallbackFailure => {
    if (error instanceof LyricFallbackGateError) return 'other';
    const kind = fieldOf(error, 'kind');
    if (kind === 'rate-limited') return 'rate-limited';
    if (kind === 'network' || kind === 'timeout') return 'network';
    if (typeof kind === 'string') return 'other';
    const status = fieldOf(error, 'httpStatus') ?? fieldOf(error, 'status');
    if (status === 429 || status === 403) return 'rate-limited';
    const name = fieldOf(error, 'name');
    if (error instanceof TypeError || name === 'TimeoutError' || name === 'AbortError') return 'network';
    return 'other';
};

/** Whether a source's failure counts towards its breaker: network, invalid-response, or rate-limited (429, a wait asked for). */
export const countsAsSourceFailure = (error: unknown): boolean => (
    error instanceof OnlineProviderError
    && (error.code === 'network' || error.code === 'invalid-response' || error.httpStatus === 429 || error.retryAfterMs !== undefined)
);

export type LyricFallbackBreakerState = 'closed' | 'open' | 'half-open';

/** One call as the gate holds it, for a look from outside (the formal model, a developer panel). */
export interface LyricFallbackGateCallView {
    kind: LyricFallbackCallKind;
    key: string;
    priority: LyricSourceFallbackPriority;
    waiters: number;
}

export interface LyricFallbackGatePlatformView {
    queued: LyricFallbackGateCallView[];
    /** `stale`: started before the breaker last changed, so its outcome no longer counts. */
    running: Array<LyricFallbackGateCallView & { stale: boolean }>;
    breaker: LyricFallbackBreakerState;
    /** When the breaker's pause ends; null while it is not open. */
    pausedUntil: number | null;
    /** Network failures in a row while closed. */
    networkFailures: number;
    /** When the source's pause ends; null while it is not paused. */
    sourcePausedUntil: number | null;
    /** The source's counted failures in a row while not paused. */
    sourceFailures: number;
    /** The answers kept, with when each goes. */
    cached: Array<{ kind: LyricFallbackCallKind; key: string; expires: number }>;
}

export interface LyricFallbackGateCall<T> {
    kind: LyricFallbackCallKind;
    /** What tells two calls of one member apart (its arguments, as text). */
    key: string;
    priority: LyricSourceFallbackPriority;
    work: () => Promise<T>;
    /** Whether an answer is empty (nothing found), kept for the empty time only. */
    empty?: (value: T) => boolean;
}

export interface LyricFallbackGate {
    /** Makes one call of the fallback of `platform` through the gate. */
    run<T>(platform: string, call: LyricFallbackGateCall<T>): Promise<T>;
    /** `access` with each of its calls made through the gate as `priority`. */
    reach(platform: string, access: LyricSourceFallbackAccess, priority: LyricSourceFallbackPriority): LyricSourceFallbackAccess;
    /** Whether the fallback's breaker has it paused now (open; a half-open one lets its probe through). */
    paused(platform: string): boolean;
    /** Whether the source's breaker has the source paused now. */
    sourcePaused(platform: string): boolean;
    /** How one call of the source ended (lyricMatchSources.ts). */
    noteSourceOutcome(platform: string, outcome: LyricSourceCallOutcome): void;
    view(platform: string): LyricFallbackGatePlatformView;
    /** Calls `listener` whenever paused() or sourcePaused() may answer otherwise; returns the function that stops it. */
    subscribe(listener: () => void): () => void;
}

const PRIORITY_RANK: Record<LyricSourceFallbackPriority, number> = { foreground: 0, prefetch: 1, background: 2 };

interface Waiter {
    priority: LyricSourceFallbackPriority;
    resolve: (value: unknown) => void;
    reject: (error: unknown) => void;
    cancelDeadline: (() => void) | null;
}

interface Job {
    platform: string;
    kind: LyricFallbackCallKind;
    key: string;
    id: string;
    seq: number;
    work: () => Promise<unknown>;
    empty?: (value: unknown) => boolean;
    waiters: Waiter[];
    /** The breaker's generation the job started in; null while it waits. */
    generation: number | null;
    /** When it started; null while it waits. */
    startedAt: number | null;
}

interface PlatformState {
    queue: Job[];
    running: Set<Job>;
    starts: number[];
    cancelPump: (() => void) | null;
    breaker: LyricFallbackBreakerState;
    generation: number;
    pausedUntil: number | null;
    networkFailures: number;
    cancelBreakerTimer: (() => void) | null;
    sourceFailures: number;
    sourcePausedUntil: number | null;
    cancelSourceTimer: (() => void) | null;
}

const priorityOf = (job: Job): LyricSourceFallbackPriority => job.waiters.reduce<LyricSourceFallbackPriority>(
    (best, waiter) => (PRIORITY_RANK[waiter.priority] < PRIORITY_RANK[best] ? waiter.priority : best),
    'background',
);

const viewOf = (job: Job): LyricFallbackGateCallView => ({ kind: job.kind, key: job.key, priority: priorityOf(job), waiters: job.waiters.length });

const isEmptyLyrics = (value: LyricSourceLyrics | null): boolean => !value || (!value.lyrics && !value.isPureMusic);

export const createLyricFallbackGate = (options: {
    clock: LyricFallbackGateClock;
    limits?: Partial<LyricFallbackGateLimits>;
    cache?: LyricFallbackCacheLimits;
}): LyricFallbackGate => {
    const { clock } = options;
    const limits: LyricFallbackGateLimits = { ...LYRIC_FALLBACK_GATE_LIMITS, ...options.limits };
    const cacheLimits = options.cache ?? LYRIC_FALLBACK_CACHE_LIMITS;
    const platforms = new Map<string, PlatformState>();
    const inFlight = new Map<string, Job>();
    const cache: Record<LyricFallbackCallKind, Map<string, { value: unknown; expires: number }>> = {
        search: new Map(), lyrics: new Map(), detail: new Map(), chorus: new Map(),
    };
    const listeners = new Set<() => void>();
    let seq = 0;

    const notify = () => listeners.forEach((listener) => {
        try {
            listener();
        } catch (error) {
            console.warn('[LyricFallback] a gate listener failed', error);
        }
    });

    const stateOf = (platform: string): PlatformState => {
        let state = platforms.get(platform);
        if (!state) {
            state = {
                queue: [], running: new Set(), starts: [], cancelPump: null,
                breaker: 'closed', generation: 0, pausedUntil: null, networkFailures: 0, cancelBreakerTimer: null,
                sourceFailures: 0, sourcePausedUntil: null, cancelSourceTimer: null,
            };
            platforms.set(platform, state);
        }
        return state;
    };

    const cached = (kind: LyricFallbackCallKind, id: string): { value: unknown } | null => {
        const entries = cache[kind];
        const entry = entries.get(id);
        if (!entry) return null;
        if (entry.expires <= clock.now()) {
            entries.delete(id);
            return null;
        }
        // Most recently used last: the first one is the one to go.
        entries.delete(id);
        entries.set(id, entry);
        return { value: entry.value };
    };

    const keep = (job: Job, value: unknown) => {
        const { max, ttlMs } = cacheLimits.entries[job.kind];
        const ttl = job.empty?.(value) ? Math.min(ttlMs, cacheLimits.emptyTtlMs) : ttlMs;
        if (max <= 0 || ttl <= 0) return;
        const entries = cache[job.kind];
        entries.delete(job.id);
        entries.set(job.id, { value, expires: clock.now() + ttl });
        while (entries.size > max) entries.delete(entries.keys().next().value as string);
    };

    const limitOf = (kind: LyricFallbackCallKind) => (kind === 'search' ? limits.searchTimeoutMs : limits.timeoutMs);

    const giveDeadline = (job: Job, waiter: Waiter) => {
        waiter.cancelDeadline = clock.schedule(() => {
            waiter.cancelDeadline = null;
            const at = job.waiters.indexOf(waiter);
            if (at < 0) return;
            job.waiters.splice(at, 1);
            waiter.reject(new LyricFallbackGateError('timeout', `${job.platform} ${job.kind}: no answer in ${limitOf(job.kind)} ms`));
            // Nobody waits for it any more: unsent, it is dropped; sent, its answer is still kept.
            if (job.generation === null && job.waiters.length === 0) {
                const state = stateOf(job.platform);
                state.queue.splice(state.queue.indexOf(job), 1);
                if (inFlight.get(job.id) === job) inFlight.delete(job.id);
            }
        }, limitOf(job.kind));
    };

    const answer = (job: Job, settle: (waiter: Waiter) => void) => {
        const waiters = job.waiters.splice(0);
        waiters.forEach((waiter) => {
            waiter.cancelDeadline?.();
            waiter.cancelDeadline = null;
            settle(waiter);
        });
    };

    const open = (platform: string) => {
        const state = stateOf(platform);
        state.breaker = 'open';
        state.generation += 1;
        state.networkFailures = 0;
        state.pausedUntil = clock.now() + limits.pauseMs;
        state.cancelPump?.();
        state.cancelPump = null;
        state.cancelBreakerTimer?.();
        state.cancelBreakerTimer = clock.schedule(() => {
            state.cancelBreakerTimer = null;
            state.breaker = 'half-open';
            state.generation += 1;
            state.pausedUntil = null;
            console.info(`[LyricFallback] ${platform}: pause over, trying one request`);
            notify();
            pump(platform);
        }, limits.pauseMs);
        const dropped = state.queue.splice(0);
        dropped.forEach((job) => {
            if (inFlight.get(job.id) === job) inFlight.delete(job.id);
            answer(job, waiter => waiter.reject(new LyricFallbackGateError('paused', `${platform}: the fallback is paused`)));
        });
        console.warn(`[LyricFallback] ${platform}: paused for ${Math.round(limits.pauseMs / 1000)} s`);
        notify();
    };

    const close = (platform: string) => {
        const state = stateOf(platform);
        state.breaker = 'closed';
        state.generation += 1;
        state.networkFailures = 0;
        console.info(`[LyricFallback] ${platform}: answering again`);
        notify();
    };

    // The breaker's part of a finished job (the top of this file). 'unsent': the call refused itself at its start (the
    // policy's check, policy.ts), nothing was asked, so it says nothing of the platform.
    const account = (job: Job, failure: LyricFallbackFailure | 'unsent' | null) => {
        const state = stateOf(job.platform);
        if (job.generation !== state.generation || failure === 'unsent') return;
        if (state.breaker === 'half-open') {
            // Only an answer closes it; a failure that is neither (a broken answer, a refusal) proves nothing either
            // way, and the next call probes again.
            if (failure === 'rate-limited' || failure === 'network') open(job.platform);
            else if (failure === null) close(job.platform);
            return;
        }
        if (failure === 'rate-limited') {
            open(job.platform);
        } else if (failure === 'network') {
            state.networkFailures += 1;
            if (state.networkFailures >= limits.networkFailuresToPause) open(job.platform);
        } else {
            state.networkFailures = 0;
        }
    };

    const finish = (job: Job, outcome: { ok: true; value: unknown } | { ok: false; error: unknown }) => {
        const state = stateOf(job.platform);
        state.running.delete(job);
        if (inFlight.get(job.id) === job) inFlight.delete(job.id);
        const unsent = !outcome.ok && outcome.error instanceof LyricFallbackGateError;
        // A call the policy refused at its start sent nothing: it gives its place in the rate limit back.
        if (unsent && job.startedAt !== null) {
            const at = state.starts.indexOf(job.startedAt);
            if (at >= 0) state.starts.splice(at, 1);
        }
        if (outcome.ok) {
            keep(job, outcome.value);
            answer(job, waiter => waiter.resolve(outcome.value));
        } else {
            answer(job, waiter => waiter.reject(outcome.error));
        }
        account(job, outcome.ok ? null : unsent ? 'unsent' : lyricFallbackFailureOf(outcome.error));
        pump(job.platform);
    };

    const start = (state: PlatformState, job: Job) => {
        state.queue.splice(state.queue.indexOf(job), 1);
        state.running.add(job);
        job.startedAt = clock.now();
        state.starts.push(job.startedAt);
        job.generation = state.generation;
        // A background call's time limit counts from its start.
        job.waiters.forEach((waiter) => { if (!waiter.cancelDeadline) giveDeadline(job, waiter); });
        // A work that throws before it hands back a promise fails like one that rejects.
        const pending = (async () => await job.work())();
        pending.then(
            value => finish(job, { ok: true, value }),
            (error: unknown) => finish(job, { ok: false, error }),
        );
    };

    // Starts what may start now, and sets a timer for when the next may.
    function pump(platform: string) {
        const state = stateOf(platform);
        state.cancelPump?.();
        state.cancelPump = null;
        while (state.queue.length > 0 && state.breaker !== 'open') {
            const room = state.breaker === 'half-open' ? state.running.size === 0 : state.running.size < limits.concurrency;
            if (!room) return;
            const now = clock.now();
            state.starts = state.starts.filter(at => at > now - limits.windowMs);
            const last = state.starts.at(-1);
            let earliest = last === undefined ? now : last + limits.spacingMs;
            if (state.starts.length >= limits.perWindow) earliest = Math.max(earliest, state.starts[0] + limits.windowMs);
            if (earliest > now) {
                state.cancelPump = clock.schedule(() => {
                    state.cancelPump = null;
                    pump(platform);
                }, earliest - now);
                return;
            }
            const next = state.queue.reduce((best, job) => {
                const rank = PRIORITY_RANK[priorityOf(job)] - PRIORITY_RANK[priorityOf(best)];
                return rank < 0 || (rank === 0 && job.seq < best.seq) ? job : best;
            });
            start(state, next);
        }
    }

    const run = <T>(platform: string, call: LyricFallbackGateCall<T>): Promise<T> => {
        const id = `${platform}\u0000${call.kind}\u0000${call.key}`;
        const hit = cached(call.kind, id);
        if (hit) return Promise.resolve(hit.value as T);
        const state = stateOf(platform);
        if (state.breaker === 'open') {
            return Promise.reject(new LyricFallbackGateError('paused', `${platform}: the fallback is paused`));
        }
        return new Promise<T>((resolve, reject) => {
            const waiter: Waiter = { priority: call.priority, resolve: value => resolve(value as T), reject, cancelDeadline: null };
            const joined = inFlight.get(id);
            if (joined) {
                joined.waiters.push(waiter);
                if (call.priority !== 'background' || joined.generation !== null) giveDeadline(joined, waiter);
                return;
            }
            seq += 1;
            const job: Job = {
                platform, kind: call.kind, key: call.key, id, seq,
                work: call.work, empty: call.empty as ((value: unknown) => boolean) | undefined,
                waiters: [waiter], generation: null, startedAt: null,
            };
            inFlight.set(id, job);
            state.queue.push(job);
            if (call.priority !== 'background') giveDeadline(job, waiter);
            pump(platform);
        });
    };

    const noteSourceOutcome = (platform: string, outcome: LyricSourceCallOutcome) => {
        const state = stateOf(platform);
        if (state.sourcePausedUntil !== null) return;
        if (outcome.ok || !countsAsSourceFailure(outcome.error)) {
            state.sourceFailures = 0;
            return;
        }
        state.sourceFailures += 1;
        if (state.sourceFailures < limits.sourceFailuresToPause) return;
        state.sourceFailures = 0;
        state.sourcePausedUntil = clock.now() + limits.sourcePauseMs;
        state.cancelSourceTimer = clock.schedule(() => {
            state.cancelSourceTimer = null;
            state.sourcePausedUntil = null;
            console.info(`[LyricFallback] ${platform}: asking its source again`);
            notify();
        }, limits.sourcePauseMs);
        console.warn(`[LyricFallback] ${platform}: its source failed ${limits.sourceFailuresToPause} times in a row; the fallback stands in for ${Math.round(limits.sourcePauseMs / 1000)} s`);
        notify();
    };

    return {
        run,
        reach: (platform, access, priority) => ({
            search: (query, limit) => run(platform, {
                kind: 'search', key: `${limit}\u0000${query}`, priority,
                work: () => access.search(query, limit),
                empty: songs => songs.length === 0,
            }),
            fetch: (song, lent) => run(platform, {
                kind: 'lyrics', key: `${access.songKey(song)}\u0000${JSON.stringify(lent.chorusRanges)}`, priority,
                work: () => access.fetch(song, lent),
                empty: isEmptyLyrics,
            }),
            getChorusRanges: songId => run(platform, {
                kind: 'chorus', key: String(songId), priority,
                work: () => access.getChorusRanges(songId),
                empty: ranges => ranges.length === 0,
            }),
            getSongDetail: songId => run(platform, {
                kind: 'detail', key: String(songId), priority,
                work: () => access.getSongDetail(songId),
                empty: song => song === null,
            }),
            songKey: song => access.songKey(song),
            ...(access.knownById ? { knownById: (songId: number | string) => access.knownById?.(songId) ?? null } : {}),
            ...(access.sharesChorusRanges !== undefined ? { sharesChorusRanges: access.sharesChorusRanges } : {}),
            ...(access.marksChorusOnFetch !== undefined ? { marksChorusOnFetch: access.marksChorusOnFetch } : {}),
        }),
        paused: platform => platforms.get(platform)?.breaker === 'open',
        sourcePaused: platform => (platforms.get(platform)?.sourcePausedUntil ?? null) !== null,
        noteSourceOutcome,
        view: (platform) => {
            const state = stateOf(platform);
            const prefix = `${platform}\u0000`;
            const now = clock.now();
            return {
                queued: state.queue.map(viewOf),
                running: [...state.running].map(job => ({ ...viewOf(job), stale: job.generation !== state.generation })),
                breaker: state.breaker,
                pausedUntil: state.pausedUntil,
                networkFailures: state.networkFailures,
                sourcePausedUntil: state.sourcePausedUntil,
                sourceFailures: state.sourceFailures,
                cached: (Object.keys(cache) as LyricFallbackCallKind[]).flatMap(kind => [...cache[kind]]
                    .filter(([id, entry]) => id.startsWith(prefix) && entry.expires > now)
                    .map(([id, entry]) => ({ kind, key: id.slice(prefix.length + kind.length + 1), expires: entry.expires }))),
            };
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
