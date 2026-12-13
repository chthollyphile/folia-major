import { describe, expect, it } from 'vitest';
import {
    createLocalMetadataFillQueue,
    type LocalMetadataFillQueueDeps,
    type LocalMetadataFillResult,
    type LocalMetadataFillRunContext,
} from '../../../src/services/localMetadataFillQueue';

// test/unit/localLibrary/localMetadataFillQueuePriority.test.ts
// Songs put at the front of the background fill queue (the next songs to play): they wait ahead of every song queued
// the ordinary way, are counted once in the fill they join, and go through the same breaker, backoff and give-up rules.
// They join a fill under way or start one after a fill that finished, never after one stopped or out of reach; the
// song that starts playing goes back behind the others.

interface Timer {
    callback: () => void;
    delayMs: number;
    cancelled: boolean;
}

const settle = async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

const harness = (concurrency = 1, options: Partial<LocalMetadataFillQueueDeps> = {}) => {
    const runs: Array<{
        songId: string;
        signal: AbortSignal;
        context: LocalMetadataFillRunContext;
        end: (outcome: LocalMetadataFillResult) => void;
    }> = [];
    const timers: Timer[] = [];
    const queue = createLocalMetadataFillQueue({
        ...options,
        process: (songId, signal, context) => new Promise((resolve) => { runs.push({ songId, signal, context, end: resolve }); }),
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

        // With a new song beside it, only the new one is counted.
        queue.prioritize(['b', 'new']);
        expect(queue.getState().pendingSongIds).toEqual(['b', 'new', 'c']);
        expect(queue.getProgress().total).toBe(4);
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

describe('local metadata fill queue: when songs may be put at the front', () => {
    it('joins a fill under way', async () => {
        const { queue, runs, finish } = harness();
        queue.enqueue(['a', 'b']);
        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual(['next', 'b']);
        await finish('a', 'matched');
        expect(runs.map(run => run.songId)).toEqual(['next']);
    });

    it('starts a fill on an idle queue that never ran, or whose last fill finished', async () => {
        const fresh = harness();
        fresh.queue.prioritize(['next']);
        expect(fresh.runs.map(run => run.songId)).toEqual(['next']);

        const after = harness();
        after.queue.enqueue(['a']);
        await after.finish('a', 'matched');
        expect(after.queue.getProgress()).toMatchObject({ active: false, lastEnd: 'finished' });
        after.queue.prioritize(['next']);
        expect(after.runs.map(run => run.songId)).toEqual(['next']);
        expect(after.queue.getProgress()).toMatchObject({ active: true, total: 1 });
    });

    it('starts nothing after a fill the listener stopped, even while its aborted runs wind down', async () => {
        const { queue, runs, finish } = harness();
        queue.enqueue(['a', 'b']);
        queue.cancel();
        // a's aborted run still holds its slot.
        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual([]);
        await finish('a', 'skipped');
        expect(queue.getProgress()).toMatchObject({ active: false, lastEnd: 'stopped' });

        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual([]);
        expect(runs).toHaveLength(0);
        expect(queue.getProgress()).toMatchObject({ active: false, lastEnd: 'stopped', total: 0 });

        // Asked from outside, the fill starts again, and songs may be put at its front.
        queue.enqueue(['c']);
        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual(['next']);
    });

    it('starts nothing after a fill that ended with the sources out of reach', async () => {
        const { queue, runs, finish } = harness(1, { breakerThreshold: 2, breakerPauseMs: 60_000 });
        queue.enqueue(['a', 'b']);
        await finish('a', 'failed');
        await finish('b', 'failed');
        expect(queue.getState().paused).toBe(true);
        // The songs left are restored during the pause: the fill ends, no search answered since the trip.
        queue.drop(['a', 'b']);
        expect(queue.getProgress()).toMatchObject({ active: false, lastEnd: 'unreachable' });

        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual([]);
        expect(runs).toHaveLength(0);
        expect(queue.getProgress().lastEnd).toBe('unreachable');
    });
});

describe('local metadata fill queue: the song put at the front starts playing', () => {
    it('goes back behind the songs waiting, as if queued now, and stays queued', async () => {
        const { queue, runs, finish } = harness();
        queue.enqueue(['a', 'b', 'c']);
        queue.prioritize(['next']);
        expect(queue.getState().pendingSongIds).toEqual(['next', 'b', 'c']);

        queue.unprioritize(['next']);

        expect(queue.getState().pendingSongIds).toEqual(['b', 'c', 'next']);
        expect(queue.getProgress().total).toBe(4);
        await finish('a', 'matched');
        expect(runs.map(run => run.songId)).toEqual(['b']);
    });

    it('leaves a song alone that was not put at the front, or is already being searched', async () => {
        const { queue } = harness();
        queue.enqueue(['a', 'b', 'c']);
        queue.unprioritize(['b']);
        expect(queue.getState().pendingSongIds).toEqual(['b', 'c']);

        queue.unprioritize(['a']);
        expect(queue.getState().runningSongIds).toEqual(['a']);
        expect(queue.getState().pendingSongIds).toEqual(['b', 'c']);
    });

    it('tells the run whether its song was put at the front', async () => {
        const { queue, runs, finish } = harness();
        queue.enqueue(['a', 'b']);
        queue.prioritize(['next', 'played']);
        queue.unprioritize(['played']);
        await finish('a', 'matched');
        await finish('next', 'matched');
        await finish('b', 'matched');
        expect(runs.map(run => [run.songId, run.context.prioritized])).toEqual([['played', false]]);

        const ran = harness();
        ran.queue.enqueue(['a']);
        ran.queue.prioritize(['next']);
        expect(ran.runs.map(run => [run.songId, run.context.prioritized])).toEqual([['a', false]]);
        await ran.finish('a', 'matched');
        expect(ran.runs.map(run => [run.songId, run.context.prioritized])).toEqual([['next', true]]);
    });
});
