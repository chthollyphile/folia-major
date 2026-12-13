import { describe, expect, it } from 'vitest';
import {
    createLocalMetadataFillQueue,
    type LocalMetadataFillQueueDeps,
    type LocalMetadataFillResult,
} from '../../../src/services/localMetadataFillQueue';

// test/unit/localLibrary/localMetadataFillQueuePriority.test.ts
// Songs put at the front of the background fill queue (the next songs to play): they wait ahead of every song queued
// the ordinary way, are counted once in the fill they join, and go through the same breaker, backoff and give-up rules.

interface Timer {
    callback: () => void;
    delayMs: number;
    cancelled: boolean;
}

const settle = async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

const harness = (concurrency = 1, options: Partial<LocalMetadataFillQueueDeps> = {}) => {
    const runs: Array<{ songId: string; signal: AbortSignal; end: (outcome: LocalMetadataFillResult) => void }> = [];
    const timers: Timer[] = [];
    const queue = createLocalMetadataFillQueue({
        ...options,
        process: (songId, signal) => new Promise((resolve) => { runs.push({ songId, signal, end: resolve }); }),
        schedule: (callback, delayMs) => {
            const timer = { callback, delayMs, cancelled: false };
            timers.push(timer);
            return () => { timer.cancelled = true; };
        },
        now: () => 0,
        concurrency,
    });
    const finish = async (songId: string, outcome: LocalMetadataFillResult) => {
        const index = runs.findIndex(run => run.songId === songId);
        runs.splice(index, 1)[0].end(outcome);
        await settle();
    };
    const live = () => timers.filter(timer => !timer.cancelled);
    const fire = async (timer: Timer) => {
        timer.cancelled = true;
        timer.callback();
        await settle();
    };
    return { queue, runs, finish, live, fire };
};

describe('local metadata fill queue: songs put at the front', () => {
    it('waits ahead of the songs queued before, in the order given, and runs next', async () => {
        const { queue, finish, runs } = harness();
        queue.enqueue(['a', 'b', 'c']);
        expect(queue.getState().pendingSongIds).toEqual(['b', 'c']);

        queue.prioritize(['next', 'after-next']);
        expect(queue.getState().pendingSongIds).toEqual(['next', 'after-next', 'b', 'c']);

        await finish('a', 'matched');
        expect(runs.map(run => run.songId)).toEqual(['next']);
    });

    it('moves a song already waiting to the front without counting it again', () => {
        const { queue } = harness();
        queue.enqueue(['a', 'b', 'c']);
        expect(queue.getProgress().total).toBe(3);

        queue.prioritize(['c']);

        expect(queue.getState().pendingSongIds).toEqual(['c', 'b']);
        expect(queue.getProgress().total).toBe(3);
    });

    it('counts a song it adds in the fill under way, and starts a fill of its own on an idle queue', async () => {
        const { queue, finish } = harness();
        queue.enqueue(['a']);
        queue.prioritize(['next']);
        expect(queue.getProgress()).toMatchObject({ total: 2, completed: 0 });
        await finish('a', 'matched');
        await finish('next', 'matched');
        expect(queue.getProgress()).toMatchObject({ active: false, total: 2, completed: 2 });

        queue.prioritize(['later']);
        expect(queue.getProgress()).toMatchObject({ active: true, total: 1, completed: 0 });
    });

    it('leaves a song alone that is already being searched, or waiting out its retry backoff', async () => {
        const { queue, finish, live } = harness(1, { retryBaseMs: 1000 });
        queue.enqueue(['a', 'b']);
        queue.prioritize(['a']);
        // Running: not queued to run again after it.
        expect(queue.getState().pendingSongIds).toEqual(['b']);

        await finish('a', 'failed');
        expect(queue.getState().retrySongIds).toEqual(['a']);
        queue.prioritize(['a']);
        // Its backoff is kept: it is not taken off its retry timer to the front.
        expect(queue.getState().retrySongIds).toEqual(['a']);
        expect(queue.getState().pendingSongIds).toEqual([]);
        expect(live()).toHaveLength(1);
    });

    it('does not start the failure count over: a song given up stays given up after one more failure', async () => {
        const { queue, finish, live, fire } = harness(1, { maxFailures: 2, retryBaseMs: 1000 });
        queue.enqueue(['a']);
        await finish('a', 'failed');
        await fire(live()[0]);
        await finish('a', 'failed');
        expect(queue.getState().retrySongIds).toEqual([]);

        queue.prioritize(['a']);
        await finish('a', 'failed');

        // Queued again by hand (enqueue) it would be retried; put at the front it is not.
        expect(queue.getState().retrySongIds).toEqual([]);
        expect(live()).toHaveLength(0);
    });

    it('only queues during a breaker pause: nothing starts before the pause is over', async () => {
        const { queue, finish, runs } = harness(1, { breakerThreshold: 2, breakerPauseMs: 60_000 });
        queue.enqueue(['a', 'b', 'c']);
        await finish('a', 'failed');
        await finish('b', 'failed');
        expect(queue.getState().paused).toBe(true);

        queue.prioritize(['next']);

        expect(runs).toHaveLength(0);
        expect(queue.getState().pendingSongIds[0]).toBe('next');
        queue.lift();
        expect(runs.map(run => run.songId)).toEqual(['next']);
    });

    it('lets go of a song put at the front once it is dropped, and queues it behind the others when it comes back', async () => {
        const { queue, runs, finish } = harness();
        queue.enqueue(['a', 'b']);
        queue.prioritize(['next']);
        queue.drop(['next']);
        expect(queue.getState().pendingSongIds).toEqual(['b']);

        queue.enqueue(['next']);
        expect(queue.getState().pendingSongIds).toEqual(['b', 'next']);
        await finish('a', 'matched');
        expect(runs.map(run => run.songId)).toEqual(['b']);
    });

    it('is ignored while the fill is switched off', () => {
        const { queue } = harness();
        queue.setEnabled(false);
        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual([]);
        expect(queue.getProgress().total).toBe(0);
    });
});
