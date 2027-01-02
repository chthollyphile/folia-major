import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    cancelLocalMetadataFill,
    enqueueLocalMetadataFill,
    fillAllMissingLocalMetadata,
    getLocalMetadataCoverProgress,
    getLocalMetadataFillProgress,
    handleLocalSongFilesChanged,
    resetLocalMetadataFill,
    restoreAutoMatchedMetadata,
} from '../../../src/services/localMetadataFill';
import { batchAutoMatchLocalSongMetadata, type LocalSongMetadataMatchUpdate } from '../../../src/services/localSongMetadataMatchService';
import { applyLocalSongMatchSelection } from '../../../src/services/localSongMatchSelectionService';
import { autoMatchedCoverLane } from '../../../src/services/localMetadataCoverDownloads';
import { LOCAL_METADATA_FILL_BREAKER_THRESHOLD } from '../../../src/services/localMetadataFillQueue';
import { findAutomaticOnlineMetadataCandidate, type OnlineMetadataCandidate } from '../../../src/services/onlineMetadataSearchService';
import { cacheLocalSongOnlineCover, fetchCoverBlob, storeLocalSongOnlineCover } from '../../../src/services/coverCache';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '../../../src/services/localMusicEvents';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';
import type * as OnlineMetadataSearch from '../../../src/services/onlineMetadataSearchService';

// test/unit/localLibrary/localMetadataFillThroughput.test.ts
// The background fill against a real (fake-indexeddb) library, with the searches and cover downloads held by the test:
// how many songs it searches at once, and that a matched cover is downloaded apart from the searches (the next song
// takes the slot before the cover is in) while a restore, a cancel, every switch off, the cover switch off, a changed
// file or a cover picked by hand still keeps it out of the cache; that the searches wait when too many covers do; that
// the folder batch's covers are its own; and the breaker's pause after a run of failed searches.

vi.mock('../../../src/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearch>(),
    findAutomaticOnlineMetadataCandidate: vi.fn(),
}));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn().mockResolvedValue(undefined),
    cacheLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const fromFileName = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: 'Name Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    duration: 200000,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const candidateFor = (song: LocalSong): OnlineMetadataCandidate => ({
    source: 'qq',
    songId: `mid-${song.id}`,
    title: 'Online Title',
    artists: [{ name: 'Online Artist' }],
    album: { id: 'album', name: 'Online Album' },
    coverUrl: `https://cover.test/${song.id}`,
    durationMs: 200000,
    score: 95,
    titleMatched: true,
    artistMatched: true,
    albumMatched: true,
    durationMatched: true,
    raw: { id: song.id, name: 'Online Title', artists: [], album: { id: 0, name: '' }, durationMs: 200000 },
});

interface HeldDownload {
    songId: string;
    signal?: AbortSignal;
    finish: () => void;
    fail: () => void;
}

/** The cover downloads asked for, each held until the test lets it end; an abort ends it at once, as fetch does. */
const holdDownloads = () => {
    const downloads: HeldDownload[] = [];
    vi.mocked(fetchCoverBlob).mockImplementation((coverUrl, signal) => new Promise<Blob>((resolve, reject) => {
        downloads.push({
            songId: coverUrl.slice(coverUrl.lastIndexOf('/') + 1),
            signal,
            finish: () => resolve(new Blob([coverUrl])),
            fail: () => reject(new Error('download failed')),
        });
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    return downloads;
};

const songIds = (count: number) => Array.from({ length: count }, (_, index) => `song${index}`);

const queueIdle = () => vi.waitFor(() => expect(getLocalMetadataFillProgress().active).toBe(false));

describe('local metadata fill throughput', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockImplementation(async song => candidateFor(song));
        vi.mocked(storeLocalSongOnlineCover).mockResolvedValue(true);
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    it('searches four songs at once', async () => {
        await assignImportedSongs(songIds(6).map(fromFileName));
        const searching: string[] = [];
        // Like the real search: an abort ends it, so the cancel between cases frees the slots.
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockImplementation((song, signal) => new Promise((_resolve, reject) => {
            searching.push(song.id);
            signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }));

        await enqueueLocalMetadataFill('all');

        await vi.waitFor(() => expect(searching).toHaveLength(4));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(searching).toHaveLength(4);
        expect(getLocalMetadataFillProgress()).toMatchObject({ running: 4, pending: 2 });
    });

    it('lets the next song take the slot while a matched cover is still downloading, in a lane of its own', async () => {
        await assignImportedSongs(songIds(6).map(fromFileName));
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill('all');

        // Every song searched and written although no cover has come in yet.
        await queueIdle();
        expect(findAutomaticOnlineMetadataCandidate).toHaveBeenCalledTimes(6);
        expect(getLocalMetadataFillProgress()).toMatchObject({ completed: 6, total: 6 });
        expect((await appDatabase.local_music.toArray()).every(song => song.useOnlineCover)).toBe(true);
        // The covers wait in their own lane, two at a time.
        expect(downloads).toHaveLength(2);
        expect(getLocalMetadataCoverProgress()).toMatchObject({ active: true, running: 2, waiting: 4 });

        downloads[0].finish();
        await vi.waitFor(() => expect(downloads).toHaveLength(3));
    });

    it('tells the views of a cover once it is cached, and of the whole library only after the last cover', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill(['a']);
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(1));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(notifyLocalMusicUpdated).not.toHaveBeenCalled();

        downloads[0].finish();
        await vi.waitFor(() => expect(storeLocalSongOnlineCover).toHaveBeenCalledWith('a', expect.any(Blob)));
        await vi.waitFor(() => expect(notifyLocalMusicUpdated).toHaveBeenCalledTimes(1));
        expect(vi.mocked(notifyLocalSongsPatched).mock.calls.flatMap(([ids]) => ids)).toContain('a');
        expect(getLocalMetadataCoverProgress()).toMatchObject({ active: false, failed: 0 });
    });

    it('counts a failed cover download in the progress', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await assignImportedSongs([fromFileName('a'), fromFileName('b')]);
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill('all');
        await vi.waitFor(() => expect(downloads).toHaveLength(2));
        downloads.find(download => download.songId === 'a')!.fail();
        downloads.find(download => download.songId === 'b')!.finish();

        await vi.waitFor(() => expect(getLocalMetadataCoverProgress()).toMatchObject({ active: false, failed: 1 }));
        expect(storeLocalSongOnlineCover).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    it('caches no cover whose download a cancel stopped after the search had let go of its slot', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill(['a']);
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(1));

        cancelLocalMetadataFill();
        expect(downloads[0].signal?.aborted).toBe(true);
        downloads[0].finish();
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
        expect(getLocalMetadataCoverProgress().active).toBe(false);
    });

    it('caches no cover of a restored song, and keeps downloading the others', async () => {
        await assignImportedSongs([fromFileName('a'), fromFileName('b')]);
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill('all');
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(2));

        await restoreAutoMatchedMetadata(['a']);
        const [a, b] = ['a', 'b'].map(songId => downloads.find(download => download.songId === songId)!);
        expect(a.signal?.aborted).toBe(true);
        expect(b.signal?.aborted).toBe(false);
        a.finish();
        b.finish();

        await vi.waitFor(() => expect(storeLocalSongOnlineCover).toHaveBeenCalledWith('b', expect.any(Blob)));
        expect(storeLocalSongOnlineCover).not.toHaveBeenCalledWith('a', expect.anything());
        expect((await appDatabase.local_music.get('a'))?.useOnlineCover).toBeFalsy();
    });

    it('stops the cover downloads when every metadata switch is turned off', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill(['a']);
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(1));

        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        expect(downloads[0].signal?.aborted).toBe(true);
        downloads[0].finish();
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
    });

    // 中-1：只关封面开关：在下的那张 abort、写完也不进缓存，在等的那张不再下。
    it('stops the cover downloads when only the cover switch is turned off: the waiting one is never fetched', async () => {
        await assignImportedSongs(['a', 'b', 'c'].map(fromFileName));
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill('all');
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(2));
        expect(getLocalMetadataCoverProgress()).toMatchObject({ running: 2, waiting: 1 });

        useLocalLibrarySettingsStore.setState({ autoMatchCover: false });
        expect(downloads.every(download => download.signal?.aborted)).toBe(true);
        expect(getLocalMetadataCoverProgress().waiting).toBe(0);
        downloads.forEach(download => download.finish());
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(fetchCoverBlob).toHaveBeenCalledTimes(2);
        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
    });

    // 中-1：文件变了、文件自带的封面胜出：还在下的在线封面 abort。
    it('stops a matched cover download when the file changes and brings a cover of its own', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();
        await enqueueLocalMetadataFill(['a']);
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(1));

        await appDatabase.local_music.update('a', { localCoverAssetId: 'asset-a' });
        await handleLocalSongFilesChanged(['a']);

        expect(downloads[0].signal?.aborted).toBe(true);
        expect((await appDatabase.local_music.get('a'))?.useOnlineCover).toBeFalsy();
    });

    // 中-1 / 低-2：手动选封面之前先放掉这首还在下的自动封面，等它了结再写。
    it('lets go of a matched cover still downloading before a cover picked by hand is cached', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();
        await enqueueLocalMetadataFill(['a']);
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(1));
        let laneBusyWhenPicked: boolean | undefined;
        vi.mocked(cacheLocalSongOnlineCover).mockImplementation(async () => {
            laneBusyWhenPicked = autoMatchedCoverLane.getProgress().active;
            return true;
        });

        await applyLocalSongMatchSelection({
            songId: 'a',
            candidate: { ...candidateFor(fromFileName('a')), coverUrl: 'https://cover.test/picked' },
            metadata: 'keep',
            cover: 'online',
            lyrics: 'keep',
        });

        expect(downloads[0].signal?.aborted).toBe(true);
        expect(laneBusyWhenPicked).toBe(false);
        expect(cacheLocalSongOnlineCover).toHaveBeenCalledWith('a', 'https://cover.test/picked');
    });

    // 低-2：车道那张正在写缓存（abort 停不下来）时，手动选的封面等它了结之后才写，免得被它写后的核对删掉。
    it('caches a cover picked by hand only after a matched cover being written for the song has ended', async () => {
        await assignImportedSongs([fromFileName('a')]);
        let finishStore!: () => void;
        vi.mocked(fetchCoverBlob).mockResolvedValue(new Blob(['a']));
        vi.mocked(storeLocalSongOnlineCover).mockImplementation(() => new Promise((resolve) => { finishStore = () => resolve(true); }));
        await enqueueLocalMetadataFill(['a']);
        await vi.waitFor(() => expect(storeLocalSongOnlineCover).toHaveBeenCalled());

        const picking = applyLocalSongMatchSelection({
            songId: 'a',
            candidate: { ...candidateFor(fromFileName('a')), coverUrl: 'https://cover.test/picked' },
            metadata: 'keep',
            cover: 'online',
            lyrics: 'keep',
        });
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(cacheLocalSongOnlineCover).not.toHaveBeenCalled();

        finishStore();
        await picking;
        expect(cacheLocalSongOnlineCover).toHaveBeenCalledWith('a', 'https://cover.test/picked');
    });

    // 中-3：封面那一路积压过多时，搜索先等，不把封面无限堆起来。
    it('holds a search slot while too many covers wait to be downloaded', async () => {
        await assignImportedSongs(songIds(10).map(fromFileName));
        const downloads = holdDownloads();

        await enqueueLocalMetadataFill('all');
        await vi.waitFor(() => expect(findAutomaticOnlineMetadataCandidate).toHaveBeenCalledTimes(10));
        // 最后一次搜索已发出时，写库和封面入队仍可能没结束。等队列达到要检查的积压量。
        await vi.waitFor(() => expect(getLocalMetadataCoverProgress()).toMatchObject({ running: 2, waiting: 8 }));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(getLocalMetadataCoverProgress()).toMatchObject({ running: 2, waiting: 8 });
        expect(getLocalMetadataFillProgress().active).toBe(true);
        expect(getLocalMetadataFillProgress().completed).toBeLessThan(10);

        for (let index = 0; index < 10; index += 1) {
            await vi.waitFor(() => expect(downloads.length).toBeGreaterThan(index));
            downloads[index].finish();
        }
        await queueIdle();
        expect(getLocalMetadataFillProgress().completed).toBe(10);
    });

    // 中-2：停止后台补全不动文件夹批量交的封面；设置页的封面进度只算后台的。
    it('leaves a folder batch\'s covers alone when the background fill is stopped, and does not count them', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();
        const song = (await appDatabase.local_music.get('a'))!;

        const batch = batchAutoMatchLocalSongMetadata([song]);
        await vi.waitFor(() => expect(downloads).toHaveLength(1));
        expect(getLocalMetadataCoverProgress().active).toBe(false);

        cancelLocalMetadataFill();
        expect(downloads[0].signal?.aborted).toBe(false);
        downloads[0].finish();
        const result = await batch;
        expect(result.updates.map(update => update.status)).toEqual(['matched']);
        expect(storeLocalSongOnlineCover).toHaveBeenCalledWith('a', expect.any(Blob));
    });

    // 中-2：批量交的封面被别处放掉（这里是还原那首），批量自己没取消：记成封面没下成，不是 matched。
    it('reports a folder batch\'s cover that someone else let go of as not cached', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();
        const song = (await appDatabase.local_music.get('a'))!;
        const updates: LocalSongMetadataMatchUpdate[] = [];

        const batch = batchAutoMatchLocalSongMetadata([song], { onUpdate: update => updates.push(update) });
        await vi.waitFor(() => expect(downloads).toHaveLength(1));
        await restoreAutoMatchedMetadata(['a']);
        await batch;

        expect(updates.map(update => update.status)).toEqual(['matched-cover-failed']);
    });

    // 中-2：批量取消只放弃仍是自己交的那张：后台后来又交了同一首的封面，留着。
    it('drops only the covers a folder batch still owns when it is cancelled', async () => {
        await assignImportedSongs([fromFileName('a'), fromFileName('b')]);
        const downloads = holdDownloads();
        // b's search stays out, so the batch is still running when it is cancelled.
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockImplementation((song, signal) => (song.id === 'b'
            ? new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
            })
            : Promise.resolve(candidateFor(song))));
        const songs = await Promise.all(['a', 'b'].map(async id => (await appDatabase.local_music.get(id))!));
        const controller = new AbortController();
        const batch = batchAutoMatchLocalSongMetadata(songs, { signal: controller.signal });
        await vi.waitFor(() => expect(downloads).toHaveLength(1));

        // The background fill asks for a's cover again; the batch's own request for it ends there.
        autoMatchedCoverLane.submit('a', 'https://cover.test/a', { owner: 'background' });
        await vi.waitFor(() => expect(downloads).toHaveLength(2));
        controller.abort();
        await batch;

        expect(downloads[1].signal?.aborted).toBe(false);
    });

    // 中-4：连续失败到阈值，整队暂停；这些失败从歌的匹配状态上撤回，不算进「三次后放弃」。
    it('pauses after a run of failed searches and takes the failures back off the songs', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const count = LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 2;
        await assignImportedSongs(songIds(count).map(fromFileName));
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockRejectedValue(new Error('source down'));

        await enqueueLocalMetadataFill('all');

        await vi.waitFor(() => expect(getLocalMetadataFillProgress().pausedUntil).not.toBeNull());
        await vi.waitFor(async () => {
            const states = (await appDatabase.local_music.toArray()).map(song => song.metadataMatchState);
            expect(states.filter(state => state?.result === 'failed')).toHaveLength(0);
        });
        // Four searched at once: the two still out when the breaker tripped failed during the pause, also taken back.
        await vi.waitFor(() => expect(getLocalMetadataFillProgress().running).toBe(0));
        expect(findAutomaticOnlineMetadataCandidate).toHaveBeenCalledTimes(count);
        expect(getLocalMetadataFillProgress()).toMatchObject({ running: 0, pending: count, waitingRetry: 0 });
        warn.mockRestore();
    });

    // 低-4：撤回存库的失败次数，只撤回这次补全确实写进库的那几次；没写库就抛错的失败不碰以前留下的次数。
    it('takes back only the failures this fill stored, not those an earlier session left', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const count = LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1;
        await assignImportedSongs(songIds(count).map(id => ({
            ...fromFileName(id),
            metadataMatchState: { attemptedAt: 0, result: 'failed' as const, failures: 2 },
        })));
        // Every run throws before the search: nothing is written for it.
        const read = vi.spyOn(appDatabase.local_library_assignments, 'get').mockRejectedValue(new Error('read failed'));
        try {
            await enqueueLocalMetadataFill('all', { force: true });
            await vi.waitFor(() => expect(getLocalMetadataFillProgress().pausedUntil).not.toBeNull());
            await vi.waitFor(() => expect(getLocalMetadataFillProgress().running).toBe(0));
            await new Promise(resolve => setTimeout(resolve, 20));
        } finally {
            read.mockRestore();
        }

        const states = (await appDatabase.local_music.toArray()).map(song => song.metadataMatchState);
        expect(states.every(state => state?.result === 'failed' && state.failures === 2)).toBe(true);
        warn.mockRestore();
    });

    it('takes back nothing stored for a failure whose own write failed', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const count = LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1;
        await assignImportedSongs(songIds(count).map(id => ({
            ...fromFileName(id),
            metadataMatchState: { attemptedAt: 0, result: 'failed' as const, failures: 2 },
        })));
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockRejectedValue(new Error('source down'));
        // The search fails, and so does writing that failure down (the third): nothing of this run is stored.
        const put = appDatabase.local_music.put.bind(appDatabase.local_music);
        const write = vi.spyOn(appDatabase.local_music, 'put').mockImplementation((song, key) => {
            if (song.metadataMatchState?.failures === 3) throw new Error('write failed');
            return put(song, key);
        });
        try {
            await enqueueLocalMetadataFill('all', { force: true });
            await vi.waitFor(() => expect(getLocalMetadataFillProgress().pausedUntil).not.toBeNull());
            await vi.waitFor(() => expect(getLocalMetadataFillProgress().running).toBe(0));
            await new Promise(resolve => setTimeout(resolve, 20));
        } finally {
            write.mockRestore();
        }

        const states = (await appDatabase.local_music.toArray()).map(song => song.metadataMatchState);
        expect(states.every(state => state?.result === 'failed' && state.failures === 2)).toBe(true);
        warn.mockRestore();
    });

    // 桌面复测 A：只有在等重试时点「为缺失项匹配全部」，计数从这次重新算（不从上一轮的 1/1 接着数成 1/2）。
    it('counts afresh when "match all missing" is asked while only a retry waits', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await assignImportedSongs([fromFileName('a')]);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockRejectedValueOnce(new Error('source down'));
        await enqueueLocalMetadataFill(['a']);
        await vi.waitFor(() => expect(getLocalMetadataFillProgress()).toMatchObject({ running: 0, waitingRetry: 1, completed: 1, total: 1 }));
        let answer: (candidate: OnlineMetadataCandidate | null) => void = () => {};
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));

        try {
            await fillAllMissingLocalMetadata();
            expect(getLocalMetadataFillProgress()).toMatchObject({ completed: 0, total: 1 });
        } finally {
            // Held search let go either way, so a failure here leaves no run behind for the next test.
            answer(null);
        }
        await queueIdle();
        warn.mockRestore();
    });

    // 进度显示：暂停时用户点「为缺失项匹配全部」，解除暂停。
    it('ends a breaker pause when "match all missing" is asked for by hand', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await assignImportedSongs(songIds(LOCAL_METADATA_FILL_BREAKER_THRESHOLD + 1).map(fromFileName));
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockRejectedValue(new Error('source down'));
        await enqueueLocalMetadataFill('all');
        await vi.waitFor(() => expect(getLocalMetadataFillProgress().pausedUntil).not.toBeNull());
        await vi.waitFor(() => expect(getLocalMetadataFillProgress().running).toBe(0));
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(null);

        await fillAllMissingLocalMetadata();

        expect(getLocalMetadataFillProgress().pausedUntil).toBeNull();
        await queueIdle();
        warn.mockRestore();
    });

    // 低-2（M2）：背压的等待跟着运行的 signal：取消后台补全时，即使车道里还堆着批量的封面，在等的那次也立刻放开。
    it('lets a run waiting for the covers to thin out go at once when the fill is stopped', async () => {
        await assignImportedSongs([...songIds(7), 'z'].map(fromFileName));
        holdDownloads();
        const batchSongs = await Promise.all(songIds(7).map(async id => (await appDatabase.local_music.get(id))!));
        const controller = new AbortController();
        const batch = batchAutoMatchLocalSongMetadata(batchSongs, { signal: controller.signal });
        await vi.waitFor(() => expect(autoMatchedCoverLane.getProgress()).toMatchObject({ running: 2, pending: 5 }));

        await enqueueLocalMetadataFill(['z']);
        await vi.waitFor(() => expect(autoMatchedCoverLane.getProgress().pending).toBe(6));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(getLocalMetadataFillProgress().running).toBe(1);

        cancelLocalMetadataFill();
        await queueIdle();
        controller.abort();
        await batch;
    });

    // 低-2（M3）：批量的封面加急，排在后台等着的前面。
    it('starts a folder batch\'s cover before the background fill\'s covers waiting', async () => {
        await assignImportedSongs([...songIds(4), 'w'].map(fromFileName));
        const downloads = holdDownloads();
        await enqueueLocalMetadataFill(songIds(4));
        await queueIdle();
        await vi.waitFor(() => expect(downloads).toHaveLength(2));

        const batch = batchAutoMatchLocalSongMetadata([(await appDatabase.local_music.get('w'))!]);
        await vi.waitFor(() => expect(autoMatchedCoverLane.getProgress().pending).toBe(3));
        downloads[0].finish();

        await vi.waitFor(() => expect(downloads).toHaveLength(3));
        expect(downloads[2].songId).toBe('w');
        downloads.slice(1).forEach(download => download.finish());
        await vi.waitFor(() => expect(downloads.length).toBeGreaterThanOrEqual(5));
        downloads.slice(3).forEach(download => download.finish());
        await batch;
    });

    // 低-2（M7、M8）：全部还原、全关取消整路，文件夹批量交的封面也停。
    it('stops a folder batch\'s cover too when everything is restored', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();
        const batch = batchAutoMatchLocalSongMetadata([(await appDatabase.local_music.get('a'))!]);
        await vi.waitFor(() => expect(downloads).toHaveLength(1));

        await restoreAutoMatchedMetadata('all');
        expect(downloads[0].signal?.aborted).toBe(true);
        await batch;
    });

    it('stops a folder batch\'s cover too when every metadata switch is turned off', async () => {
        await assignImportedSongs([fromFileName('a')]);
        const downloads = holdDownloads();
        const batch = batchAutoMatchLocalSongMetadata([(await appDatabase.local_music.get('a'))!]);
        await vi.waitFor(() => expect(downloads).toHaveLength(1));

        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        expect(downloads[0].signal?.aborted).toBe(true);
        await batch;
    });
});
