import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import {
    applyManualMetadata,
    assignImportedSongs,
    patchLocalSongLyricMatch,
    reconcileLocalSongFieldPlans,
} from '../../../src/services/localLibraryCatalogService';
import { restoreAutoMatchedMetadata } from '../../../src/services/localMetadataFill';
import { fillLocalSongMetadataOnline } from '../../../src/services/localSongMetadataMatchService';
import { findAutomaticOnlineMetadataCandidate, type OnlineMetadataCandidate } from '../../../src/services/onlineMetadataSearchService';
import { removeCachedCover } from '../../../src/services/coverCache';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import type { LocalSong } from '../../../src/types';
import type * as OnlineMetadataSearch from '../../../src/services/onlineMetadataSearchService';

// test/unit/localLibrary/localLibraryFieldPlanWrites.test.ts
// The automatic writes of a local song's shown fields against a real (fake-indexeddb) library: an online match only
// fills gaps, a lyric match touches no metadata, switches and the restore put file values back, manual edits stay.

vi.mock('../../../src/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearch>(),
    findAutomaticOnlineMetadataCandidate: vi.fn(),
}));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({
    cacheLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    removeCachedCover: vi.fn().mockResolvedValue(undefined),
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
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});

const fromFileName = (id: string, patch: Partial<LocalSong> = {}) => tagged(id, {
    title: 'Name Title',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    ...patch,
});

const candidate = (patch: Partial<OnlineMetadataCandidate> = {}): OnlineMetadataCandidate => ({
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
    durationMatched: true,
    raw: { id: 'mid', name: 'Online Title', artists: [], album: { id: 0, name: '' }, durationMs: 200000 },
    ...patch,
});

const shown = async (songId: string) => {
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    const names = async (ids: string[]) => (await appDatabase.local_library_entities.bulkGet(ids)).map(entity => entity?.displayName);
    return {
        title: song?.title,
        titleOrigin: song?.titleOrigin,
        artists: await names(assignment?.artistEntityIds ?? []),
        artistOrigin: assignment?.artistOrigin,
        album: (await names(assignment?.albumEntityId ? [assignment.albumEntityId] : []))[0],
        albumOrigin: assignment?.albumOrigin,
        useOnlineCover: Boolean(song?.useOnlineCover),
    };
};

const fill = async (songId: string, match: OnlineMetadataCandidate | null = candidate()) => {
    vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(match);
    const song = (await appDatabase.local_music.get(songId))!;
    return await fillLocalSongMetadataOnline(song);
};

describe('local song field plan writes', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
    });

    afterEach(async () => {
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    it('stores an online match without overriding any tagged field', async () => {
        await assignImportedSongs([tagged('tags', { localCoverAssetId: `sha256:${'a'.repeat(64)}` })]);
        const before = await shown('tags');

        await expect(fill('tags')).resolves.toMatchObject({ status: 'matched' });

        expect(await shown('tags')).toEqual(before);
        expect((await appDatabase.local_music.get('tags'))?.onlineMetadata).toMatchObject({ songId: 'mid', matchMode: 'auto' });
    });

    it('fills what was only read off the file name, and what was missing', async () => {
        await assignImportedSongs([fromFileName('names')]);

        await fill('names');

        expect(await shown('names')).toEqual({
            title: 'Online Title', titleOrigin: 'auto-match',
            artists: ['Online Artist'], artistOrigin: 'auto-match',
            album: 'Online Album', albumOrigin: 'auto-match',
            useOnlineCover: true,
        });
    });

    // #1415：判断有没有本地封面读库里的最新记录，不读调用方手里的旧对象。
    it('keeps the online cover out when the latest record has a local cover the passed copy lacks', async () => {
        await assignImportedSongs([fromFileName('cover')]);
        const stale = (await appDatabase.local_music.get('cover'))!;
        await appDatabase.local_music.update('cover', { localCoverAssetId: `sha256:${'b'.repeat(64)}`, localCoverSource: 'embedded' });
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate());

        await fillLocalSongMetadataOnline(stale);

        expect((await appDatabase.local_music.get('cover'))?.useOnlineCover).toBeFalsy();
    });

    it('records no-match without touching the fields', async () => {
        await assignImportedSongs([fromFileName('none')]);
        const before = await shown('none');

        await expect(fill('none', null)).resolves.toMatchObject({ status: 'no-match' });

        expect(await shown('none')).toEqual(before);
        expect((await appDatabase.local_music.get('none'))?.metadataMatchState).toMatchObject({ result: 'no-match' });
    });

    // 解耦：歌词匹配只写歌词字段（#1395：歌词流程即使采纳了别的歌，曲库 assignment 也不变）。
    it('leaves title, assignment and cover choice alone when a lyric match is written', async () => {
        await assignImportedSongs([fromFileName('lyrics')]);
        await fill('lyrics');
        const before = await shown('lyrics');

        await patchLocalSongLyricMatch('lyrics', {
            matchedLyrics: { lines: [], isWordByWord: true },
            matchedIsPureMusic: false,
            matchedLyricsSongId: 'other-song',
            matchedLyricsSource: 'kugou',
        }, { skipIfMarkedPureMusic: true });

        expect(await shown('lyrics')).toEqual(before);
        expect((await appDatabase.local_music.get('lyrics'))?.matchedLyricsSongId).toBe('other-song');
    });

    it('puts an auto-matched album back to the file value when the album switch goes off, keeping manual ones', async () => {
        await assignImportedSongs([fromFileName('auto'), fromFileName('hand')]);
        await fill('auto');
        await fill('hand');
        await applyManualMetadata('hand', ['Hand Artist'], 'Hand Album');

        await reconcileLocalSongFieldPlans('all', { ...ALL_ON, autoMatchAlbum: false }, ['album']);

        expect(await shown('auto')).toMatchObject({
            title: 'Online Title', artistOrigin: 'auto-match', album: undefined, albumOrigin: 'import',
        });
        expect(await shown('hand')).toMatchObject({ album: 'Hand Album', albumOrigin: 'manual', artists: ['Hand Artist'] });
    });

    it('restores only what automatic matching set', async () => {
        await assignImportedSongs([fromFileName('auto'), fromFileName('hand')]);
        await fill('auto');
        await fill('hand');
        await applyManualMetadata('hand', ['Hand Artist'], 'Hand Album');

        await expect(restoreAutoMatchedMetadata('all')).resolves.toEqual(expect.arrayContaining(['auto', 'hand']));

        expect(await shown('auto')).toEqual({
            title: 'Name Title', titleOrigin: 'import',
            artists: ['Name Artist'], artistOrigin: 'import',
            album: undefined, albumOrigin: 'import',
            useOnlineCover: false,
        });
        expect(await shown('hand')).toMatchObject({
            title: 'Name Title', artists: ['Hand Artist'], artistOrigin: 'manual', album: 'Hand Album', albumOrigin: 'manual',
        });
        const restored = await appDatabase.local_music.get('auto');
        expect(restored?.noAutoMatch).toBeUndefined();
        expect(restored?.onlineMetadata).toMatchObject({ songId: 'mid' });
        expect(removeCachedCover).toHaveBeenCalledWith('cover_local_auto');
    });

    it('restores only the fields asked for', async () => {
        await assignImportedSongs([fromFileName('auto')]);
        await fill('auto');

        await restoreAutoMatchedMetadata(['auto'], ['artists']);

        expect(await shown('auto')).toMatchObject({
            title: 'Online Title', artists: ['Name Artist'], artistOrigin: 'import', album: 'Online Album', useOnlineCover: true,
        });
    });

    it('writes nothing with every metadata switch off', async () => {
        await assignImportedSongs([fromFileName('off')]);
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        const before = await appDatabase.local_music.get('off');

        await expect(fill('off')).resolves.toMatchObject({ status: 'skipped' });

        expect(findAutomaticOnlineMetadataCandidate).not.toHaveBeenCalled();
        expect(await appDatabase.local_music.get('off')).toEqual(before);
    });
});
