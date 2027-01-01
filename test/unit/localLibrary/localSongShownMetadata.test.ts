import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import { getLocalLibraryCatalogSnapshot } from '../../../src/services/localLibraryEntityRepository';
import { resetLocalMetadataFill } from '../../../src/services/localMetadataFill';
import { fillLocalSongMetadataOnline } from '../../../src/services/localSongMetadataMatchService';
import { loadLocalSongShownMetadata } from '../../../src/services/localSongShownMetadata';
import { buildLocalQueue, buildUnifiedLocalSong } from '../../../src/services/playbackAdapters';
import { buildLocalEntrySong } from '../../../src/services/foliaPlaylist/foliaPlaylistRows';
import {
    buildLocalSongMetadataSearchTarget,
    findAutomaticOnlineMetadataCandidate,
    type OnlineMetadataCandidate,
} from '../../../src/services/onlineMetadataSearchService';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';
import type * as OnlineMetadataSearch from '../../../src/services/onlineMetadataSearchService';

// test/unit/localLibrary/localSongShownMetadata.test.ts
// The artist and album a local song shows come from its assignment (what the field plan wrote), then the file. The
// stored online match is never taken whole as a fallback: with the album switch off, a filled title does not bring the
// online album along on any surface.

vi.mock('../../../src/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearch>(),
    findAutomaticOnlineMetadataCandidate: vi.fn(),
}));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({
    fetchCoverBlob: vi.fn().mockResolvedValue(new Blob(['cover'])),
    storeLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: ['qq'], skipped: [] }),
}));

const untagged = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: 'Name Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: [], artistSource: 'none' },
    duration: 200000,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const candidate: OnlineMetadataCandidate = {
    source: 'qq',
    songId: 'mid',
    title: 'Online Title',
    artists: [{ name: 'Online Artist' }],
    album: { id: 'album', name: 'Online Album' },
    durationMs: 200000,
    score: 95,
    titleMatched: true,
    artistMatched: true,
    albumMatched: true,
    durationMatched: true,
    raw: { id: 'mid', name: 'Online Title', artists: [], album: { id: 0, name: '' }, durationMs: 200000 },
};

describe('what a local song shows as its artist and album', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        await resetLocalMetadataFill();
        // Only the title may be filled: the artist and album switches are off.
        useLocalLibrarySettingsStore.setState({
            autoMatchLyrics: true, autoMatchTitle: true, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false,
        });
        await assignImportedSongs([untagged('title-only')]);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate);
        await fillLocalSongMetadataOnline((await appDatabase.local_music.get('title-only'))!);
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    const filled = async () => (await appDatabase.local_music.get('title-only'))!;

    it('fills the title only, keeping the stored match', async () => {
        expect(await filled()).toMatchObject({
            title: 'Online Title', titleOrigin: 'auto-match', onlineMetadata: { album: { name: 'Online Album' } },
        });
    });

    // 第二轮中-4：卡片、队列、播放器走 playbackAdapters：歌手专辑只看 assignment，再退到文件值。
    it('shows no online artist or album on cards and in the queue', async () => {
        const song = await filled();
        const [card] = buildLocalQueue([song], undefined, await getLocalLibraryCatalogSnapshot());
        expect(card.album?.name).toBe('');
        expect(card.artists).toEqual([]);

        const withoutCatalog = buildUnifiedLocalSong({ localSong: song, matchedSong: null, coverUrl: null, preferOnlineMetadata: false });
        expect(withoutCatalog.album?.name).toBe('');
        expect(withoutCatalog.artists).toEqual([]);
    });

    it('keeps no online artist or album in a playlist entry or a search target', async () => {
        const song = await filled();
        expect(buildLocalEntrySong(song)).toMatchObject({ artists: [], album: { name: '' } });
        expect(buildLocalSongMetadataSearchTarget(song)).toMatchObject({ title: 'Online Title', artist: '', album: '' });
    });

    it('tells the match dialogs what is shown and that some of it is online', async () => {
        await expect(loadLocalSongShownMetadata(await filled())).resolves.toEqual({
            title: 'Online Title', artists: [], album: '', usesOnlineMetadata: true, usesOnlineCover: false,
        });
    });
});
