import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    canFillMissingLocalMetadata,
    enqueueLocalMetadataFill,
    fillAllMissingLocalMetadata,
    getLocalMetadataFillProgress,
    resetLocalMetadataFill,
    restoreAutoMatchedMetadata,
} from '../../../src/services/localMetadataFill';
import { fillLocalSongMetadataOnline } from '../../../src/services/localSongMetadataMatchService';
import { applyAutoMatchedOnlineMetadata } from '../../../src/services/localLibraryFieldPlanWrites';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '../../../src/services/localMusicEvents';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';

// test/unit/localLibrary/localMetadataFill.test.ts
// Which songs the background metadata fill queues, and what a switch change does to the library.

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

const processed = () => vi.mocked(fillLocalSongMetadataOnline).mock.calls.map(([song]) => song.id).sort();

const idle = () => vi.waitFor(() => expect(getLocalMetadataFillProgress().active).toBe(false));

describe('local metadata fill', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        sources.ready = ['qq'];
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        vi.mocked(fillLocalSongMetadataOnline).mockImplementation(async song => ({ songId: song.id, status: 'no-match' }));
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    it('offers "match all missing" only with a metadata switch on and a source to ask', () => {
        expect(canFillMissingLocalMetadata()).toBe(true);
        // The lyric switch alone does not count: the queue fills metadata only.
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        expect(canFillMissingLocalMetadata()).toBe(false);
        useLocalLibrarySettingsStore.setState({ autoMatchCover: true });
        expect(canFillMissingLocalMetadata()).toBe(true);
        sources.ready = [];
        expect(canFillMissingLocalMetadata()).toBe(false);
    });

    it('queues only songs missing a switched-on field, and not those that must not be matched', async () => {
        await assignImportedSongs([
            fromFileName('missing'),
            tagged('complete'),
            fromFileName('own-data', { noAutoMatch: true }),
            fromFileName('instrumental', { markedPureMusic: true }),
        ]);

        await expect(enqueueLocalMetadataFill('all')).resolves.toBe(1);
        await idle();

        expect(processed()).toEqual(['missing']);
    });

    it('does not search a no-match again by itself, but does when the user asks', async () => {
        await assignImportedSongs([fromFileName('missed', { metadataMatchState: { attemptedAt: 1, result: 'no-match' } })]);

        await expect(enqueueLocalMetadataFill('all')).resolves.toBe(0);
        await expect(fillAllMissingLocalMetadata()).resolves.toBe(1);
        await idle();

        expect(processed()).toEqual(['missed']);
    });

    // A restore forgets the match it undoes and marks the song: only the user's ask (or a changed file) searches it again.
    it('does not search a restored song again by itself, but does when the user asks', async () => {
        await assignImportedSongs([fromFileName('restored')]);
        await applyAutoMatchedOnlineMetadata('restored', {
            source: 'qq', songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
        }, ALL_ON);

        await restoreAutoMatchedMetadata('all');

        const song = await appDatabase.local_music.get('restored');
        expect(song?.onlineMetadata).toBeUndefined();
        expect(song?.metadataMatchState).toMatchObject({ result: 'restored' });
        await expect(enqueueLocalMetadataFill('all')).resolves.toBe(0);
        await expect(enqueueLocalMetadataFill(['restored'], { force: true })).resolves.toBe(1);
        await idle();
        expect(processed()).toEqual(['restored']);
    });

    // The stored result is read by builds that may not know it: an older one (before 'restored'), this one, a newer one.
    // None of them throws; this one leaves 'no-match' and 'restored' to the user and retries the rest as failures.
    it('reads every stored search result, known or not, without throwing', async () => {
        const stored = (result: string) => fromFileName(`state-${result}`, {
            metadataMatchState: { attemptedAt: 1, result } as LocalSong['metadataMatchState'],
        });
        await assignImportedSongs([
            fromFileName('state-none'),
            stored('matched'),
            stored('no-match'),
            stored('failed'),
            stored('restored'),
            stored('from-a-newer-build'),
        ]);

        await expect(enqueueLocalMetadataFill('all')).resolves.toBe(4);
        await idle();

        expect(processed()).toEqual(['state-failed', 'state-from-a-newer-build', 'state-matched', 'state-none']);
    });

    it('queues nothing while no source can match a local song, or with every metadata switch off', async () => {
        await assignImportedSongs([fromFileName('missing')]);
        sources.ready = [];
        await expect(enqueueLocalMetadataFill('all')).resolves.toBe(0);

        sources.ready = ['qq'];
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        await expect(enqueueLocalMetadataFill('all')).resolves.toBe(0);
        expect(fillLocalSongMetadataOnline).not.toHaveBeenCalled();
    });

    it('puts auto-matched albums back to the file value when the album switch is turned off', async () => {
        await assignImportedSongs([fromFileName('auto')]);
        await applyAutoMatchedOnlineMetadata('auto', {
            source: 'qq', songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
        }, ALL_ON);
        expect((await appDatabase.local_library_assignments.get('auto'))?.albumOrigin).toBe('auto-match');

        useLocalLibrarySettingsStore.getState().setAutoMatchSetting('autoMatchAlbum', false);

        await vi.waitFor(async () => {
            const assignment = await appDatabase.local_library_assignments.get('auto');
            expect(assignment).toMatchObject({ albumOrigin: 'import', albumEntityId: undefined, artistOrigin: 'auto-match' });
        });
        expect((await appDatabase.local_music.get('auto'))?.titleOrigin).toBe('auto-match');
    });

    it('fills from stored matches and queues the songs still missing a field when its switch is turned on', async () => {
        useLocalLibrarySettingsStore.setState({ autoMatchAlbum: false });
        await assignImportedSongs([fromFileName('stored'), fromFileName('unmatched', { localCoverAssetId: `sha256:${'d'.repeat(64)}` })]);
        await applyAutoMatchedOnlineMetadata('stored', {
            source: 'qq', songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
        }, { ...ALL_ON, autoMatchAlbum: false });

        useLocalLibrarySettingsStore.getState().setAutoMatchSetting('autoMatchAlbum', true);

        await vi.waitFor(async () => {
            expect((await appDatabase.local_library_assignments.get('stored'))?.albumOrigin).toBe('auto-match');
            expect(processed()).toEqual(['unmatched']);
        });
    });

    // 中-1：补成一首不再整表通知；改了的按批报 id，队列跑完再整体通知一次；字段没变的不通知。
    it('tells the views of changed songs in a batch, once in full when it runs dry, and not of unchanged ones', async () => {
        await assignImportedSongs([fromFileName('a'), fromFileName('b'), fromFileName('c')]);
        vi.mocked(fillLocalSongMetadataOnline).mockImplementation(async song => ({
            songId: song.id, status: 'matched', changed: song.id !== 'c',
        }));

        await enqueueLocalMetadataFill('all');
        await idle();

        expect(vi.mocked(notifyLocalSongsPatched).mock.calls.flatMap(([ids]) => ids).sort()).toEqual(['a', 'b']);
        expect(notifyLocalSongsPatched).toHaveBeenCalledTimes(1);
        expect(notifyLocalMusicUpdated).toHaveBeenCalledTimes(1);
    });

    it('tells the views nothing when no fill changed anything', async () => {
        await assignImportedSongs([fromFileName('a')]);
        vi.mocked(fillLocalSongMetadataOnline).mockImplementation(async song => ({ songId: song.id, status: 'matched', changed: false }));

        await enqueueLocalMetadataFill('all');
        await idle();

        expect(notifyLocalSongsPatched).not.toHaveBeenCalled();
        expect(notifyLocalMusicUpdated).not.toHaveBeenCalled();
    });

    // 中-4(a)：还原先让队列放弃涉及的歌：在跑的 abort，排队的移出；别的歌照跑。
    it('lets go of the songs being restored before writing, and keeps the others', async () => {
        await assignImportedSongs(['a', 'b', 'c', 'd', 'e'].map(id => fromFileName(id)));
        const signals = new Map<string, AbortSignal>();
        vi.mocked(fillLocalSongMetadataOnline).mockImplementation((song, options) => {
            const signal = options!.signal!;
            signals.set(song.id, signal);
            // Like the real fill: an abort ends the run with an AbortError, nothing written.
            return new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
            });
        });
        await enqueueLocalMetadataFill(['a', 'b', 'c', 'd', 'e']);
        await vi.waitFor(() => expect([...signals.keys()].sort()).toEqual(['a', 'b', 'c', 'd']));

        await restoreAutoMatchedMetadata(['a', 'e']);

        expect(signals.get('a')!.aborted).toBe(true);
        expect(signals.get('b')!.aborted).toBe(false);
        expect(getLocalMetadataFillProgress()).toMatchObject({ pending: 0 });

        await restoreAutoMatchedMetadata('all');
        expect(signals.get('b')!.aborted).toBe(true);
    });
});
