import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { applyManualMetadata, assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    enqueueLocalMetadataFill,
    getLocalMetadataFillProgress,
    resetLocalMetadataFill,
    restoreAutoMatchedMetadata,
} from '../../../src/services/localMetadataFill';
import { fillLocalSongMetadataOnline } from '../../../src/services/localSongMetadataMatchService';
import { findAutomaticOnlineMetadataCandidate, type OnlineMetadataCandidate } from '../../../src/services/onlineMetadataSearchService';
import { fetchCoverBlob, removeCachedCover, storeLocalSongOnlineCover } from '../../../src/services/coverCache';
import { notifyLocalSongsPatched } from '../../../src/services/localMusicEvents';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { setCurrentSong, usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import { getAutoMatchedFieldsToRestore, isLocalSongRestorableToFile } from '../../../src/utils/localSongFieldPlan';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import {
    checkCurrentLocalSongRestorable,
    restoreCurrentLocalSongToFileMetadata,
    restoreLocalSongToFileMetadata,
    useLocalSongRestorableStore,
    watchCurrentLocalSongRestorable,
} from '../../../src/components/app/local-song-edit/localSongEdit';
import type { LocalSong, SongResult } from '../../../src/types';
import type * as OnlineMetadataSearch from '../../../src/services/onlineMetadataSearchService';
import type * as LocalMusicEvents from '../../../src/services/localMusicEvents';

// test/unit/localLibrary/restoreToFileMetadata.test.ts
// The player's "restore to the file's metadata" for one local song, against a real (fake-indexeddb) library: what it
// says can be restored is exactly what restoreAutoMatchedMetadata takes back (fields, or only a stored automatic
// match), it writes nothing when there is nothing, and after a restore the player is told the song changed.

vi.mock('../../../src/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearch>(),
    findAutomaticOnlineMetadataCandidate: vi.fn(),
}));
// The views' notices are counted, not sent; the notice of a stored match that changed nothing shown is the real one, which
// the restore button's watch listens to.
vi.mock('../../../src/services/localMusicEvents', async (importOriginal) => ({
    ...await importOriginal<typeof LocalMusicEvents>(),
    notifyLocalMusicUpdated: vi.fn(),
    notifyLocalSongsPatched: vi.fn(),
}));
vi.mock('../../../src/services/coverCache', () => ({
    cacheLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn(),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn(),
}));
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: ['qq'], skipped: [] }),
}));

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const tagged = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/Album/${id}.flac`,
    folderName: 'Library',
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded', albumName: 'Tag Album' },
    duration: 200000,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    ...patch,
});

const fromFileName = (id: string, patch: Partial<LocalSong> = {}) => tagged(id, {
    title: 'Name Title',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    ...patch,
});

const candidate: OnlineMetadataCandidate = {
    source: 'qq',
    songId: 'mid',
    title: 'Online Title',
    artists: [{ name: 'Online Artist' }],
    album: { id: 'album', name: 'Online Album' },
    coverUrl: 'https://example.test/cover.jpg',
    durationMs: 200000,
    score: 95,
    titleMatched: true,
    artistMatched: true,
    albumMatched: true,
    durationMatched: true,
    raw: { id: 'mid', name: 'Online Title', artists: [], album: { id: 0, name: '' }, durationMs: 200000 },
};

const fill = async (songId: string) => {
    vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate);
    await fillLocalSongMetadataOnline((await appDatabase.local_music.get(songId))!, {});
};

const fieldsOf = async (songId: string) => {
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    return getAutoMatchedFieldsToRestore(song!, assignment);
};

const restorable = async (songId: string) => {
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    return isLocalSongRestorableToFile(song!, assignment);
};

const localPlaying = (songId: string): SongResult => ({
    id: songId, name: 'Playing', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId }, sourceRef: { kind: 'local', mediaId: songId },
} as SongResult);

const lastStatus = () => useStatusMessageStore.getState().message;

describe('restore to the file metadata', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        await resetLocalMetadataFill();
        vi.mocked(fetchCoverBlob).mockResolvedValue(new Blob(['cover']));
        vi.mocked(storeLocalSongOnlineCover).mockResolvedValue(true);
        vi.mocked(removeCachedCover).mockResolvedValue(undefined);
        vi.mocked(notifyLocalSongsPatched).mockClear();
        setCurrentSong(null);
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
    });

    it('lists what an automatic fill set, and the restore takes exactly that back', async () => {
        await assignImportedSongs([fromFileName('auto')]);
        await fill('auto');
        expect(await fieldsOf('auto')).toEqual(['title', 'artists', 'album', 'cover']);

        await expect(restoreAutoMatchedMetadata(['auto'])).resolves.toEqual(['auto']);

        expect(await fieldsOf('auto')).toEqual([]);
        await expect(restoreAutoMatchedMetadata(['auto'])).resolves.toEqual([]);
    });

    it('lists nothing for a song shown from its tags, and the restore changes nothing of it', async () => {
        await assignImportedSongs([tagged('tags')]);

        expect(await fieldsOf('tags')).toEqual([]);
        await expect(restoreAutoMatchedMetadata(['tags'])).resolves.toEqual([]);
    });

    it('leaves manual fields out of the list', async () => {
        await assignImportedSongs([fromFileName('hand')]);
        await fill('hand');
        await applyManualMetadata('hand', ['Hand Artist'], 'Hand Album');

        expect(await fieldsOf('hand')).toEqual(['title', 'cover']);
    });

    // Each kind of record: the list is non-empty exactly when the restore itself changes the song (the same plan with
    // every switch off, compared the way the write compares).
    it.each([
        ['an automatic fill', async () => {
            await assignImportedSongs([fromFileName('case')]);
            await fill('case');
        }],
        ['tags only', async () => {
            await assignImportedSongs([tagged('case')]);
        }],
        ['manual artists and album over a fill', async () => {
            await assignImportedSongs([fromFileName('case')]);
            await fill('case');
            await applyManualMetadata('case', ['Hand Artist'], 'Hand Album');
        }],
        ['an online cover picked by hand', async () => {
            await assignImportedSongs([tagged('case', {
                useOnlineCover: true,
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: 'https://example.test/c.jpg', matchMode: 'manual', matchedAt: 1 },
            })]);
        }],
        ['an online cover from before the v8 migration', async () => {
            await assignImportedSongs([tagged('case', {
                useOnlineCover: true,
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: 'https://example.test/c.jpg', matchMode: 'legacy', matchedAt: 1 },
            })]);
        }],
        ['no assignment yet', async () => {
            await appDatabase.local_music.put(tagged('case'));
        }],
        ['a title of origin import that is not the tag title', async () => {
            await assignImportedSongs([tagged('case')]);
            await appDatabase.local_music.update('case', { title: 'Other Title' });
        }],
        ['a strict match that changed nothing shown', async () => {
            await assignImportedSongs([tagged('case', { localCoverAssetId: `sha256:${'a'.repeat(64)}` })]);
            await appDatabase.local_music.update('case', {
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [], matchMode: 'strict', matchedAt: 1, fileSignature: 'sig-case' },
            });
        }],
        ['a migrated match nothing shown stands on', async () => {
            await assignImportedSongs([tagged('case', {
                localCoverAssetId: `sha256:${'a'.repeat(64)}`,
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: 'https://example.test/c.jpg', matchMode: 'legacy', matchedAt: 1 },
            })]);
        }],
        ['a migrated match whose cover a collection falls back to', async () => {
            await assignImportedSongs([tagged('case', {
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: 'https://example.test/c.jpg', matchMode: 'legacy', matchedAt: 1 },
            })]);
        }],
        ['a migrated match whose artists were taken over', async () => {
            await assignImportedSongs([tagged('case', {
                localCoverAssetId: `sha256:${'a'.repeat(64)}`,
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [{ name: 'Online Artist' }], matchMode: 'legacy', matchedAt: 1 },
            })]);
            await appDatabase.local_library_assignments.update('case', { artistOrigin: 'manual-match' });
        }],
        ['a strict match of a record whose tags are not read yet', async () => {
            await assignImportedSongs([tagged('case', { embeddedMetadataVersion: undefined })]);
            await appDatabase.local_music.update('case', {
                onlineMetadata: { source: 'qq', songId: 'mid', artists: [], matchMode: 'strict', matchedAt: 1, fileSignature: 'sig-case' },
            });
        }],
    ])('says there is something to restore exactly when the restore changes the song: %s', async (_name, setUp) => {
        await setUp();
        const said = await restorable('case');

        const changed = await restoreAutoMatchedMetadata(['case']);

        expect(said).toBe(changed.includes('case'));
        expect(await fieldsOf('case')).toEqual([]);
        expect(await restorable('case')).toBe(false);
    });

    it('lists nothing for a record whose tags are not read yet', () => {
        const midScan = fromFileName('mid-scan', { titleOrigin: 'auto-match', useOnlineCover: true, embeddedMetadataVersion: undefined });
        expect(getAutoMatchedFieldsToRestore(midScan, { artistOrigin: 'auto-match', albumOrigin: 'auto-match' })).toEqual([]);
    });

    it('restores the song and tells the player it changed', async () => {
        await assignImportedSongs([fromFileName('auto')]);
        await fill('auto');

        await expect(restoreLocalSongToFileMetadata('auto')).resolves.toBe('restored');

        expect(await restorable('auto')).toBe(false);
        expect(notifyLocalSongsPatched).toHaveBeenCalledWith(['auto']);
        expect(lastStatus()?.type).toBe('success');
    });

    // The background fill stores a match that only confirms the tags: nothing shown changed, so the views are not told,
    // but the playing song's restore button now has a match to forget and hears of it.
    it('offers the restore for the playing song once the background fill stored a match that changed nothing shown', async () => {
        await assignImportedSongs([tagged('quiet', {
            importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded' },
        })]);
        setCurrentSong(localPlaying('quiet'));
        vi.stubGlobal('window', new EventTarget()); // this file runs without a DOM: the window's events are all the watch needs
        const stop = watchCurrentLocalSongRestorable();
        try {
            await vi.waitFor(() => expect(useLocalSongRestorableStore.getState()).toEqual({ songId: 'quiet', canRestore: false }));
            vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue({
                ...candidate, title: 'Tag Title', artists: [{ name: 'Tag Artist' }], album: undefined, coverUrl: undefined,
            });

            await expect(enqueueLocalMetadataFill(['quiet'])).resolves.toBe(1);
            await vi.waitFor(() => expect(getLocalMetadataFillProgress().active).toBe(false));

            expect(await appDatabase.local_music.get('quiet')).toMatchObject({
                title: 'Tag Title', onlineMetadata: { matchMode: 'strict' }, metadataMatchState: { result: 'matched' },
            });
            expect(notifyLocalSongsPatched).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(useLocalSongRestorableStore.getState()).toEqual({ songId: 'quiet', canRestore: true }));
        } finally {
            stop();
            vi.unstubAllGlobals();
        }
    });

    // A match that only confirmed what the tags say leaves nothing shown to take back; the restore still forgets it.
    it('offers and restores a song whose only change is the stored match', async () => {
        await assignImportedSongs([tagged('matched', { localCoverAssetId: `sha256:${'a'.repeat(64)}` })]);
        await fill('matched');
        expect(await fieldsOf('matched')).toEqual([]);
        setCurrentSong(localPlaying('matched'));

        await checkCurrentLocalSongRestorable();
        expect(useLocalSongRestorableStore.getState()).toEqual({ songId: 'matched', canRestore: true });

        await expect(restoreLocalSongToFileMetadata('matched')).resolves.toBe('restored');

        const song = await appDatabase.local_music.get('matched');
        expect(song?.onlineMetadata).toBeUndefined();
        expect(song?.metadataMatchState).toMatchObject({ result: 'restored' });
        expect(notifyLocalSongsPatched).toHaveBeenCalledWith(['matched']);
        expect(lastStatus()?.type).toBe('success');
        await checkCurrentLocalSongRestorable();
        expect(useLocalSongRestorableStore.getState()).toEqual({ songId: 'matched', canRestore: false });
    });

    it('writes nothing and says so when automatic matching set nothing', async () => {
        await assignImportedSongs([tagged('tags')]);
        const before = await appDatabase.local_music.get('tags');

        await expect(restoreLocalSongToFileMetadata('tags')).resolves.toBe('nothing');

        expect(await appDatabase.local_music.get('tags')).toEqual(before);
        expect(notifyLocalSongsPatched).not.toHaveBeenCalled();
        expect(lastStatus()?.type).toBe('info');
    });

    it('restores the playing song only when it is a local one', async () => {
        await assignImportedSongs([fromFileName('auto')]);
        await fill('auto');

        setCurrentSong({ id: 'x', name: 'Online', artists: [], album: { id: '', name: '' }, durationMs: 1000, sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'x' } } as SongResult);
        await expect(restoreCurrentLocalSongToFileMetadata()).resolves.toBe(false);
        expect(await fieldsOf('auto')).not.toEqual([]);

        setCurrentSong(localPlaying('auto'));
        await expect(restoreCurrentLocalSongToFileMetadata()).resolves.toBe(true);
        expect(await fieldsOf('auto')).toEqual([]);
        expect(usePlaybackStore.getState().currentSong).toMatchObject({ localRef: { songId: 'auto' } });
    });
});
