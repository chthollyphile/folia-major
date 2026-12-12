import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    cancelLocalMetadataFill,
    enqueueLocalMetadataFill,
    fillAllMissingLocalMetadata,
    getLocalMetadataFillProgress,
} from '../../../src/services/localMetadataFill';
import { fillLocalSongMetadataOnline } from '../../../src/services/localSongMetadataMatchService';
import { applyAutoMatchedOnlineMetadata } from '../../../src/services/localLibraryFieldPlanWrites';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import type { LocalSong } from '../../../src/types';

// test/unit/localLibrary/localMetadataFill.test.ts
// Which songs the background metadata fill queues, and what a switch change does to the library.

const sources = vi.hoisted(() => ({ ready: ['qq'] as string[] }));
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: sources.ready, skipped: [] }),
}));
vi.mock('../../../src/services/localSongMetadataMatchService', () => ({ fillLocalSongMetadataOnline: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({ removeCachedCover: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn() }));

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
    mimeType: 'audio/flac',
    addedAt: 1,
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
        cancelLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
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
});
