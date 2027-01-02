import { describe, expect, it, vi } from 'vitest';
import { createLyricPrematchStore, LYRIC_PREMATCH_TTL_MS } from '@/services/lyricPrematch';

// test/unit/lyrics/lyricPrematch.test.ts
// The lyric matches made ahead of time for the next library song, kept in memory: the play takes a match made for the
// same inputs (waiting for it when it is still under way, so one request serves both), runs its own when there is none,
// it failed, it went stale or it was made for other inputs, and a song no longer next is let go.

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const harness = () => {
    let now = 0;
    const store = createLyricPrematchStore({ now: () => now });
    return { store, advance: (ms: number) => { now += ms; } };
};

describe('lyric prematch store', () => {
    it('hands the play a match made ahead of time, without asking again', async () => {
        const { store } = harness();
        store.start('local:b', 'fp', async () => 'prematched');
        await flush();
        const own = vi.fn(async () => 'own');

        await expect(store.take('local:b', 'fp', own)).resolves.toBe('prematched');
        expect(own).not.toHaveBeenCalled();
        // Taken: not handed out a second time.
        expect(store.view()).toEqual([]);
    });

    it('lets the play wait for a match still under way instead of starting a second one', async () => {
        const { store } = harness();
        const prematch = deferred<string>();
        const run = vi.fn(() => prematch.promise);
        store.start('local:b', 'fp', run);
        const own = vi.fn(async () => 'own');

        const taken = store.take('local:b', 'fp', own);
        // A prefetch pass asking again meanwhile joins it too.
        store.start('local:b', 'fp', run);
        prematch.resolve('prematched');

        await expect(taken).resolves.toBe('prematched');
        expect(run).toHaveBeenCalledTimes(1);
        expect(own).not.toHaveBeenCalled();
    });

    it('does not start a prematch while the play is matching the same song', async () => {
        const { store } = harness();
        const playing = deferred<string>();
        const taken = store.take('local:b', 'fp', () => playing.promise);
        const prematch = vi.fn(async () => 'prematched');

        store.start('local:b', 'fp', prematch);
        store.start('local:b', 'other-fp', prematch);
        playing.resolve('own');

        await expect(taken).resolves.toBe('own');
        expect(prematch).not.toHaveBeenCalled();
    });

    it('hands the play only a hit: a prematch that found nothing leaves the play to ask again, before or while it waited', async () => {
        const { store } = harness();
        const isHit = (found: string | null) => found !== null;
        store.start<string | null>('local:b', 'fp', async () => null, isHit);
        await flush();
        expect(store.view()).toEqual([]);
        const own = vi.fn(async () => 'own');
        await expect(store.take<string | null>('local:b', 'fp', own)).resolves.toBe('own');
        expect(own).toHaveBeenCalledTimes(1);

        const prematch = deferred<string | null>();
        store.start('local:c', 'fp', () => prematch.promise, isHit);
        const ownC = vi.fn(async () => 'own');
        const taken = store.take<string | null>('local:c', 'fp', ownC);
        prematch.resolve(null);
        await expect(taken).resolves.toBe('own');
        expect(ownC).toHaveBeenCalledTimes(1);
    });

    it('hands the play what its own match found, a miss included, and a second play joins it', async () => {
        const { store } = harness();
        const playing = deferred<string | null>();
        const first = store.take<string | null>('local:b', 'fp', () => playing.promise);
        const second = vi.fn(async () => 'second');
        const joined = store.take<string | null>('local:b', 'fp', second);
        playing.resolve(null);
        await expect(first).resolves.toBeNull();
        await expect(joined).resolves.toBeNull();
        expect(second).not.toHaveBeenCalled();
    });

    it('runs the play\'s own match when the prematch failed, before or while the play waited', async () => {
        const { store } = harness();
        store.start('local:b', 'fp', async () => { throw new Error('offline'); });
        await flush();
        await expect(store.take('local:b', 'fp', async () => 'own')).resolves.toBe('own');

        const prematch = deferred<string>();
        store.start('local:c', 'fp', () => prematch.promise);
        const taken = store.take('local:c', 'fp', async () => 'own');
        prematch.reject(new Error('offline'));
        await expect(taken).resolves.toBe('own');
    });

    it('drops a match made for other inputs (the song\'s tags or the lyric settings changed)', async () => {
        const { store } = harness();
        store.start('local:b', 'old', async () => 'prematched');
        await flush();
        await expect(store.take('local:b', 'new', async () => 'own')).resolves.toBe('own');
    });

    it('drops a match older than its time to live', async () => {
        const { store, advance } = harness();
        store.start('local:b', 'fp', async () => 'prematched');
        await flush();
        advance(LYRIC_PREMATCH_TTL_MS);
        await expect(store.take('local:b', 'fp', async () => 'own')).resolves.toBe('own');
    });

    it('asks again for a stale or failed match, and not for a fresh one', async () => {
        const { store, advance } = harness();
        const run = vi.fn(async () => 'prematched');
        store.start('local:b', 'fp', run);
        await flush();
        store.start('local:b', 'fp', run);
        expect(run).toHaveBeenCalledTimes(1);
        advance(LYRIC_PREMATCH_TTL_MS);
        store.start('local:b', 'fp', run);
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('lets go of the songs no longer next or playing, but not of a match a play is waiting for', async () => {
        const { store } = harness();
        store.start('local:skipped', 'fp', async () => 'prematched');
        store.start('local:next', 'fp', async () => 'prematched');
        const playing = deferred<string>();
        const taken = store.take('local:playing', 'fp', () => playing.promise);

        store.retain(['local:next']);

        expect(store.view().map(entry => entry.songKey).sort()).toEqual(['local:next', 'local:playing']);
        playing.resolve('own');
        await expect(taken).resolves.toBe('own');
        expect(store.view().map(entry => entry.songKey)).toEqual(['local:next']);
    });

    it('a dropped prematch that ends later is not kept', async () => {
        const { store } = harness();
        const prematch = deferred<string>();
        store.start('local:b', 'fp', () => prematch.promise);
        store.retain([]);
        prematch.resolve('late');
        await flush();
        await expect(store.take('local:b', 'fp', async () => 'own')).resolves.toBe('own');
    });

    it('lets a failure of the play\'s own match through to the play', async () => {
        const { store } = harness();
        await expect(store.take('local:b', 'fp', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
        expect(store.view()).toEqual([]);
    });

    it('lets two plays waiting on a prematch that found nothing share one match of their own, a miss included', async () => {
        const { store } = harness();
        const prematch = deferred<string | null>();
        store.start('local:b', 'fp', () => prematch.promise, (found: string | null) => found !== null);
        const own = deferred<string | null>();
        const ownRun = vi.fn(() => own.promise);
        const first = store.take<string | null>('local:b', 'fp', ownRun);
        const second = store.take<string | null>('local:b', 'fp', ownRun);
        prematch.resolve(null);
        await flush();
        own.resolve(null);

        await expect(first).resolves.toBeNull();
        await expect(second).resolves.toBeNull();
        expect(ownRun).toHaveBeenCalledTimes(1);
    });
});
