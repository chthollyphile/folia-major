import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSongCurrent } from '@/components/app/playback/currentSong';
import { refreshShownLocalSong, type ShownLocalSongRefreshDeps } from '@/components/app/playback/start/refreshShownLocalSong';
import { getLocalCoverAssetUrl } from '@/services/localCoverAssetUrl';
import { buildLocalQueue } from '@/services/playbackAdapters';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { LocalSong, SongResult } from '@/types';
import type { LocalSongOnlineMetadata } from '@/types/localLibrary';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';

// test/unit/playback/refreshShownLocalSong.test.ts
// The playing local song's record changed (an edit, a restore to the file's metadata, the background fill): the player
// rebuilds that one song from its record and the catalog, in place and where the queue holds it, picks the cover again
// only when what decides it changed, and writes nothing once another song was asked for or a later refresh of the
// same song began.

const ONLINE_COVER = 'https://example.test/cover.jpg';
const CATALOG = { entities: [], assignments: [] };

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

const onlineMetadata = (patch: Partial<LocalSongOnlineMetadata> = {}): LocalSongOnlineMetadata => ({
    source: 'qq', songId: 'mid', artists: [], coverUrl: ONLINE_COVER, matchMode: 'manual', matchedAt: 1, ...patch,
});

/** The song as a play of this record showed it. */
const shownFrom = (song: LocalSong): SongResult => buildLocalQueue([song], undefined, CATALOG)[0];

const onlineSong: SongResult = {
    id: 'o', name: 'Online', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'o' },
};

const deps = (song: LocalSong | undefined, overrides: Partial<ShownLocalSongRefreshDeps> = {}) => ({
    readSong: vi.fn<ShownLocalSongRefreshDeps['readSong']>(async () => song),
    readCatalog: vi.fn(async () => CATALOG),
    loadCover: vi.fn<ShownLocalSongRefreshDeps['loadCover']>(async () => 'blob:cached-cover'),
    showCover: vi.fn(),
    followPureMusicMark: vi.fn(async () => undefined),
    ...overrides,
});

const play = (song: SongResult, queue: SongResult[] = [song]) => {
    makeSongCurrent(song);
    usePlaybackStore.getState().setPlayQueue(queue);
};

const revokeObjectURL = vi.fn();

beforeEach(() => {
    makeSongCurrent(null);
    usePlaybackStore.getState().setPlayQueue([]);
    revokeObjectURL.mockClear();
    URL.revokeObjectURL = revokeObjectURL;
});

describe('refreshShownLocalSong', () => {
    it('rebuilds only the shown song from its record and the catalog, in place and where the queue holds it', async () => {
        const before = record('a');
        const other = shownFrom(record('b'));
        play(shownFrom(before), [shownFrom(before), other]);
        const renamed = record('a', { title: 'Hand Title', titleOrigin: 'manual-match' });
        const d = deps(renamed);

        await expect(refreshShownLocalSong(['b', 'a'], d)).resolves.toBe(true);

        expect(d.readSong).toHaveBeenCalledTimes(1);
        expect(d.readSong).toHaveBeenCalledWith('a');
        expect(d.readCatalog).toHaveBeenCalledTimes(1);
        const { currentSong, playQueue } = usePlaybackStore.getState();
        expect(currentSong?.name).toBe('Hand Title');
        expect(playQueue[0]?.name).toBe('Hand Title');
        expect(playQueue[1]).toBe(other);
        expect(d.followPureMusicMark).toHaveBeenCalledWith(expect.objectContaining({ name: 'Tag Title' }), currentSong, renamed);
    });

    it('keeps the cover shown when what decides it did not change', async () => {
        const before = record('a', { onlineMetadata: onlineMetadata(), useOnlineCover: true });
        play(shownFrom(before));
        const d = deps({ ...before, title: 'Hand Title', titleOrigin: 'manual-match' });

        await refreshShownLocalSong(['a'], d);

        expect(d.loadCover).not.toHaveBeenCalled();
        expect(d.showCover).not.toHaveBeenCalled();
    });

    it('shows the song\'s own cover once it no longer uses the online one', async () => {
        const before = record('a', { onlineMetadata: onlineMetadata({ matchMode: 'strict' }), useOnlineCover: true });
        play(shownFrom(before));
        const restored = { ...before, useOnlineCover: false };
        const d = deps(restored);

        await expect(refreshShownLocalSong(['a'], d)).resolves.toBe(true);

        expect(d.loadCover).not.toHaveBeenCalled();
        expect(d.showCover).toHaveBeenCalledWith(getLocalCoverAssetUrl(restored.localCoverAssetId, 1024));
    });

    it('shows the online cover through the per-song cover cache once the song uses it', async () => {
        const before = record('a');
        play(shownFrom(before));
        const d = deps({ ...before, onlineMetadata: onlineMetadata(), useOnlineCover: true });

        await refreshShownLocalSong(['a'], d);

        expect(d.loadCover).toHaveBeenCalledWith('cover_local_a', ONLINE_COVER);
        expect(d.showCover).toHaveBeenCalledWith('blob:cached-cover');
    });

    it('falls back to the online address when the cover cache has nothing', async () => {
        const before = record('a');
        play(shownFrom(before));
        const d = deps({ ...before, onlineMetadata: onlineMetadata(), useOnlineCover: true }, {
            loadCover: vi.fn(async () => null),
        });

        await refreshShownLocalSong(['a'], d);

        expect(d.showCover).toHaveBeenCalledWith(ONLINE_COVER);
    });

    it('writes nothing when the record is gone', async () => {
        const shown = shownFrom(record('a'));
        play(shown);
        const d = deps(undefined);

        await expect(refreshShownLocalSong(['a'], d)).resolves.toBe(false);

        expect(usePlaybackStore.getState().currentSong).toBe(shown);
        expect(d.showCover).not.toHaveBeenCalled();
        expect(d.followPureMusicMark).not.toHaveBeenCalled();
    });

    it('writes nothing once another song was asked for while the record was read', async () => {
        const shown = shownFrom(record('a'));
        play(shown);
        const d = deps(record('a', { title: 'Hand Title', titleOrigin: 'manual-match' }), {
            readCatalog: vi.fn(async () => {
                makeSongCurrent(onlineSong);
                return CATALOG;
            }),
        });

        await expect(refreshShownLocalSong(['a'], d)).resolves.toBe(false);

        expect(usePlaybackStore.getState().currentSong).toBe(onlineSong);
        expect(usePlaybackStore.getState().playQueue).toEqual([shown]);
        expect(d.showCover).not.toHaveBeenCalled();
    });

    it('drops the cover fetched for a song that is no longer asked for, and lets its picture go', async () => {
        const before = record('a');
        play(shownFrom(before));
        const d = deps({ ...before, onlineMetadata: onlineMetadata(), useOnlineCover: true }, {
            loadCover: vi.fn(async () => {
                makeSongCurrent(onlineSong);
                return 'blob:late';
            }),
        });

        await expect(refreshShownLocalSong(['a'], d)).resolves.toBe(false);

        expect(d.showCover).not.toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:late');
    });

    it('lets only the latest of two overlapping refreshes of the song write', async () => {
        const before = record('a');
        play(shownFrom(before));
        let releaseFirst: (song: LocalSong) => void = () => undefined;
        const first = deps(undefined, {
            readSong: vi.fn(() => new Promise<LocalSong | undefined>((resolve) => { releaseFirst = resolve; })),
        });
        const second = deps({ ...before, title: 'Second Title', titleOrigin: 'manual-match' });

        const firstRun = refreshShownLocalSong(['a'], first);
        await expect(refreshShownLocalSong(['a'], second)).resolves.toBe(true);
        releaseFirst({ ...before, title: 'First Title', titleOrigin: 'manual-match', onlineMetadata: onlineMetadata(), useOnlineCover: true });

        await expect(firstRun).resolves.toBe(false);
        expect(usePlaybackStore.getState().currentSong?.name).toBe('Second Title');
        expect(first.loadCover).not.toHaveBeenCalled();
        expect(first.showCover).not.toHaveBeenCalled();
    });

    it('picks the cover again when a later refresh overtook the pick of an earlier one', async () => {
        const before = record('a');
        play(shownFrom(before));
        const online = { ...before, onlineMetadata: onlineMetadata(), useOnlineCover: true };
        let releaseCover: (url: string) => void = () => undefined;
        const first = deps(online, {
            loadCover: vi.fn(() => new Promise<string | null>((resolve) => { releaseCover = resolve; })),
        });
        const firstRun = refreshShownLocalSong(['a'], first);
        await vi.waitFor(() => expect(first.loadCover).toHaveBeenCalled());

        // The shown song already carries the new cover address, but its picture was never shown.
        const second = deps({ ...online, title: 'Hand Title', titleOrigin: 'manual-match' });
        await expect(refreshShownLocalSong(['a'], second)).resolves.toBe(true);
        releaseCover('blob:first');
        await expect(firstRun).resolves.toBe(false);

        expect(first.showCover).not.toHaveBeenCalled();
        expect(second.loadCover).toHaveBeenCalledWith('cover_local_a', ONLINE_COVER);
        expect(second.showCover).toHaveBeenCalledWith('blob:cached-cover');
    });

    it('leaves the player alone when the shown song is not among the changed ones', async () => {
        play(shownFrom(record('a')));
        const forOther = deps(record('b'));
        await expect(refreshShownLocalSong(['b'], forOther)).resolves.toBe(false);
        expect(forOther.readSong).not.toHaveBeenCalled();

        play(onlineSong);
        const forOnline = deps(record('o'));
        await expect(refreshShownLocalSong(['o'], forOnline)).resolves.toBe(false);
        expect(forOnline.readSong).not.toHaveBeenCalled();
    });
});
