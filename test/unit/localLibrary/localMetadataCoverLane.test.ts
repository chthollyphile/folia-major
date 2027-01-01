import { describe, expect, it, vi } from 'vitest';
import { createLocalMetadataCoverLane, type LocalMetadataCoverResult } from '../../../src/services/localMetadataCoverLane';

// test/unit/localLibrary/localMetadataCoverLane.test.ts
// The lane the matched covers are downloaded in, apart from the searches: its own limit, one download per song at a
// time, the last cover asked for a song wins, urgent requests first, drop and cancel per owner, a dropped or cancelled
// download ends as 'dropped', and the waits for room and for one song to settle.

interface Download {
    songId: string;
    coverUrl: string;
    signal: AbortSignal;
    finish: (cached: boolean) => void;
    fail: (error: Error) => void;
}

const settle = async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

const lane = (concurrency = 2) => {
    const downloads: Download[] = [];
    const subject = createLocalMetadataCoverLane({
        download: (songId, coverUrl, signal) => new Promise<boolean>((resolve, reject) => {
            downloads.push({ songId, coverUrl, signal, finish: resolve, fail: reject });
        }),
        concurrency,
    });
    return { lane: subject, downloads };
};

const results = () => {
    const seen = new Map<string, LocalMetadataCoverResult>();
    return { seen, track: (key: string) => (result: LocalMetadataCoverResult) => { seen.set(key, result); } };
};

describe('local metadata cover lane', () => {
    it('downloads at most its limit at once and starts the next when one ends', async () => {
        const { lane: covers, downloads } = lane(2);
        ['a', 'b', 'c'].forEach(songId => covers.submit(songId, `https://cover.test/${songId}`));

        expect(downloads.map(download => download.songId)).toEqual(['a', 'b']);
        expect(covers.getProgress()).toMatchObject({ active: true, running: 2, pending: 1 });

        downloads[0].finish(true);
        await settle();
        expect(downloads.map(download => download.songId)).toEqual(['a', 'b', 'c']);
    });

    it('keeps only the last cover asked for a song that has not started', async () => {
        const { lane: covers, downloads } = lane(1);
        const { seen, track } = results();
        covers.submit('busy', 'https://cover.test/busy');
        covers.submit('x', 'https://cover.test/x1', { onEnd: track('x1') });
        covers.submit('x', 'https://cover.test/x2', { onEnd: track('x2') });
        await settle();
        expect(seen.get('x1')).toBe('dropped');

        downloads[0].finish(true);
        await settle();
        expect(downloads.map(download => download.coverUrl)).toEqual(['https://cover.test/busy', 'https://cover.test/x2']);
    });

    it('stops the running download of a song asked for again, and starts the new one only after it ended', async () => {
        const { lane: covers, downloads } = lane(2);
        const { seen, track } = results();
        covers.submit('x', 'https://cover.test/x1', { onEnd: track('x1') });
        covers.submit('x', 'https://cover.test/x2', { onEnd: track('x2') });

        expect(downloads).toHaveLength(1);
        expect(downloads[0].signal.aborted).toBe(true);

        // The stopped one comes back as if it had worked: it still counts as dropped.
        downloads[0].finish(true);
        await settle();
        expect(seen.get('x1')).toBe('dropped');
        expect(downloads.map(download => download.coverUrl)).toEqual(['https://cover.test/x1', 'https://cover.test/x2']);
        downloads[1].finish(true);
        await settle();
        expect(seen.get('x2')).toBe('done');
    });

    it('drops only the songs it is told to, and cancel drops everything', async () => {
        const { lane: covers, downloads } = lane(1);
        const { seen, track } = results();
        covers.submit('a', 'https://cover.test/a', { onEnd: track('a') });
        covers.submit('b', 'https://cover.test/b', { onEnd: track('b') });
        covers.submit('c', 'https://cover.test/c', { onEnd: track('c') });

        covers.drop(['a', 'b']);
        expect(downloads[0].signal.aborted).toBe(true);
        await settle();
        expect(seen.get('b')).toBe('dropped');
        expect(covers.getState()).toMatchObject({ pending: [{ songId: 'c' }], running: [{ songId: 'a' }] });

        // The aborted one keeps its place until it ends: one download per song and the limit hold.
        downloads[0].fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        await settle();
        expect(seen.get('a')).toBe('dropped');
        expect(downloads.map(download => download.songId)).toEqual(['a', 'c']);

        covers.cancel();
        expect(downloads[1].signal.aborted).toBe(true);
        downloads[1].finish(true);
        await settle();
        expect(seen.get('c')).toBe('dropped');
        expect(covers.getProgress()).toMatchObject({ active: false, running: 0, pending: 0 });
    });

    it('ends a download that came back false or threw as failed', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { lane: covers, downloads } = lane(2);
        const { seen, track } = results();
        covers.submit('a', 'https://cover.test/a', { onEnd: track('a') });
        covers.submit('b', 'https://cover.test/b', { onEnd: track('b') });
        downloads[0].finish(false);
        downloads[1].fail(new Error('network'));
        await settle();

        expect(seen.get('a')).toBe('failed');
        expect(seen.get('b')).toBe('failed');
        expect(covers.getProgress()).toMatchObject({ active: false, running: 0, pending: 0 });
        warn.mockRestore();
    });

    it('starts the urgent requests before the others waiting', async () => {
        const { lane: covers, downloads } = lane(1);
        covers.submit('busy', 'https://cover.test/busy', { owner: 'background' });
        covers.submit('later', 'https://cover.test/later', { owner: 'background' });
        covers.submit('watched', 'https://cover.test/watched', { owner: 'batch', urgent: true });

        downloads[0].finish(true);
        await settle();
        expect(downloads.map(download => download.songId)).toEqual(['busy', 'watched']);
    });

    it('drops and cancels only the requests of the owner named, and counts per owner', async () => {
        const { lane: covers, downloads } = lane(2);
        const { seen, track } = results();
        covers.submit('a', 'https://cover.test/a', { owner: 'background', onEnd: track('a') });
        covers.submit('b', 'https://cover.test/b', { owner: 'batch', onEnd: track('b') });
        covers.submit('c', 'https://cover.test/c', { owner: 'batch', onEnd: track('c') });
        expect(covers.getProgress('batch')).toEqual({ active: true, pending: 1, running: 1 });
        expect(covers.getProgress('background')).toEqual({ active: true, pending: 0, running: 1 });

        // Someone else's request for the song is left alone.
        covers.drop(['a', 'b'], 'batch');
        expect(downloads.find(download => download.songId === 'a')!.signal.aborted).toBe(false);
        expect(downloads.find(download => download.songId === 'b')!.signal.aborted).toBe(true);

        covers.cancel('background');
        expect(downloads.find(download => download.songId === 'a')!.signal.aborted).toBe(true);
        await settle();
        expect(seen.get('c')).toBeUndefined();
        covers.cancel();
        await settle();
        expect(seen.get('c')).toBe('dropped');
    });

    it('lets a waiter go once few enough wait, or when its signal aborts', async () => {
        const { lane: covers, downloads } = lane(1);
        ['a', 'b', 'c', 'd'].forEach(songId => covers.submit(songId, `https://cover.test/${songId}`));
        let roomy = false;
        void covers.whenPendingAtMost(2).then(() => { roomy = true; });
        const controller = new AbortController();
        let gaveUp = false;
        void covers.whenPendingAtMost(0, controller.signal).then(() => { gaveUp = true; });

        await settle();
        expect(roomy).toBe(false);
        downloads[0].finish(true);
        await settle();
        expect(roomy).toBe(true);
        expect(gaveUp).toBe(false);
        controller.abort();
        await settle();
        expect(gaveUp).toBe(true);
    });

    it('lets a waiter go once the song has no download running', async () => {
        const { lane: covers, downloads } = lane(1);
        covers.submit('a', 'https://cover.test/a');
        let settledA = false;
        void covers.whenSettled('a').then(() => { settledA = true; });
        await expect(covers.whenSettled('nothing')).resolves.toBeUndefined();

        covers.drop(['a']);
        await settle();
        expect(settledA).toBe(false);
        downloads[0].finish(true);
        await settle();
        expect(settledA).toBe(true);
    });
});
