import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    cancelLocalMetadataFill,
    enqueueLocalMetadataFill,
    getLocalMetadataCoverProgress,
    getLocalMetadataFillProgress,
    resetLocalMetadataFill,
    restoreAutoMatchedMetadata,
} from '../../../src/services/localMetadataFill';
import { findAutomaticOnlineMetadataCandidate, type OnlineMetadataCandidate } from '../../../src/services/onlineMetadataSearchService';
import { fetchCoverBlob, storeLocalSongOnlineCover } from '../../../src/services/coverCache';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '../../../src/services/localMusicEvents';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';
import type * as OnlineMetadataSearch from '../../../src/services/onlineMetadataSearchService';

// test/unit/localLibrary/localMetadataFillThroughput.test.ts
// The background fill against a real (fake-indexeddb) library, with the searches and cover downloads held by the test:
// how many songs it searches at once, and that a matched cover is downloaded apart from the searches (the next song
// takes the slot before the cover is in) while a restore, a cancel or every switch off still keeps it out of the cache.

vi.mock('../../../src/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearch>(),
    findAutomaticOnlineMetadataCandidate: vi.fn(),
}));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn().mockResolvedValue(undefined),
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
});
