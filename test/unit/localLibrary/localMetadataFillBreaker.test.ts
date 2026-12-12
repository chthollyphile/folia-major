import { describe, expect, it } from 'vitest';
import {
    createLocalMetadataFillQueue,
    LOCAL_METADATA_FILL_BREAKER_MAX_PAUSE_MS,
    LOCAL_METADATA_FILL_BREAKER_PAUSE_MS,
    LOCAL_METADATA_FILL_BREAKER_THRESHOLD,
    type LocalMetadataFillForgiven,
    type LocalMetadataFillQueueDeps,
    type LocalMetadataFillResult,
} from '../../../src/services/localMetadataFillQueue';

// test/unit/localLibrary/localMetadataFillBreaker.test.ts
// The breaker over the background fill queue: enough failed runs in a row stop every search for a while, those
// failures are taken back (they do not count towards giving a song up), and a run that fails during the pause is not
// counted either. The pause backs off (5, 10, 20, 40, 60 minutes; an answer starts it over) and a trip with nothing to
// take back after the longest pause ends the fill. Also: a cancel starts the count and the speed afresh, and there is
// no speed with only retries left.

interface Timer {
    callback: () => void;
    delayMs: number;
    cancelled: boolean;
}

const settle = async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

const harness = (concurrency = 1, options: Partial<LocalMetadataFillQueueDeps> = {}) => {
    let now = 0;
    const runs: Array<{ songId: string; signal: AbortSignal; end: (outcome: LocalMetadataFillResult) => void }> = [];
    const timers: Timer[] = [];
    const forgiven: string[][] = [];
    const forgivenFailures: LocalMetadataFillForgiven[][] = [];
    const queue = createLocalMetadataFillQueue({
        ...options,
        process: (songId, signal) => new Promise((resolve) => { runs.push({ songId, signal, end: resolve }); }),
        schedule: (callback, delayMs) => {
            const timer = { callback, delayMs, cancelled: false };
            timers.push(timer);
            return () => { timer.cancelled = true; };
        },
        now: () => now,
        concurrency,
        onFailuresForgiven: (failed) => {
            forgiven.push(failed.map(failure => failure.songId));
            forgivenFailures.push([...failed]);
        },
    });
    const finish = async (outcome: LocalMetadataFillResult) => {
        runs.shift()!.end(outcome);
        await settle();
    };
    const live = () => timers.filter(timer => !timer.cancelled);
    const fire = async (timer: Timer) => {
        timer.cancelled = true;
        timer.callback();
        await settle();
    };
    return { queue, runs, timers, live, forgiven, forgivenFailures, finish, fire, advance: (ms: number) => { now += ms; } };
};

const songs = (count: number) => Array.from({ length: count }, (_, index) => `s${index}`);

describe('local metadata fill breaker', () => {
    it('pauses every search after enough failed runs in a row, takes those failures back, and goes on after the pause', async () => {
        const { queue, runs, live, forgiven, finish, fire } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');

        // Nothing new started, the failed songs wait again instead of retrying, and the pause is shown.
        expect(runs).toHaveLength(0);
        expect(queue.getState().paused).toBe(true);
        expect(queue.getProgress().pausedUntil).toBe(LOCAL_METADATA_FILL_BREAKER_PAUSE_MS);
        expect(queue.getState().retrySongIds).toEqual([]);
        expect([...queue.getState().pendingSongIds].sort()).toEqual(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1).sort());
        expect(forgiven).toEqual([songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD)]);
        const pause = live();
        expect(pause).toHaveLength(1);
        expect(pause[0].delayMs).toBe(LOCAL_METADATA_FILL_BREAKER_PAUSE_MS);

        await fire(pause[0]);
        expect(queue.getState().paused).toBe(false);
        expect(queue.getProgress().pausedUntil).toBeNull();
        expect(runs.map(run => run.songId)).toEqual([`s${LOCAL_METADATA_FILL_BREAKER_THRESHOLD}`]);
    });

    it('does not give a song up for failures the breaker took back', async () => {
        const { queue, runs, live, forgiven, finish, fire } = harness();
        // s0 fails twice on its own (one short of being given up), then the others fail after it.
        queue.enqueue(['s0']);
        await finish('failed');
        await fire(live()[0]);
        await finish('failed');
        expect(queue.getState().retrySongIds).toEqual(['s0']);
        // Failing again does not lengthen the run: s0 is one song in it.
        expect(queue.getState().streak).toEqual(['s0']);
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD).slice(1));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD - 1; index += 1) await finish('failed');
        expect(queue.getState().paused).toBe(true);
        // Both of s0's failures were in the run: both taken back.
        expect(forgiven[0].filter(songId => songId === 's0')).toHaveLength(2);
        await fire(live().find(timer => timer.delayMs === LOCAL_METADATA_FILL_BREAKER_PAUSE_MS)!);

        // One more failure is still retried.
        while (runs[0]?.songId !== 's0') await finish('matched');
        await finish('failed');
        expect(queue.getState().retrySongIds).toContain('s0');
    });

    // 中-A：两首一直失败的歌（审查的复现）：熔断不能让「三次后放弃」失效，补全最终停下。
    it('still gives up two songs that always fail, and stops', async () => {
        const { queue, runs, live, finish, fire } = harness(4);
        let ran = 0;
        queue.enqueue(['a', 'b']);
        for (let guard = 0; guard < 200 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) {
                ran += 1;
                await finish('failed');
            } else {
                await fire(live()[0]);
            }
        }

        expect(queue.getProgress().active).toBe(false);
        expect(queue.getState().paused).toBe(false);
        expect(ran).toBe(2 * 3);
    });

    // 中-A：每首最多被放过一次：放过之后再失败照常计次，三次后照常放弃；音源一直不通时所有歌最终放弃。
    it('lets each song off once: after the pause its failures count, and every song is given up in the end', async () => {
        const count = LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1;
        const { queue, runs, live, forgiven, finish, fire } = harness(4);
        const ran = new Map<string, number>();
        queue.enqueue(songs(count));
        for (let guard = 0; guard < 500 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) {
                ran.set(runs[0].songId, (ran.get(runs[0].songId) ?? 0) + 1);
                await finish('failed');
            } else {
                await fire(live()[0]);
            }
        }

        expect(queue.getProgress().active).toBe(false);
        // Each song once let off, so at most one failure more than the limit.
        expect(new Set(forgiven.flat()).size).toBe(count);
        expect(forgiven.flat()).toHaveLength(count);
        ran.forEach(times => expect(times).toBeLessThanOrEqual(3 + 1));
    });

    it('takes the runs it lets off back off the finished count: they wait again', async () => {
        const { queue, finish } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');

        expect(queue.getProgress()).toMatchObject({ completed: 0, total: LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1 });
    });

    it('starts the speed afresh when the pause is over', async () => {
        const { queue, live, finish, fire, advance } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 4));
        for (let index = 0; index < 3; index += 1) {
            advance(5_000);
            await finish('matched');
        }
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');
        advance(LOCAL_METADATA_FILL_BREAKER_PAUSE_MS);
        await fire(live().find(timer => timer.delayMs === LOCAL_METADATA_FILL_BREAKER_PAUSE_MS)!);

        // Not "0 a minute" from the songs of before the pause.
        expect(queue.getRatePerMinute()).toBeNull();
    });

    it('ends the pause when lifted by hand', async () => {
        const { queue, runs, live, finish } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');
        expect(queue.getState().paused).toBe(true);

        queue.lift();
        expect(queue.getState().paused).toBe(false);
        expect(live().filter(timer => timer.delayMs === LOCAL_METADATA_FILL_BREAKER_PAUSE_MS)).toHaveLength(0);
        expect(runs).toHaveLength(1);
    });

    it('starts the count over on an answer: a no-match between failures keeps the queue going', async () => {
        const { queue, finish } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD - 1; index += 1) await finish('failed');
        await finish('no-match');
        await finish('failed');
        expect(queue.getState().paused).toBe(false);
    });

    it('counts no failure of a run that ends during the pause, and runs that song again after it', async () => {
        const { queue, runs, live, forgiven, finish } = harness(2);
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');
        expect(queue.getState().paused).toBe(true);
        // One run was still out when the breaker tripped.
        expect(runs).toHaveLength(1);
        const late = runs[0].songId;
        await finish('failed');

        expect(queue.getState().retrySongIds).not.toContain(late);
        expect(queue.getState().pendingSongIds).toContain(late);
        expect(forgiven.at(-1)).toEqual([late]);
        expect(live().filter(timer => timer.delayMs !== LOCAL_METADATA_FILL_BREAKER_PAUSE_MS)).toHaveLength(0);
    });

    it('lifts the pause on cancel', async () => {
        const { queue, runs, live, finish } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD));
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');
        expect(queue.getState().paused).toBe(true);

        queue.cancel();
        expect(queue.getState().paused).toBe(false);
        expect(live()).toHaveLength(0);
        queue.enqueue(['again']);
        expect(runs.map(run => run.songId)).toEqual(['again']);
    });
});

describe('local metadata fill progress after a cancel', () => {
    it('starts the count and the speed afresh when songs are queued right after a cancel', async () => {
        const { queue, runs, finish, advance } = harness(2);
        queue.enqueue(songs(6));
        for (let index = 0; index < 4; index += 1) {
            advance(5_000);
            await finish('matched');
        }
        expect(queue.getRatePerMinute()).not.toBeNull();

        // The aborted runs are still winding down when the next fill is queued.
        queue.cancel();
        expect(runs).toHaveLength(2);
        queue.enqueue(['next']);

        expect(queue.getProgress()).toMatchObject({ completed: 0, total: 1 });
        expect(queue.getRatePerMinute()).toBeNull();
    });

    it('gives no speed while only retry timers are left', async () => {
        const { queue, finish, advance } = harness();
        queue.enqueue(songs(4));
        for (let index = 0; index < 3; index += 1) {
            advance(5_000);
            await finish('matched');
        }
        advance(5_000);
        await finish('failed');

        expect(queue.getProgress()).toMatchObject({ active: true, pending: 0, running: 0, waitingRetry: 1 });
        expect(queue.getRatePerMinute()).toBeNull();
    });
});

const MINUTE = 60_000;
const isPause = (timer: Timer) => timer.delayMs >= LOCAL_METADATA_FILL_BREAKER_PAUSE_MS;

describe('local metadata fill breaker: one fill at a time', () => {
    // 中-1：这一串连续失败跨过空闲不清零，熔断扣的是上一轮的次数，进度变负数、上一轮放弃的歌被重新排进来。
    it('does not carry the run of failures of a fill that ended into the next one', async () => {
        const { queue, runs, live, forgiven, finish, fire } = harness();
        queue.enqueue(['a', 'b', 'c', 'd']);
        for (let guard = 0; guard < 100 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) await finish('failed');
            else await fire(live()[0]);
        }
        expect(queue.getProgress().active).toBe(false);

        // A new song (a file changed) fails once: one song in the run of this fill, not the fifth.
        queue.enqueue(['e']);
        await finish('failed');

        expect(queue.getState().paused).toBe(false);
        expect(forgiven).toEqual([]);
        expect(queue.getState().pendingSongIds).toEqual([]);
        expect(queue.getProgress()).toMatchObject({ completed: 1, total: 1 });
    });

    // 低-1：暂停里失败、被放过的那首正好又被外面排进来：它的这一次不该在 total 里多占一格。
    it('ends at all songs done when a song let off during the pause was queued again while it ran', async () => {
        const { queue, runs, live, finish, fire } = harness(2);
        queue.enqueue(['a', 'b', 'c', 'd', 'e', 'f']);
        for (let index = 0; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish('failed');
        expect(queue.getState().paused).toBe(true);
        expect(runs.map(run => run.songId)).toEqual(['f']);
        queue.enqueue(['f']);
        await finish('failed');
        await fire(live().find(isPause)!);
        for (let guard = 0; guard < 100 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) await finish('matched');
            else await fire(live()[0]);
        }

        const progress = queue.getProgress();
        expect(progress.active).toBe(false);
        expect(progress.completed).toBe(progress.total);
    });

    // 低-2：每一次失败各带「写没写进库」，跟着这一串走；撤回时如实交出。
    it('hands back with each failure taken back whether its run stored it', async () => {
        const { queue, forgivenFailures, finish } = harness();
        queue.enqueue(songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD));
        await finish({ outcome: 'failed', stored: true });
        await finish('failed');
        for (let index = 2; index < LOCAL_METADATA_FILL_BREAKER_THRESHOLD; index += 1) await finish({ outcome: 'failed', stored: index % 2 === 0 });

        expect(forgivenFailures).toEqual([songs(LOCAL_METADATA_FILL_BREAKER_THRESHOLD).map((songId, index) => ({
            songId,
            stored: index === 0 || (index >= 2 && index % 2 === 0),
        }))]);
    });

    // 低-3（R7）：不在暂停时手动「匹配全部」不动速度。
    it('leaves the speed alone when lifted while not paused', async () => {
        const { queue, finish, advance } = harness();
        queue.enqueue(songs(6));
        for (let index = 0; index < 4; index += 1) {
            advance(5_000);
            await finish('matched');
        }
        const rate = queue.getRatePerMinute();
        expect(rate).not.toBeNull();

        queue.lift();
        expect(queue.getRatePerMinute()).toBe(rate);
    });
});

describe('local metadata fill breaker backoff', () => {
    it('pauses 5, 10, 20, 40, then 60 minutes, and ends the fill when there is nothing left to take back', async () => {
        const { queue, runs, live, finish, fire } = harness(1, { breakerThreshold: 1, maxFailures: 10 });
        const pauses: number[] = [];
        queue.enqueue(['s0']);
        for (let guard = 0; guard < 100 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) {
                await finish('failed');
                continue;
            }
            const timer = live().find(isPause) ?? live()[0];
            if (isPause(timer)) pauses.push(timer.delayMs);
            await fire(timer);
        }

        expect(pauses).toEqual([5, 10, 20, 40, 60].map(minutes => minutes * MINUTE));
        expect(queue.getProgress()).toMatchObject({ active: false, pausedUntil: null, lastEnd: 'unreachable' });
        expect(queue.getState().paused).toBe(false);
    });

    it('never pauses longer than the longest pause while there is something to take back', async () => {
        const { queue, runs, live, finish, fire } = harness(1, { breakerThreshold: 1, maxFailures: 1 });
        const pauses: number[] = [];
        queue.enqueue(songs(8));
        for (let guard = 0; guard < 200 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) {
                await finish('failed');
                continue;
            }
            const timer = live()[0];
            if (isPause(timer)) pauses.push(timer.delayMs);
            await fire(timer);
        }

        // Each song is let off once, so every trip has something to take back: 60 minutes at most, and on.
        expect(pauses.slice(0, 6)).toEqual([5, 10, 20, 40, 60, 60].map(minutes => minutes * MINUTE));
        expect(Math.max(...pauses)).toBe(LOCAL_METADATA_FILL_BREAKER_MAX_PAUSE_MS);
        expect(queue.getProgress().active).toBe(false);
    });

    it('starts the backoff over after a search is answered', async () => {
        const { queue, live, finish, fire } = harness(1, { breakerThreshold: 1, maxFailures: 10 });
        queue.enqueue(['s0']);
        await finish('failed');
        await fire(live().find(isPause)!);
        await finish('failed');
        expect(live().find(isPause)?.delayMs).toBe(10 * MINUTE);
        expect(queue.getState().backoffMs).toBe(20 * MINUTE);
        queue.enqueue(['s1']);
        await fire(live().find(isPause)!);
        await finish('no-match');
        expect(queue.getState().backoffMs).toBe(5 * MINUTE);

        // s0's retry: it fails again, and the pause is the first length again.
        await fire(live()[0]);
        await finish('failed');
        expect(live().find(isPause)?.delayMs).toBe(5 * MINUTE);
    });

    it('starts the backoff over with the next fill', async () => {
        const { queue, runs, live, finish, fire } = harness(1, { breakerThreshold: 1, maxFailures: 10 });
        queue.enqueue(['s0']);
        for (let guard = 0; guard < 100 && (runs.length > 0 || live().length > 0); guard += 1) {
            if (runs.length > 0) await finish('failed');
            else await fire(live().find(isPause) ?? live()[0]);
        }
        expect(queue.getProgress().lastEnd).toBe('unreachable');

        queue.enqueue(['s0']);
        expect(queue.getProgress().lastEnd).toBe('finished');
        await finish('failed');
        expect(live().find(isPause)?.delayMs).toBe(5 * MINUTE);
    });
});

describe('local metadata fill end', () => {
    it('tells a fill stopped by hand from one that finished, at the time it was stopped', async () => {
        const { queue, runs, finish, advance } = harness();
        queue.enqueue(songs(2));
        advance(1_000);
        await finish('matched');
        advance(1_000);
        queue.cancel();
        advance(1_000);
        await finish('matched');

        expect(queue.getProgress()).toMatchObject({ active: false, lastEnd: 'stopped', lastFinishedAt: 2_000 });
        expect(runs).toHaveLength(0);

        queue.enqueue(['again']);
        advance(1_000);
        await finish('matched');
        expect(queue.getProgress()).toMatchObject({ lastEnd: 'finished', lastFinishedAt: 4_000 });
    });

    it('counts switching every field off as a stop', async () => {
        const { queue } = harness();
        queue.enqueue(songs(2));
        queue.setEnabled(false);

        expect(queue.getProgress()).toMatchObject({ active: true, lastEnd: 'stopped' });
    });
});
