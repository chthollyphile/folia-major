import { createFillRateMeter } from './localMetadataFillRate';

// src/services/localMetadataFillQueue.ts
// The scheduler behind the background metadata fill of local songs (services/localMetadataFill.ts): a de-duplicating
// queue of song ids, at most `concurrency` songs at once, one run per song at a time, a failed run retried with
// exponential backoff up to `maxFailures` times, a 'no-match' never retried on its own. Cancelling or disabling aborts
// the runs in flight (their signal), drops the pending ones and the retry timers (dropping some songs does the same
// for those songs only); an aborted run still holds its song
// and its slot until it settles, so a song is never run twice at once. Knows nothing of songs or the network: the run
// itself is `deps.process`. Model: test/formal/localMetadataFillQueue.model.test.ts.

export type LocalMetadataFillOutcome = 'matched' | 'no-match' | 'failed' | 'skipped';

export interface LocalMetadataFillQueueDeps {
    /**
     * Runs one song. Must write nothing once `signal` is aborted. A throw counts as 'failed' unless the signal was
     * aborted, when the run's result is dropped either way.
     */
    process: (songId: string, signal: AbortSignal) => Promise<LocalMetadataFillOutcome>;
    /** Calls `callback` after `delayMs`; returns a function that cancels it. */
    schedule: (callback: () => void, delayMs: number) => () => void;
    now: () => number;
    concurrency?: number;
    maxFailures?: number;
    retryBaseMs?: number;
}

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
}

export interface LocalMetadataFillQueueState {
    enabled: boolean;
    pendingSongIds: readonly string[];
    runningSongIds: readonly string[];
    retrySongIds: readonly string[];
}

export interface LocalMetadataFillQueue {
    /** Queues songs; a song already pending is not queued twice, one running is run again after it settles. Ignored while disabled. */
    enqueue: (songIds: readonly string[]) => void;
    /** Off cancels everything (as cancel) and refuses new songs until on again. */
    setEnabled: (enabled: boolean) => void;
    cancel: () => void;
    /**
     * Lets go of these songs only: their runs in flight are aborted (their results dropped), and they leave the
     * pending list and the retry timers. For a restore of some songs; the others keep going.
     */
    drop: (songIds: readonly string[]) => void;
    getProgress: () => LocalMetadataFillProgress;
    /** Songs finished per minute lately (localMetadataFillRate.ts), read at `deps.now()`; null while idle or too early to say. */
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

export const createLocalMetadataFillQueue = (deps: LocalMetadataFillQueueDeps): LocalMetadataFillQueue => {
    const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
    const maxFailures = Math.max(1, deps.maxFailures ?? LOCAL_METADATA_FILL_MAX_FAILURES);
    const retryBaseMs = deps.retryBaseMs ?? LOCAL_METADATA_FILL_RETRY_BASE_MS;
    /** Waiting to run, in queueing order (a Set keeps insertion order): membership and removal are O(1) at library scale. */
    const pending = new Set<string>();
    const running = new Map<string, AbortController>();
    const retryTimers = new Map<string, () => void>();
    /** Failed runs in a row per song, since it was last queued from outside. */
    const failures = new Map<string, number>();
    const listeners = new Set<() => void>();
    let enabled = true;
    let completed = 0;
    let total = 0;
    let lastFinishedAt: number | null = null;
    const rate = createFillRateMeter();
    let progress: LocalMetadataFillProgress = {
        active: false, pending: 0, running: 0, waitingRetry: 0, completed: 0, total: 0, lastFinishedAt: null,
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
        rate.start(deps.now());
    };

    const settle = (songId: string, controller: AbortController, outcome: LocalMetadataFillOutcome) => {
        if (running.get(songId) === controller) running.delete(songId);
        if (!controller.signal.aborted) {
            completed += 1;
            rate.record(deps.now());
            if (outcome === 'failed') {
                const count = (failures.get(songId) ?? 0) + 1;
                failures.set(songId, count);
                // Queued again meanwhile: that run is the retry.
                if (count < maxFailures && enabled && !pending.has(songId)) {
                    const cancelTimer = deps.schedule(() => {
                        retryTimers.delete(songId);
                        if (!enabled) return;
                        if (!pending.has(songId)) {
                            pending.add(songId);
                            total += 1;
                        }
                        pump();
                        emit();
                    }, retryBaseMs * 2 ** (count - 1));
                    retryTimers.set(songId, cancelTimer);
                }
            } else {
                failures.delete(songId);
            }
        }
        pump();
        if (!isActive()) lastFinishedAt = deps.now();
        emit();
    };

    const start = (songId: string) => {
        const controller = new AbortController();
        running.set(songId, controller);
        let result: Promise<LocalMetadataFillOutcome>;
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
        if (!enabled) return;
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
        retryTimers.forEach(cancelTimer => cancelTimer());
        retryTimers.clear();
        failures.clear();
    };

    return {
        enqueue: (songIds) => {
            if (!enabled || songIds.length === 0) return;
            startRunIfIdle();
            for (const songId of songIds) {
                failures.delete(songId);
                const cancelTimer = retryTimers.get(songId);
                if (cancelTimer) {
                    cancelTimer();
                    retryTimers.delete(songId);
                }
                if (pending.has(songId)) continue;
                pending.add(songId);
                total += 1;
            }
            pump();
            emit();
        },
        setEnabled: (next) => {
            if (next === enabled) return;
            enabled = next;
            if (!next) cancelAll();
            emit();
        },
        cancel: () => {
            cancelAll();
            emit();
        },
        drop: (songIds) => {
            if (songIds.length === 0) return;
            const dropped = new Set(songIds);
            dropped.forEach(songId => {
                running.get(songId)?.abort();
                retryTimers.get(songId)?.();
                retryTimers.delete(songId);
                failures.delete(songId);
            });
            dropped.forEach(songId => pending.delete(songId));
            emit();
        },
        getProgress: () => progress,
        getRatePerMinute: () => (isActive() ? rate.perMinute(deps.now()) : null),
        getState: () => ({
            enabled,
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
