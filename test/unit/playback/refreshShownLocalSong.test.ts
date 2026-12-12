import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSongCurrent } from '@/components/app/playback/currentSong';
import { refreshShownLocalSong, type ShownLocalSongRefreshDeps } from '@/components/app/playback/start/refreshShownLocalSong';
import { getLocalCoverAssetUrl } from '@/services/localCoverAssetUrl';
import type { LocalSong, SongResult } from '@/types';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';

// test/unit/playback/refreshShownLocalSong.test.ts
// The playing local song's record changed (an edit, a restore to the file's metadata): the player reloads the library
// (which rebuilds the shown song) and shows the cover the record now asks for, unless another song was asked for on
// the way.

const localSong = (songId: string): SongResult => ({
    id: songId, name: songId, artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId }, sourceRef: { kind: 'local', mediaId: songId },
} as SongResult);

const onlineSong: SongResult = {
    id: 'o', name: 'Online', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'o' },
};

const record = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded' },
    duration: 1,
    fileSize: 1,
    fileSignature: 'sig',
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    localCoverAssetId: `sha256:${'a'.repeat(64)}`,
    ...patch,
});

const ONLINE_COVER = 'https://example.test/cover.jpg';

const deps = (song: LocalSong | undefined, overrides: Partial<ShownLocalSongRefreshDeps> = {}) => ({
    reloadLibrary: vi.fn(async () => undefined),
    readSong: vi.fn(async () => song),
    loadCover: vi.fn(async () => 'blob:cached-cover'),
    showCover: vi.fn(),
    ...overrides,
});

beforeEach(() => {
    makeSongCurrent(null);
});

describe('refreshShownLocalSong', () => {
    it('reloads the library and shows the song\'s own cover once it no longer uses the online one', async () => {
        makeSongCurrent(localSong('a'));
        const restored = record('a', { useOnlineCover: false, onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: ONLINE_COVER, matchMode: 'strict', matchedAt: 1 } });
        const d = deps(restored);

        await expect(refreshShownLocalSong(['b', 'a'], d)).resolves.toBe(true);

        expect(d.reloadLibrary).toHaveBeenCalledTimes(1);
        expect(d.loadCover).not.toHaveBeenCalled();
        expect(d.showCover).toHaveBeenCalledWith(getLocalCoverAssetUrl(restored.localCoverAssetId, 1024));
    });

    it('shows the online cover through the per-song cover cache when the song uses it', async () => {
        makeSongCurrent(localSong('a'));
        const d = deps(record('a', { useOnlineCover: true, onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: ONLINE_COVER, matchMode: 'manual', matchedAt: 1 } }));

        await refreshShownLocalSong(['a'], d);

        expect(d.loadCover).toHaveBeenCalledWith('cover_local_a', ONLINE_COVER);
        expect(d.showCover).toHaveBeenCalledWith('blob:cached-cover');
    });

    it('writes nothing once another song was asked for during the reload', async () => {
        makeSongCurrent(localSong('a'));
        const d = deps(record('a'), {
            reloadLibrary: vi.fn(async () => { makeSongCurrent(localSong('b')); }),
        });

        await expect(refreshShownLocalSong(['a'], d)).resolves.toBe(false);

        expect(d.readSong).not.toHaveBeenCalled();
        expect(d.showCover).not.toHaveBeenCalled();
    });

    it('drops the cover fetched for a song that is no longer asked for', async () => {
        makeSongCurrent(localSong('a'));
        const d = deps(record('a', { useOnlineCover: true, onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: ONLINE_COVER, matchMode: 'manual', matchedAt: 1 } }), {
            loadCover: vi.fn(async () => {
                makeSongCurrent(onlineSong);
                return 'blob:late';
            }),
        });

        await expect(refreshShownLocalSong(['a'], d)).resolves.toBe(false);

        expect(d.showCover).not.toHaveBeenCalled();
    });

    it('leaves the player alone when the shown song is not among the changed ones', async () => {
        makeSongCurrent(localSong('a'));
        const forOther = deps(record('b'));
        await expect(refreshShownLocalSong(['b'], forOther)).resolves.toBe(false);
        expect(forOther.reloadLibrary).not.toHaveBeenCalled();

        makeSongCurrent(onlineSong);
        const forOnline = deps(record('o'));
        await expect(refreshShownLocalSong(['o'], forOnline)).resolves.toBe(false);
        expect(forOnline.reloadLibrary).not.toHaveBeenCalled();
    });
});
