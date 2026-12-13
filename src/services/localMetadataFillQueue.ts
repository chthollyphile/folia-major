import { createFillRateMeter } from './localMetadataFillRate';

// src/services/localMetadataFillQueue.ts
// The scheduler behind the background metadata fill of local songs (services/localMetadataFill.ts): a de-duplicating
// queue of song ids, at most `concurrency` songs at once, one run per song at a time, a failed run retried with
// exponential backoff up to `maxFailures` times, a 'no-match' never retried on its own. Cancelling or disabling aborts
// the runs in flight (their signal), drops the pending ones and the retry timers (dropping some songs does the same
// for those songs only); an aborted run still holds its song
// and its slot until it settles, so a song is never run twice at once. A breaker stands over the whole queue: once
// `breakerThreshold` different songs have failed in a row (a 'no-match' is an answer, not a failure; a song failing
// again in the run does not lengthen it) nothing new starts for a while; those failures, and the ones of the runs that
// end during the pause, are taken back (they said something of the sources, not of the songs), and the songs wait their
// turn again. A song is let off that way once: failing again after the pause counts as usual. The pause backs off: each
// trip with no search answered since the last one pauses twice as long (`breakerPauseMs`, doubled up to
// `breakerMaxPauseMs`), an answer starts it over. The fill ends, the sources out of reach, when no search was answered
// and: a trip leaves nothing to do (nothing taken back, nothing waiting, running or to retry), or has nothing to take
// back after a pause of the longest length, or `breakerPausesAtMax` pauses of the longest length are over (so a large
// library, which always has something to take back, ends too: at most 5, 10, 20, 40, 60, 60 minutes); a fill that runs
// out of songs with no answer since its last pause ends so as well, as does every song given up after `maxFailures`.
// A fill never stays paused with nothing to do. The run in a row
// and the backoff are counted within one fill (from idle to idle): a fill that ended lends neither to the next one.
// Songs put at the front (`prioritize`, the next songs to play) wait ahead of all others and go through the same rules;
// they join a fill under way or start one, except after a fill was stopped or ended out of reach, and one the breaker
// sends back to wait goes back to the front. Knows
// nothing of songs or the network: the run itself is `deps.process`. Model:
// test/formal/localMetadataFillQueue.model.test.ts.

export type LocalMetadataFillOutcome = 'matched' | 'no-match' | 'failed' | 'skipped';

/**
 * A failed run that also says whether it left its mark outside the queue (the fill wrote the failure onto the song).
 * A plain 'failed', or a throw, left none.
 */
export interface LocalMetadataFillFailure {
    outcome: 'failed';
    stored: boolean;
}

export type LocalMetadataFillResult = LocalMetadataFillOutcome | LocalMetadataFillFailure;

/** One failure the breaker took back, and whether its run had stored it (LocalMetadataFillFailure). */
export interface LocalMetadataFillForgiven {
    songId: string;
    stored: boolean;
}

export interface LocalMetadataFillQueueDeps {
    /**
     * Runs one song. Must write nothing once `signal` is aborted. A throw counts as 'failed' unless the signal was
     * aborted, when the run's result is dropped either way.
     */
    process: (songId: string, signal: AbortSignal) => Promise<LocalMetadataFillResult>;
    /** Calls `callback` after `delayMs`; returns a function that cancels it. */
    schedule: (callback: () => void, delayMs: number) => () => void;
    now: () => number;
    concurrency?: number;
    maxFailures?: number;
    retryBaseMs?: number;
    breakerThreshold?: number;
    /** The first pause; each next one without an answer in between is twice as long, up to `breakerMaxPauseMs`. */
    breakerPauseMs?: number;
    breakerMaxPauseMs?: number;
    /** Pauses of the longest length in a row, with no answer, after which the fill ends. */
    breakerPausesAtMax?: number;
    /**
     * The breaker took these failures back (one entry per failure taken back): whatever counted them outside the queue
     * (the ones `stored`) should forget them too.
     */
    onFailuresForgiven?: (failures: readonly LocalMetadataFillForgiven[]) => void;
}

export type LocalMetadataFillEnd = 'finished' | 'stopped' | 'unreachable';

export interface LocalMetadataFillProgress {
    /** Something pending, running or waiting to be retried. */
    active: boolean;
    pending: number;
    running: number;
    waitingRetry: number;
    /** Runs finished and runs queued since the queue last went from idle to active. */
    completed: number;
    total: number;
    /** When the queue last became idle; null before the first time. */
    lastFinishedAt: number | null;
    /**
     * How it became idle then: done ('finished'), stopped by hand (cancelled or switched off: 'stopped'), or ended by
     * the breaker, the sources out of reach ('unreachable').
     */
    lastEnd: LocalMetadataFillEnd;
    /** While the breaker holds the queue: when it lets go (`deps.now()` time). */
    pausedUntil: number | null;
}

export interface LocalMetadataFillQueueState {
    enabled: boolean;
    paused: boolean;
    /** The different songs that have failed in a row since the last answer, oldest first: the breaker's count. */
    streak: readonly string[];
    /** How long the breaker's next pause would be (it backs off; an answer starts it over). */
    backoffMs: number;
    pendingSongIds: readonly string[];
    runningSongIds: readonly string[];
    retrySongIds: readonly string[];
}

export interface LocalMetadataFillQueue {
    /**
     * Queues songs; a song already pending is not queued twice, one running is run again after it settles. Ignored
     * while disabled. `restart` (asked by hand): with nothing running, the songs are counted, and the speed measured,
     * afresh, the retries still waiting among them; with something running the count goes on.
     */
    enqueue: (songIds: readonly string[], options?: { restart?: boolean }) => void;
    /**
     * Puts these songs at the front of the waiting ones, in the order given, ahead of any put there before (the next
     * songs to play, ahead of the library). Only the place changes: a song added is counted in the fill under way as
     * `enqueue` counts it, its failures in a row are not started over (unlike a song queued again from outside), and a
     * breaker pause still holds it. A song being searched, or waiting out its retry backoff, is left where it is.
     * Ignored while disabled, and while idle after a fill that was stopped or ended out of reach (`lastEnd` not
     * 'finished'): changing songs does not start again what the listener stopped or the sources could not answer.
     * The list is the whole front: a song put there before and not named now (no longer among the next songs) goes back
     * behind the others, as `unprioritize` does, its run too if it runs. A song whose run started from the front and
     * that the breaker sends back to wait (its failure taken back) goes back to the front.
     */
    prioritize: (songIds: readonly string[]) => void;
    /**
     * Takes these songs out of the front (the song now playing): one still waiting there goes behind the others, as
     * if queued now, and the breaker no longer sends it back to the front. Its place only: it stays queued. Others are
     * left as they are.
     */
    unprioritize: (songIds: readonly string[]) => void;
    /** Off cancels everything (as cancel) and refuses new songs until on again. */
    setEnabled: (enabled: boolean) => void;
    cancel: () => void;
    /** Ends a breaker pause now (someone asked for the fill by hand). */
    lift: () => void;
    /**
     * Lets go of these songs only: their runs in flight are aborted (their results dropped), and they leave the
     * pending list and the retry timers. For a restore of some songs; the others keep going.
     */
    drop: (songIds: readonly string[]) => void;
    getProgress: () => LocalMetadataFillProgress;
    /**
     * Songs finished per minute lately (localMetadataFillRate.ts), read at `deps.now()`; null while nothing is waiting
     * or running (idle, only retry timers left, or paused) or too early to say.
     */
    getRatePerMinute: () => number | null;
    getState: () => LocalMetadataFillQueueState;
    subscribe: (listener: () => void) => () => void;
}

/**
 * Songs searched at once. Each run spends most of its time waiting on the sources one after another (the cover download
 * has its own lane, localMetadataCoverLane.ts), so four keep a large library moving without hammering any one source.
 */
const DEFAULT_CONCURRENCY = 4;
/** A song's failed runs in a row before it is left alone; the persisted state (metadataMatchState.failures) uses the same limit. */
export const LOCAL_METADATA_FILL_MAX_FAILURES = 3;
/** The first retry waits this long, each next one twice as long. */
export const LOCAL_METADATA_FILL_RETRY_BASE_MS = 30_000;
/**
 * Failed runs in a row that stop the queue. More than the four slots: a round of searches all failing at once is what a
 * source that is down or refusing (rate limit) looks like, while a few songs that fail on their own are rarely next to
 * each other. Every run that ends in between with an answer starts the count over.
 */
export const LOCAL_METADATA_FILL_BREAKER_THRESHOLD = 5;
/**
 * How long the queue then waits. Rate limits are counted per minute or so, and a source that went away for a moment is
 * usually back within a few; longer than a retry's longest backoff (one minute), so the songs are not simply tried
 * again into the same trouble, and short enough that the fill goes on by itself without anyone noticing.
 */
export const LOCAL_METADATA_FILL_BREAKER_PAUSE_MS = 5 * 60_000;
/**
 * The longest pause: 5, 10, 20, 40, then 60 minutes. A source still not there after that is not waited for: the next
 * trip with nothing to take back ends the fill, and the next fill (asked by hand, or new songs) starts at 5 again.
 */
export const LOCAL_METADATA_FILL_BREAKER_MAX_PAUSE_MS = 60 * 60_000;
/** Two pauses of an hour with no answer: the sources are taken for gone and the fill ends (after 3 h 15 min of pauses). */
export const LOCAL_METADATA_FILL_BREAKER_PAUSES_AT_MAX = 2;

export const createLocalMetadataFillQueue = (deps: LocalMetadataFillQueueDeps): LocalMetadataFillQueue => {
    const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
    const maxFailures = Math.max(1, deps.maxFailures ?? LOCAL_METADATA_FILL_MAX_FAILURES);
    const retryBaseMs = deps.retryBaseMs ?? LOCAL_METADATA_FILL_RETRY_BASE_MS;
    const breakerThreshold = Math.max(1, deps.breakerThreshold ?? LOCAL_METADATA_FILL_BREAKER_THRESHOLD);
    const breakerPauseMs = deps.breakerPauseMs ?? LOCAL_METADATA_FILL_BREAKER_PAUSE_MS;
    const breakerMaxPauseMs = Math.max(breakerPauseMs, deps.breakerMaxPauseMs ?? LOCAL_METADATA_FILL_BREAKER_MAX_PAUSE_MS);
    const breakerPausesAtMax = Math.max(1, deps.breakerPausesAtMax ?? LOCAL_METADATA_FILL_BREAKER_PAUSES_AT_MAX);
    /** Waiting to run, in queueing order (a Set keeps insertion order): membership and removal are O(1) at library scale. */
    const pending = new Set<string>();
    /** The waiting songs put at the front (`prioritize`) and not taken out since: each leaves it when it starts. */
    const prioritized = new Set<string>();
    /**
     * Songs whose last run started from the front, until it was answered: one the breaker sends back to wait goes back
     * to the front. Forgotten when the song is answered, starts again from an ordinary place, is dropped or cancelled.
     */
    const startedPrioritized = new Set<string>();
    const running = new Map<string, AbortController>();
    const retryTimers = new Map<string, () => void>();
    /** Retries a restart already counted in `total` while they waited: not counted again when they come up. */
    const retriesCounted = new Set<string>();
    /** Failed runs in a row per song, since it was last queued from outside. */
    const failures = new Map<string, number>();
    const listeners = new Set<() => void>();
    let enabled = true;
    let completed = 0;
    let total = 0;
    let lastFinishedAt: number | null = null;
    let lastEnd: LocalMetadataFillEnd = 'finished';
    /** Pauses since the last answer in this fill: the next one lasts `pauseLength(pauses)`. */
    let pauses = 0;
    /** The different songs failed in a row in this fill, oldest first, each with its failures in the run (stored or not). */
    let streak = new Map<string, boolean[]>();
    /** Songs the breaker has already let off once (until queued again from outside). */
    const forgivenOnce = new Set<string>();
    let pausedUntil: number | null = null;
    let cancelPause: (() => void) | null = null;
    const rate = createFillRateMeter();
    let progress: LocalMetadataFillProgress = {
        active: false,
        pending: 0,
        running: 0,
        waitingRetry: 0,
        completed: 0,
        total: 0,
        lastFinishedAt: null,
        lastEnd: 'finished',
        pausedUntil: null,
    };

    const pauseLength = (count: number) => Math.min(breakerPauseMs * 2 ** count, breakerMaxPauseMs);
    /**
     * Of the first `count` pauses, those of the longest length. A pause lifted by hand before its time counts as served:
     * no search was answered all along, so the hour lifted early still says the sources are not there.
     */
    const pausesAtMax = (count: number) => {
        let atMax = 0;
        for (let index = 0; index < count; index += 1) if (pauseLength(index) >= breakerMaxPauseMs) atMax += 1;
        return atMax;
    };

    const isActive = () => pending.size > 0 || running.size > 0 || retryTimers.size > 0;

    const emit = () => {
        progress = {
            active: isActive(),
            pending: pending.size,
            running: running.size,
            waitingRetry: retryTimers.size,
            completed,
            total,
            lastFinishedAt,
            lastEnd,
            pausedUntil,
        };
        listeners.forEach(listener => {
            try {
                listener();
            } catch (error) {
                console.error('[LocalMetadataFill] A progress listener threw:', error);
            }
        });
    };

    const startRunIfIdle = () => {
        if (isActive()) return;
        completed = 0;
        total = 0;
        // The run in a row belongs to the fill that ended: its runs are no longer in `completed` to be taken back from.
        // The backoff starts over with it.
        streak = new Map();
        pauses = 0;
        rate.start(deps.now());
    };

    const forgive = (failed: readonly LocalMetadataFillForgiven[]) => {
        if (failed.length === 0) return;
        try {
            deps.onFailuresForgiven?.(failed);
        } catch (error) {
            console.error('[LocalMetadataFill] A forgiven failures listener threw:', error);
        }
    };

    /**
     * Puts a song whose failures were taken back to wait its turn again, as its retry would have. Already counted in
     * `total` as waiting when it is still out (taken back from `completed`, or never finished): not counted again.
     */
    const requeue = (songId: string) => {
        retryTimers.get(songId)?.();
        retryTimers.delete(songId);
        retriesCounted.delete(songId);
        if (pending.has(songId) || running.has(songId)) return;
        pending.add(songId);
    };

    /** Puts these waiting songs at the front, in this order, ahead of the songs there already. */
    const placeAtFront = (songIds: readonly string[]) => {
        if (songIds.length === 0) return;
        const rest = [...pending].filter(songId => !songIds.includes(songId));
        pending.clear();
        songIds.forEach((songId) => {
            pending.add(songId);
            prioritized.add(songId);
        });
        rest.forEach(songId => pending.add(songId));
    };

    /** The songs sent back to wait whose run had started from the front: back at the front, in the order given. */
    const backToFront = (songIds: readonly string[]) => {
        placeAtFront(songIds.filter(songId => startedPrioritized.has(songId) && pending.has(songId)));
    };

    /** These songs leave the front: one still waiting goes behind the others, as if queued now. */
    const takeOffFront = (songIds: Iterable<string>): boolean => {
        let moved = false;
        for (const songId of songIds) {
            if (!prioritized.delete(songId) || !pending.has(songId)) continue;
            pending.delete(songId);
            pending.add(songId);
            moved = true;
        }
        return moved;
    };

    const endPause = () => {
        cancelPause?.();
        cancelPause = null;
        pausedUntil = null;
    };

    /**
     * Once nothing is left: a pause would only hold an empty queue, so it ends. A fill that ran out of songs is done,
     * unless no search was answered since the breaker last tripped (the sources out of reach); one that was stopped
     * keeps the time it was stopped at. That holds too when the last song left is restored or dropped during a pause:
     * no search was answered since the trip, so the fill ends as out of reach, not as done.
     */
    const noteIdle = () => {
        if (isActive()) return;
        if (pausedUntil !== null) endPause();
        if (lastEnd !== 'finished') return;
        lastFinishedAt = deps.now();
        if (pauses > 0) lastEnd = 'unreachable';
    };

    /** Cancels everything; a fill under way ends here (`end`), not done. */
    const stop = (end: Exclude<LocalMetadataFillEnd, 'finished'>) => {
        // The breaker ends the fill from inside the run that tripped it, which may have been the last one out.
        if (isActive() || end === 'unreachable') {
            lastFinishedAt = deps.now();
            lastEnd = end;
        }
        cancelAll();
    };

    /** The pause timer: after the last pause allowed at the longest length the fill ends instead of going on. */
    const pauseOver = () => {
        cancelPause = null;
        if (pausesAtMax(pauses) >= breakerPausesAtMax) {
            stop('unreachable');
            emit();
            return;
        }
        resume();
    };

    const resume = () => {
        endPause();
        // The pause says nothing of the pace: the rate starts over rather than showing the songs of before it spread
        // over the pause.
        rate.start(deps.now());
        pump();
        noteIdle();
        emit();
    };

    /**
     * The breaker trips: nothing starts until the pause is over, and the failures in a row of the songs not let off
     * before are taken back. They no longer count as finished either: the song is one waiting again, as before it ran.
     * Nothing to take back after a pause of the longest length already: the fill ends instead.
     */
    const trip = () => {
        const run = streak;
        streak = new Map();
        const forgiven: LocalMetadataFillForgiven[] = [];
        const sentBack: string[] = [];
        run.forEach((stored, songId) => {
            if (forgivenOnce.has(songId)) return;
            sentBack.push(songId);
            forgivenOnce.add(songId);
            const times = stored.length;
            const count = (failures.get(songId) ?? 0) - times;
            if (count > 0) failures.set(songId, count);
            else failures.delete(songId);
            completed -= times;
            total -= times;
            if (!pending.has(songId) && !running.has(songId)) total += 1;
            requeue(songId);
            stored.forEach(entry => forgiven.push({ songId, stored: entry }));
        });
        backToFront(sentBack);
        // Nothing taken back leaves the queue as busy as it was: idle (nothing to wait for), or still failing after a
        // pause of the longest length.
        if (forgiven.length === 0 && (!isActive() || (pauses > 0 && pauseLength(pauses - 1) >= breakerMaxPauseMs))) {
            stop('unreachable');
            return;
        }
        const length = pauseLength(pauses);
        pauses += 1;
        pausedUntil = deps.now() + length;
        cancelPause = deps.schedule(pauseOver, length);
        forgive(forgiven);
    };

    const settle = (songId: string, controller: AbortController, result: LocalMetadataFillResult) => {
        if (running.get(songId) === controller) running.delete(songId);
        const outcome = typeof result === 'string' ? result : result.outcome;
        const stored = typeof result !== 'string' && result.stored;
        if (!controller.signal.aborted && outcome === 'failed' && pausedUntil !== null && !forgivenOnce.has(songId)) {
            // Failed during the pause, most likely for the same reason: not counted (it still waits, as far as
            // `completed` and `total` go), tried again after it. Its one let-off. Queued again meanwhile (from
            // outside, while it ran): that wait is already in `total`, this run's place there goes.
            forgivenOnce.add(songId);
            if (pending.has(songId) || running.has(songId)) total -= 1;
            if (enabled) {
                requeue(songId);
                backToFront([songId]);
            }
            forgive([{ songId, stored }]);
        } else if (!controller.signal.aborted) {
            completed += 1;
            rate.record(deps.now());
            if (outcome !== 'failed') startedPrioritized.delete(songId);
            if (outcome === 'failed') {
                const count = (failures.get(songId) ?? 0) + 1;
                failures.set(songId, count);
                // Queued again meanwhile: that run is the retry.
                if (count < maxFailures && enabled && !pending.has(songId)) {
                    const cancelTimer = deps.schedule(() => {
                        retryTimers.delete(songId);
                        // Counted already by a restart while it waited.
                        const counted = retriesCounted.delete(songId);
                        if (!enabled) return;
                        if (!pending.has(songId)) {
                            pending.add(songId);
                            if (!counted) total += 1;
                        }
                        pump();
                        emit();
                    }, retryBaseMs * 2 ** (count - 1));
                    retryTimers.set(songId, cancelTimer);
                }
                // During the pause there is no run in a row to count: it starts after the pause.
                if (pausedUntil === null) {
                    streak.set(songId, [...(streak.get(songId) ?? []), stored]);
                    if (streak.size >= breakerThreshold) trip();
                }
            } else {
                failures.delete(songId);
                streak = new Map();
                // A search answered: the sources are there, the backoff starts over.
                if (outcome !== 'skipped') pauses = 0;
            }
        }
        pump();
        noteIdle();
        emit();
    };

    const start = (songId: string) => {
        const controller = new AbortController();
        running.set(songId, controller);
        if (prioritized.delete(songId)) startedPrioritized.add(songId);
        else startedPrioritized.delete(songId);
        let result: Promise<LocalMetadataFillResult>;
        try {
            result = deps.process(songId, controller.signal);
        } catch (error) {
            result = Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        result.then(
            outcome => settle(songId, controller, outcome),
            (error: unknown) => {
                if (!controller.signal.aborted && !(error instanceof Error && error.name === 'AbortError')) {
                    console.warn('[LocalMetadataFill] A metadata fill run failed:', error);
                }
                settle(songId, controller, 'failed');
            },
        );
    };

    function pump() {
        if (!enabled || pausedUntil !== null) return;
        // Deleting the visited entry while iterating a Set is safe; a song still running stays for after it settles.
        for (const songId of pending) {
            if (running.size >= concurrency) break;
            if (running.has(songId)) continue;
            pending.delete(songId);
            start(songId);
        }
    }

    const cancelAll = () => {
        running.forEach(controller => controller.abort());
        pending.clear();
        prioritized.clear();
        startedPrioritized.clear();
        retryTimers.forEach(cancelTimer => cancelTimer());
        retryTimers.clear();
        retriesCounted.clear();
        failures.clear();
        forgivenOnce.clear();
        streak = new Map();
        pauses = 0;
        endPause();
        // What was asked before no longer counts, even while the aborted runs are still winding down: a fill queued
        // right after starts its count and its rate afresh.
        completed = 0;
        total = 0;
        rate.start(deps.now());
    };

    return {
        enqueue: (songIds, options = {}) => {
            if (!enabled || songIds.length === 0) return;
            startRunIfIdle();
            lastEnd = 'finished';
            // Only retries waiting (or songs held by a pause): what is asked now is a new count and a new speed, not
            // the end of the last one. The run in a row goes with the count it was taken from; the backoff stays.
            const restart = options.restart === true && running.size === 0 && isActive();
            if (restart) {
                completed = 0;
                total = pending.size;
                streak = new Map();
                rate.start(deps.now());
            }
            for (const songId of songIds) {
                failures.delete(songId);
                forgivenOnce.delete(songId);
                const cancelTimer = retryTimers.get(songId);
                if (cancelTimer) {
                    cancelTimer();
                    retryTimers.delete(songId);
                }
                // A retry a restart counted, asked again: it waits now instead, counted once.
                const counted = retriesCounted.delete(songId);
                if (pending.has(songId)) continue;
                pending.add(songId);
                if (!counted) total += 1;
            }
            // The retries not asked again still wait in this count (once: not again when they come up).
            if (restart) {
                retriesCounted.clear();
                retryTimers.forEach((_cancel, songId) => retriesCounted.add(songId));
                total += retryTimers.size;
            }
            pump();
            emit();
        },
        prioritize: (songIds) => {
            if (!enabled) return;
            // The front is these songs now: the ones put there before and not named go back behind the others, and a
            // run started from there no longer counts as one (as once its song plays): sent back by the breaker, it
            // waits in an ordinary place.
            const named = new Set(songIds);
            const retired = takeOffFront([...prioritized].filter(songId => !named.has(songId)));
            [...startedPrioritized].filter(songId => !named.has(songId)).forEach(songId => startedPrioritized.delete(songId));
            // Idle after a fill the listener stopped, or one the sources could not answer: not started again from here.
            // Runs aborted and still winding down are no fill under way.
            const underWay = pending.size > 0 || retryTimers.size > 0
                || [...running.values()].some(controller => !controller.signal.aborted);
            if (!underWay && lastEnd !== 'finished') {
                if (retired) emit();
                return;
            }
            const front: string[] = [];
            for (const songId of songIds) {
                if (front.includes(songId) || retryTimers.has(songId)) continue;
                // An aborted run still holds its song until it settles: that one is asked for again, as enqueue would.
                const run = running.get(songId);
                if (run && !run.signal.aborted) continue;
                front.push(songId);
            }
            if (front.length === 0) {
                if (retired) emit();
                return;
            }
            const added = front.filter(songId => !pending.has(songId));
            if (added.length > 0) {
                startRunIfIdle();
                lastEnd = 'finished';
                total += added.length;
            }
            // A Set keeps insertion order: the rest is put back behind them, once per call (a few songs per track change).
            placeAtFront(front);
            pump();
            emit();
        },
        unprioritize: (songIds) => {
            // Playing now: its run is no longer from the front either, should the breaker send it back.
            songIds.forEach(songId => startedPrioritized.delete(songId));
            if (takeOffFront(songIds)) emit();
        },
        setEnabled: (next) => {
            if (next === enabled) return;
            enabled = next;
            if (!next) stop('stopped');
            emit();
        },
        cancel: () => {
            stop('stopped');
            emit();
        },
        lift: () => {
            if (pausedUntil === null) return;
            resume();
        },
        drop: (songIds) => {
            if (songIds.length === 0) return;
            const dropped = new Set(songIds);
            dropped.forEach(songId => {
                running.get(songId)?.abort();
                retryTimers.get(songId)?.();
                retryTimers.delete(songId);
                retriesCounted.delete(songId);
                failures.delete(songId);
                forgivenOnce.delete(songId);
                streak.delete(songId);
            });
            dropped.forEach((songId) => {
                pending.delete(songId);
                prioritized.delete(songId);
                startedPrioritized.delete(songId);
            });
            noteIdle();
            emit();
        },
        getProgress: () => progress,
        getRatePerMinute: () => (
            (pending.size > 0 || running.size > 0) && pausedUntil === null ? rate.perMinute(deps.now()) : null
        ),
        getState: () => ({
            enabled,
            paused: pausedUntil !== null,
            streak: [...streak.keys()],
            backoffMs: pauseLength(pauses),
            pendingSongIds: [...pending],
            runningSongIds: [...running.keys()],
            retrySongIds: [...retryTimers.keys()],
        }),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
