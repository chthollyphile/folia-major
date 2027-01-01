import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '../../../src/types';
import { cacheAutoMatchedCover, COVER_DOWNLOAD_TIMEOUT_MS } from '../../../src/services/localMetadataCoverDownloads';
import { fetchCoverBlob, removeCachedCover, storeLocalSongOnlineCover } from '../../../src/services/coverCache';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';

// test/unit/localLibrary/localMetadataCoverDownloads.test.ts
// The download of one matched cover (cacheAutoMatchedCover) and its three looks at the library: before downloading,
// after downloading and after writing the cache, it checks that the song still shows this online cover; and the
// download gives up after COVER_DOWNLOAD_TIMEOUT_MS.

const library = vi.hoisted(() => ({ songs: {} as Record<string, Partial<LocalSong>> }));

vi.mock('../../../src/services/appDatabase', () => ({
    appDatabase: { local_music: { get: async (id: string) => library.songs[id] } },
}));
vi.mock('../../../src/services/coverCache', () => ({
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn(),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn().mockResolvedValue(undefined),
}));

const COVER = 'https://cover.test/a';

const showCover = (shown: boolean) => {
    library.songs.a = { id: 'a', useOnlineCover: shown, onlineMetadata: { source: 'qq', artists: [], coverUrl: COVER, matchMode: 'auto', matchedAt: 1 } };
};

describe('cacheAutoMatchedCover', () => {
    beforeEach(() => {
        useLocalLibrarySettingsStore.setState({ autoMatchCover: true });
        showCover(true);
        vi.mocked(fetchCoverBlob).mockResolvedValue(new Blob(['cover']));
        vi.mocked(storeLocalSongOnlineCover).mockResolvedValue(true);
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    it('downloads nothing for a song that no longer shows the cover, or with the cover switch off', async () => {
        showCover(false);
        await expect(cacheAutoMatchedCover('a', COVER)).resolves.toBe(true);
        showCover(true);
        useLocalLibrarySettingsStore.setState({ autoMatchCover: false });
        await expect(cacheAutoMatchedCover('a', COVER)).resolves.toBe(true);

        expect(fetchCoverBlob).not.toHaveBeenCalled();
    });

    it('writes nothing when the song stopped showing the cover while it was downloaded', async () => {
        vi.mocked(fetchCoverBlob).mockImplementation(async () => {
            showCover(false);
            return new Blob(['cover']);
        });

        await expect(cacheAutoMatchedCover('a', COVER)).resolves.toBe(true);
        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
    });

    it('takes the cover back out after writing it when the song stopped showing it meanwhile', async () => {
        vi.mocked(storeLocalSongOnlineCover).mockImplementation(async () => {
            showCover(false);
            return true;
        });

        await expect(cacheAutoMatchedCover('a', COVER)).resolves.toBe(true);
        expect(removeCachedCover).toHaveBeenCalledWith('cover_local_a');
        expect(vi.mocked(removeCachedCover).mock.invocationCallOrder[0])
            .toBeGreaterThan(vi.mocked(storeLocalSongOnlineCover).mock.invocationCallOrder[0]);
    });

    it('takes the cover back out after writing it when the download was let go meanwhile', async () => {
        const controller = new AbortController();
        vi.mocked(storeLocalSongOnlineCover).mockImplementation(async () => {
            controller.abort();
            return true;
        });

        await expect(cacheAutoMatchedCover('a', COVER, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(removeCachedCover).toHaveBeenCalledWith('cover_local_a');
    });

    it('gives the download up after the time limit as a failure, and follows the caller\'s signal throughout', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let downloadSignal: AbortSignal | undefined;
        vi.mocked(fetchCoverBlob).mockImplementation((_url, signal) => new Promise<Blob>((_resolve, reject) => {
            downloadSignal = signal;
            signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }));

        const caller = new AbortController();
        const result = cacheAutoMatchedCover('a', COVER, caller.signal);
        await vi.waitFor(() => expect(downloadSignal).toBeDefined());
        expect(downloadSignal!.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(COVER_DOWNLOAD_TIMEOUT_MS);

        await expect(result).resolves.toBe(false);
        expect(caller.signal.aborted).toBe(false);
        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    // 低-5：不靠 AbortSignal.any（Safari 17.4 以前没有）。
    it('downloads, and follows the caller\'s signal, where AbortSignal.any is missing', async () => {
        const any = AbortSignal.any;
        Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true });
        try {
            let downloadSignal: AbortSignal | undefined;
            vi.mocked(fetchCoverBlob).mockImplementation(async (_url, signal) => {
                downloadSignal = signal;
                return new Blob(['cover']);
            });
            const caller = new AbortController();

            await expect(cacheAutoMatchedCover('a', COVER, caller.signal)).resolves.toBe(true);
            expect(storeLocalSongOnlineCover).toHaveBeenCalled();
            caller.abort();
            expect(downloadSignal?.aborted).toBe(true);
        } finally {
            Object.defineProperty(AbortSignal, 'any', { value: any, configurable: true, writable: true });
        }
    });
});
