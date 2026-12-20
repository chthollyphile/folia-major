import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    enqueueLocalMetadataFill,
    getLocalMetadataFillProgress,
    prioritizeLocalMetadataFill,
    resetLocalMetadataFill,
    restoreAutoMatchedMetadata,
} from '../../../src/services/localMetadataFill';
import { applyAutoMatchedOnlineMetadata } from '../../../src/services/localLibraryFieldPlanWrites';
import { fillLocalSongMetadataOnline, type LocalSongMetadataMatchUpdate } from '../../../src/services/localSongMetadataMatchService';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';

// test/unit/localLibrary/localMetadataFillPriority.test.ts
// The songs about to play are put at the front of the background metadata fill: only those the background fill would
// take (a switched-on field missing, not given up, not a no-match, not restored), never the one playing.

const sources = vi.hoisted(() => ({ ready: ['qq'] as string[] }));
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: sources.ready, skipped: [] }),
}));
vi.mock('../../../src/services/localSongMetadataMatchService', () => ({ fillLocalSongMetadataOnline: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({ removeCachedCover: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const fromFileName = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: 'Name Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    ...patch,
});

const tagged = (id: string): LocalSong => fromFileName(id, {
    title: 'Tag Title',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag'], artistSource: 'embedded', albumName: 'Album' },
    localCoverAssetId: `sha256:${'c'.repeat(64)}`,
});

/** The fill's searches, held open until the test ends them; an abort ends one as the real search does. */
const searches = new Map<string, (update: LocalSongMetadataMatchUpdate) => void>();
const started = () => vi.mocked(fillLocalSongMetadataOnline).mock.calls.map(([song]) => song.id);

describe('putting the next songs at the front of the metadata fill', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        sources.ready = ['qq'];
        searches.clear();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        vi.mocked(fillLocalSongMetadataOnline).mockImplementation((song, options) => new Promise((resolve, reject) => {
            searches.set(song.id, resolve);
            options?.signal?.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            });
        }));
        // The case before stopped the fill (resetLocalMetadataFill), and songs are not put at the front of a fill the
        // listener stopped: one fill is run to its end first, as when the app has been filling all along.
        await assignImportedSongs([fromFileName('warm-up')]);
        await enqueueLocalMetadataFill(['warm-up']);
        await vi.waitFor(() => expect(searches.has('warm-up')).toBe(true));
        searches.get('warm-up')!({ songId: 'warm-up', status: 'no-match' });
        await vi.waitFor(() => expect(getLocalMetadataFillProgress()).toMatchObject({ active: false, lastEnd: 'finished' }));
        searches.clear();
        vi.mocked(fillLocalSongMetadataOnline).mockClear();
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    it('searches the next song before the songs the background fill queued earlier', async () => {
        const library = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'];
        await assignImportedSongs([...library.map(id => fromFileName(id)), fromFileName('next')]);
        await enqueueLocalMetadataFill(library);
        await vi.waitFor(() => expect(started()).toHaveLength(4));

        await expect(prioritizeLocalMetadataFill(['next'])).resolves.toBe(1);
        searches.get('l1')!({ songId: 'l1', status: 'no-match' });

        await vi.waitFor(() => expect(started()).toHaveLength(5));
        expect(started()[4]).toBe('next');
        // Counted in the fill under way, as a song queued the ordinary way.
        expect(getLocalMetadataFillProgress().total).toBe(7);
    });

    it('takes only songs the background fill would: a field missing, not given up, not a no-match, not restored, not the one playing', async () => {
        await assignImportedSongs([
            fromFileName('missing'),
            tagged('complete'),
            fromFileName('given-up', { metadataMatchState: { attemptedAt: 1, result: 'failed', failures: 3 } }),
            fromFileName('missed', { metadataMatchState: { attemptedAt: 1, result: 'no-match' } }),
            fromFileName('restored', { metadataMatchState: { attemptedAt: 1, result: 'restored' } }),
            fromFileName('own-data', { noAutoMatch: true }),
            fromFileName('playing'),
        ]);

        const queued = await prioritizeLocalMetadataFill(
            ['complete', 'given-up', 'missed', 'restored', 'own-data', 'playing', 'missing', 'gone'],
            { isPlaying: songId => songId === 'playing' },
        );

        expect(queued).toBe(1);
        await vi.waitFor(() => expect(started()).toEqual(['missing']));
    });

    // A song restored to its file's metadata misses the fields the forgotten match filled, and still is not taken.
    it('skips a song restored to its file metadata', async () => {
        await assignImportedSongs([fromFileName('restored')]);
        await applyAutoMatchedOnlineMetadata('restored', {
            source: 'qq', songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
        }, ALL_ON);
        await restoreAutoMatchedMetadata(['restored']);

        await expect(prioritizeLocalMetadataFill(['restored'])).resolves.toBe(0);
        expect(started()).toEqual([]);
    });

    it('asks again whether the song is playing once the records are read', async () => {
        await assignImportedSongs([fromFileName('next')]);
        let playing: string | null = null;
        const asked = prioritizeLocalMetadataFill(['next'], { isPlaying: songId => songId === playing });
        // The listener skipped to it while the records were being read.
        playing = 'next';
        await expect(asked).resolves.toBe(0);
        expect(started()).toEqual([]);
    });

    it('queues nothing with every metadata switch off or no source to ask', async () => {
        await assignImportedSongs([fromFileName('next')]);
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        await expect(prioritizeLocalMetadataFill(['next'])).resolves.toBe(0);
        useLocalLibrarySettingsStore.setState(ALL_ON);
        sources.ready = [];
        await expect(prioritizeLocalMetadataFill(['next'])).resolves.toBe(0);
        expect(started()).toEqual([]);
    });

    it('says the fill still has a song to do while it waits, is searched, or waits out a retry', async () => {
        const { isLocalMetadataFillDueFor } = await import('../../../src/services/localMetadataFill');
        await assignImportedSongs([fromFileName('l1'), fromFileName('l2'), fromFileName('l3'), fromFileName('l4'), fromFileName('l5')]);
        await enqueueLocalMetadataFill(['l1', 'l2', 'l3', 'l4', 'l5']);
        await vi.waitFor(() => expect(started()).toHaveLength(4));
        expect(isLocalMetadataFillDueFor('l1')).toBe(true);
        expect(isLocalMetadataFillDueFor('l5')).toBe(true);

        searches.get('l1')!({ songId: 'l1', status: 'failed' });
        await vi.waitFor(() => expect(started()).toHaveLength(5));
        expect(getLocalMetadataFillProgress().waitingRetry).toBe(1);
        expect(isLocalMetadataFillDueFor('l1')).toBe(true);

        searches.get('l2')!({ songId: 'l2', status: 'no-match' });
        await vi.waitFor(() => expect(isLocalMetadataFillDueFor('l2')).toBe(false));
        expect(isLocalMetadataFillDueFor('elsewhere')).toBe(false);
    });

    it('says a fill still to do may change the lyric match only when the title, artists or album are among its fields', async () => {
        const { mayLocalMetadataFillChangeLyricMatch } = await import('../../../src/services/localMetadataFill');
        await assignImportedSongs([fromFileName('named'), fromFileName('cover-only', {
            title: 'Tag Title',
            importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag'], artistSource: 'embedded', albumName: 'Album' },
        })]);
        await enqueueLocalMetadataFill(['named', 'cover-only']);
        await vi.waitFor(() => expect(started()).toEqual(['named', 'cover-only']));

        await expect(mayLocalMetadataFillChangeLyricMatch('named')).resolves.toBe(true);
        await expect(mayLocalMetadataFillChangeLyricMatch('cover-only')).resolves.toBe(false);

        searches.get('named')!({ songId: 'named', status: 'no-match' });
        await vi.waitFor(() => expect(started()).toHaveLength(2));
        await vi.waitFor(async () => expect(await mayLocalMetadataFillChangeLyricMatch('named')).toBe(false));
    });

    it('sends the songs put at the front before behind the others when none of the next songs is to fill', async () => {
        const library = ['l1', 'l2', 'l3', 'l4', 'l5'];
        await assignImportedSongs([...library.map(id => fromFileName(id)), fromFileName('n1')]);
        await enqueueLocalMetadataFill(library);
        await vi.waitFor(() => expect(started()).toHaveLength(4));
        await prioritizeLocalMetadataFill(['n1']);

        await expect(prioritizeLocalMetadataFill([])).resolves.toBe(0);
        searches.get('l1')!({ songId: 'l1', status: 'no-match' });

        await vi.waitFor(() => expect(started()).toHaveLength(5));
        expect(started()[4]).toBe('l5');
    });

    it('hands nothing to the queue for a pass superseded while the records were read', async () => {
        await assignImportedSongs([fromFileName('stale')]);
        const pass = new AbortController();
        const placing = prioritizeLocalMetadataFill(['stale'], { signal: pass.signal });
        // A newer pass takes over while this one reads the records.
        pass.abort();

        await expect(placing).resolves.toBe(0);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(started()).not.toContain('stale');
    });
});
