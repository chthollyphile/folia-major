import { describe, expect, it } from 'vitest';
import { createLocalMetadataFillQueue } from '../../../src/services/localMetadataFillQueue';

// test/unit/localLibrary/localMetadataFillQueue.test.ts
// The background fill queue: how many songs it runs at once, and at library scale queueing a whole library must not
// block the main thread.

const idleQueue = () => createLocalMetadataFillQueue({
    process: () => new Promise(() => {}),
    schedule: () => () => {},
    now: () => 0,
});

const songIds = (count: number, prefix = 'local') => Array.from({ length: count }, (_, index) => `${prefix}_${1700000000000 + index}`);

describe('local metadata fill queue at scale', () => {
    it('runs four songs at once by default', () => {
        const queue = idleQueue();
        queue.enqueue(songIds(6));
        expect(queue.getState().runningSongIds).toHaveLength(4);
        expect(queue.getState().pendingSongIds).toHaveLength(2);
    });

    // 第二轮中-6：入队去重按集合查，不按数组逐个比；上万首入队的耗时随规模线性增长。
    it('queues tens of thousands of songs without a quadratic cost', () => {
        const queue = idleQueue();
        const library = songIds(40_000);

        const started = performance.now();
        queue.enqueue(library);
        // Queued again (a second fill over the same library), with some new ones.
        queue.enqueue([...library, ...songIds(1_000, 'new')]);
        queue.drop(library.slice(0, 20_000));
        queue.enqueue(library.slice(0, 20_000));
        const elapsed = performance.now() - started;

        const state = queue.getState();
        // Four runs (the default concurrency; the dropped ones never settle here), every song waits once.
        expect(state.runningSongIds).toHaveLength(4);
        expect(state.pendingSongIds).toHaveLength(41_000);
        expect(new Set(state.pendingSongIds).size).toBe(state.pendingSongIds.length);
        // Linear work here is a few tens of milliseconds; a pairwise check over 40 000 songs takes seconds.
        expect(elapsed).toBeLessThan(1_000);
    }, 60_000);
});
