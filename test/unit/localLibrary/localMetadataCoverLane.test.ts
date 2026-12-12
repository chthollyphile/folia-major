import { describe, expect, it, vi } from 'vitest';
import { createLocalMetadataCoverLane, type LocalMetadataCoverResult } from '../../../src/services/localMetadataCoverLane';

// test/unit/localLibrary/localMetadataCoverLane.test.ts
// The lane the matched covers are downloaded in, apart from the searches: its own limit, one download per song at a
// time, the last cover asked for a song wins, and a dropped or cancelled download ends as 'dropped'.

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
        covers.submit('x', 'https://cover.test/x1', track('x1'));
        covers.submit('x', 'https://cover.test/x2', track('x2'));
        await settle();
        expect(seen.get('x1')).toBe('dropped');

        downloads[0].finish(true);
        await settle();
        expect(downloads.map(download => download.coverUrl)).toEqual(['https://cover.test/busy', 'https://cover.test/x2']);
    });

    it('stops the running download of a song asked for again, and starts the new one only after it ended', async () => {
        const { lane: covers, downloads } = lane(2);
        const { seen, track } = results();
        covers.submit('x', 'https://cover.test/x1', track('x1'));
        covers.submit('x', 'https://cover.test/x2', track('x2'));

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
        covers.submit('a', 'https://cover.test/a', track('a'));
        covers.submit('b', 'https://cover.test/b', track('b'));
        covers.submit('c', 'https://cover.test/c', track('c'));

        covers.drop(['a', 'b']);
        expect(downloads[0].signal.aborted).toBe(true);
        await settle();
        expect(seen.get('b')).toBe('dropped');
        expect(covers.getState()).toMatchObject({ pendingSongIds: ['c'], runningSongIds: ['a'] });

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
        covers.submit('a', 'https://cover.test/a', track('a'));
        covers.submit('b', 'https://cover.test/b', track('b'));
        downloads[0].finish(false);
        downloads[1].fail(new Error('network'));
        await settle();

        expect(seen.get('a')).toBe('failed');
        expect(seen.get('b')).toBe('failed');
        expect(covers.getProgress()).toMatchObject({ active: false, running: 0, pending: 0 });
        warn.mockRestore();
    });
});
