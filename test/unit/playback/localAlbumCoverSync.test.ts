// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSongCurrent } from '@/components/app/playback/currentSong';
import { useLocalAlbumCoverSync } from '@/components/app/playback/useLocalAlbumCoverSync';
import {
    localCollectionCovers,
    type createLocalCollectionCoverRegistry,
    type LocalCollectionCoverRecord,
} from '@/library/core/collection/cover/localCollectionCovers.service';
import { buildLocalPlaybackSong, isLocalAlbumCoverFallback } from '@/services/playbackAdapters';
import { getLocalCoverAssetUrl } from '@/services/localCoverAssetUrl';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { LocalSong } from '@/types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '@/types/localLibrary';

// test/unit/playback/localAlbumCoverSync.test.ts
// The player keeps the album cover lent to local songs without one of their own up to date (#1507): a song shown or
// queued without it (a restored session, a queue handed over) gets it; a custom album cover set, replaced or cleared on
// the album page reaches the song already playing and the queue; a song with a cover of its own keeps it throughout.

const catalog = vi.hoisted(() => ({ entities: [] as LocalLibraryEntity[], assignments: [] as LocalLibraryAssignment[] }));
vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: vi.fn(async () => catalog),
}));
// The custom covers kept in memory instead of the app database; object URLs named after the picture. The first read of
// them (the registry reads its store once) waits until a test lets it through.
const coverStore = vi.hoisted(() => {
    let release = () => {};
    const firstRead = new Promise<void>(resolve => { release = resolve; });
    return { stored: new Map<string, unknown>(), firstRead, release: () => release() };
});
vi.mock('@/library/core/collection/cover/localCollectionCovers.service', async importOriginal => {
    const actual = await importOriginal<{ createLocalCollectionCoverRegistry: typeof createLocalCollectionCoverRegistry }>();
    const stored = coverStore.stored as Map<string, LocalCollectionCoverRecord>;
    return {
        ...actual,
        localCollectionCovers: actual.createLocalCollectionCoverRegistry({
            persistence: {
                readAll: async () => {
                    await coverStore.firstRead;
                    return [...stored.values()];
                },
                write: async record => { stored.set(record.key, record); },
                remove: async key => { stored.delete(key); },
            },
            createUrl: blob => `blob:${(blob as Blob & { label?: string }).label ?? 'cover'}`,
            revokeUrl: () => undefined,
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asset = `sha256:${'b'.repeat(64)}`;
const song = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'embedded', albumName: 'Album', artistNames: [] },
    duration: 1,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});
const album = (id: string): LocalLibraryEntity => ({
    id, kind: 'album', displayName: id, aliases: [id], normalizedAliases: [id], createdAt: 1, updatedAt: 1,
});
const assigned = (songId: string, albumEntityId: string): LocalLibraryAssignment => ({
    songId, artistEntityIds: [], artistOrigin: 'import', albumEntityId, albumOrigin: 'import', updatedAt: 1,
});
const picture = (label: string) => Object.assign(new Blob(['x'], { type: 'image/png' }), { label });

const songs = [
    song('covered', { localCoverAssetId: asset }),
    song('bare'),
    song('lonely'),
];

let container: HTMLDivElement;
let root: Root;

const Probe = ({ library }: { library: LocalSong[] }) => {
    useLocalAlbumCoverSync(library);
    return null;
};
const render = async (library: LocalSong[]) => {
    await act(async () => root.render(createElement(Probe, { library })));
    await settle();
};
/** Lets the catalog read and the patch after it land. */
const settle = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
});
/** The songs as built without the album covers (a restored session, a queue built elsewhere). */
const bare = (id: string) => buildLocalPlaybackSong(songs.find(item => item.id === id)!, catalog);
const shown = () => usePlaybackStore.getState().currentSong;
const queued = (index: number) => usePlaybackStore.getState().playQueue[index];

beforeEach(() => {
    (window as unknown as { electron?: unknown }).electron = { hasLocalCoverAsset: vi.fn() };
    catalog.entities = [album('al-1'), album('al-2')];
    catalog.assignments = [assigned('covered', 'al-1'), assigned('bare', 'al-1'), assigned('lonely', 'al-2')];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    await localCollectionCovers.clear('album:al-1');
    await localCollectionCovers.clear('album:al-2');
    makeSongCurrent(null);
    usePlaybackStore.getState().setPlayQueue([]);
    delete (window as unknown as { electron?: unknown }).electron;
});

describe('useLocalAlbumCoverSync', () => {
    // First in the file: the registry reads its store once, and this one holds that read.
    it('reads the custom covers before the first patch, so a song is lent the custom cover at once and once', async () => {
        coverStore.stored.set('album:al-1', {
            key: 'album:al-1', blob: picture('stored'), origin: 'upload', updatedAt: 1,
        });
        makeSongCurrent(bare('bare'));
        const shownSongs: unknown[] = [];
        const stop = usePlaybackStore.subscribe((state, previous) => {
            if (state.currentSong !== previous.currentSong) shownSongs.push(state.currentSong);
        });

        await render(songs);
        // Not lent the automatic cover while the custom ones are being read.
        expect(shown()?.album.coverUrl).toBeUndefined();

        coverStore.release();
        await settle();
        expect(shown()?.album.coverUrl).toBe('blob:stored');
        expect(shownSongs).toHaveLength(1);
        stop();
        coverStore.stored.clear();
    });

    it('lends the album cover to the shown and queued songs without one, and leaves a cover of their own alone', async () => {
        makeSongCurrent(bare('bare'));
        usePlaybackStore.getState().setPlayQueue([bare('covered'), bare('bare'), bare('lonely')]);

        await render(songs);

        const albumCover = getLocalCoverAssetUrl(asset, 1024);
        expect(shown()?.album.coverUrl).toBe(albumCover);
        expect(isLocalAlbumCoverFallback(shown())).toBe(true);
        expect(queued(0).album.coverUrl).toBe(albumCover);
        expect(isLocalAlbumCoverFallback(queued(0))).toBe(false);
        expect(queued(1).album.coverUrl).toBe(albumCover);
        expect(queued(2).album.coverUrl).toBeUndefined();
    });

    it('touches nothing before the library is read, so a cover a restore lent is not taken back', async () => {
        makeSongCurrent(buildLocalPlaybackSong(songs[1], { ...catalog, albumCoverOf: () => 'blob:lent' }));
        usePlaybackStore.getState().setPlayQueue([bare('bare')]);
        await render([]);
        expect(shown()?.album.coverUrl).toBe('blob:lent');
        expect(queued(0).album.coverUrl).toBeUndefined();
    });

    it('follows a custom album cover set, replaced and cleared while the song plays', async () => {
        await render(songs);
        makeSongCurrent(bare('lonely'));
        await settle();
        expect(shown()?.album.coverUrl).toBeUndefined();

        await act(async () => localCollectionCovers.set('album:al-2', picture('first'), 'upload'));
        await settle();
        expect(shown()?.album.coverUrl).toBe('blob:first');

        await act(async () => localCollectionCovers.set('album:al-2', picture('second'), 'upload'));
        await settle();
        expect(shown()?.album.coverUrl).toBe('blob:second');

        await act(async () => localCollectionCovers.clear('album:al-2'));
        await settle();
        expect(shown()?.album.coverUrl).toBeUndefined();
        expect(isLocalAlbumCoverFallback(shown())).toBe(false);
    });

    it('lets a custom album cover win over the automatic one, and keeps a song\'s own cover over both', async () => {
        await render(songs);
        makeSongCurrent(bare('bare'));
        usePlaybackStore.getState().setPlayQueue([bare('covered'), bare('bare')]);
        await settle();

        await act(async () => localCollectionCovers.set('album:al-1', picture('custom'), 'upload'));
        await settle();
        expect(shown()?.album.coverUrl).toBe('blob:custom');
        expect(queued(0).album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 1024));
        expect(queued(1).album.coverUrl).toBe('blob:custom');
    });

    it('patches only the shown song when another song is shown, without going over the queue again', async () => {
        await render(songs);
        let localRefReads = 0;
        const counted = bare('covered');
        const watched = Object.defineProperty({ ...counted }, 'localRef', {
            enumerable: true,
            get: () => {
                localRefReads += 1;
                return counted.localRef;
            },
        });
        usePlaybackStore.getState().setPlayQueue([watched, bare('bare')]);
        await settle();
        const queue = usePlaybackStore.getState().playQueue;
        expect(queue[1].album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 1024));

        const readsBefore = localRefReads;
        makeSongCurrent(bare('bare'));
        await settle();
        expect(isLocalAlbumCoverFallback(shown())).toBe(true);
        expect(usePlaybackStore.getState().playQueue).toBe(queue);
        expect(localRefReads).toBe(readsBefore);
    });

    it('lends a queued song the cover of the album the library puts it in now', async () => {
        await render(songs);
        usePlaybackStore.getState().setPlayQueue([bare('covered'), bare('bare')]);
        await settle();
        expect(queued(1).album.entityId).toBe('al-1');

        // Moved to al-2 in the library; the queued song still says al-1. Setting al-2's cover brings it round.
        catalog.assignments = [assigned('covered', 'al-1'), assigned('bare', 'al-2'), assigned('lonely', 'al-2')];
        await act(async () => localCollectionCovers.set('album:al-2', picture('second-album'), 'upload'));
        await settle();
        expect(queued(1).album.coverUrl).toBe('blob:second-album');
        expect(queued(0).album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 1024));
    });
});
