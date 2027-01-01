import { describe, expect, it } from 'vitest';
import {
    createFillRateMeter,
    FILL_RATE_MIN_SAMPLES,
    FILL_RATE_MIN_SPAN_MS,
    FILL_RATE_WINDOW_MS,
} from '../../../src/services/localMetadataFillRate';
import { createLocalMetadataFillQueue } from '../../../src/services/localMetadataFillQueue';

// test/unit/localLibrary/localMetadataFillRate.test.ts
// How fast the background metadata fill gets through songs: songs per minute over the last window, nothing while too
// little has happened to say.

describe('local metadata fill rate', () => {
    it('says nothing until the run has lasted long enough and finished a few songs', () => {
        const meter = createFillRateMeter();
        meter.start(0);
        expect(meter.perMinute(0)).toBeNull();
        // Many songs at once, but too soon to tell a rate from a burst.
        for (let index = 0; index < 10; index += 1) meter.record(1_000);
        expect(meter.perMinute(FILL_RATE_MIN_SPAN_MS - 1)).toBeNull();
        // Long enough, but too few songs.
        const slow = createFillRateMeter();
        slow.start(0);
        for (let index = 0; index < FILL_RATE_MIN_SAMPLES - 1; index += 1) slow.record(1_000 * (index + 1));
        expect(slow.perMinute(FILL_RATE_MIN_SPAN_MS * 2)).toBeNull();
    });

    it('counts songs per minute over the time the run has lasted, while that is shorter than the window', () => {
        const meter = createFillRateMeter();
        meter.start(0);
        // 10 songs in the first 20 seconds: 30 a minute.
        for (let second = 2; second <= 20; second += 2) meter.record(second * 1_000);
        expect(meter.perMinute(20_000)).toBeCloseTo(30);
    });

    it('forgets songs older than the window, so the rate follows a slowdown', () => {
        const meter = createFillRateMeter();
        meter.start(0);
        // Fast for the first minute: one a second.
        for (let second = 1; second <= 60; second += 1) meter.record(second * 1_000);
        expect(meter.perMinute(60_000)).toBeCloseTo(60);
        // Then one every ten seconds for a whole window.
        for (let second = 70; second <= 60 + FILL_RATE_WINDOW_MS / 1_000; second += 10) meter.record(second * 1_000);
        expect(meter.perMinute(60_000 + FILL_RATE_WINDOW_MS)).toBeCloseTo(6);
        // Nothing more for a whole window: nothing a minute.
        expect(meter.perMinute(60_000 + FILL_RATE_WINDOW_MS * 2 + 1)).toBe(0);
    });

    it('starts over with a new run', () => {
        const meter = createFillRateMeter();
        meter.start(0);
        for (let second = 1; second <= 30; second += 1) meter.record(second * 1_000);
        meter.start(100_000);
        expect(meter.perMinute(100_000 + FILL_RATE_MIN_SPAN_MS)).toBeNull();
    });

    it('is what the queue reports while it runs, and nothing once it is idle', async () => {
        let now = 0;
        const runs: Array<() => void> = [];
        const queue = createLocalMetadataFillQueue({
            process: () => new Promise((resolve) => { runs.push(() => resolve('no-match')); }),
            schedule: () => () => {},
            now: () => now,
            concurrency: 1,
        });
        queue.enqueue(['a', 'b', 'c', 'd', 'e']);
        expect(queue.getRatePerMinute()).toBeNull();
        for (let index = 0; index < 4; index += 1) {
            now += 5_000;
            runs.shift()!();
            await Promise.resolve();
            await Promise.resolve();
        }
        // Four songs in 20 seconds.
        expect(queue.getRatePerMinute()).toBeCloseTo(12);
        runs.shift()!();
        await Promise.resolve();
        await Promise.resolve();
        expect(queue.getProgress().active).toBe(false);
        expect(queue.getRatePerMinute()).toBeNull();
    });
});
