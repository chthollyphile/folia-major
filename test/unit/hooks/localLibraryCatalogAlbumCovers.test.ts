// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocalLibraryCatalog, type LocalLibraryCatalogSnapshot } from '@/hooks/useLocalLibraryCatalog';
import { resolveLocalGridViewTracks } from '@/components/app/home/gridViewCollectionAdapters';
import {
    localCollectionCovers,
    type createLocalCollectionCoverRegistry,
    type LocalCollectionCoverRecord,
} from '@/library/core/collection/cover/localCollectionCovers.service';
import { isLocalAlbumCoverFallback, LIST_ROW_COVER_SIZE } from '@/services/playbackAdapters';
import { resolveLocalCollectionTrackCover } from '@/library/core/collection/cover/localCollectionCover';
import { assignAlbumCoverArt } from '@/library/suites/bravais/bravaisAlbumWall';
import type { BravaisItem } from '@/library/suites/bravais/bravaisLayer';
import { getLocalCoverAssetUrl } from '@/services/localCoverAssetUrl';
import type { LocalSong } from '@/types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '@/types/localLibrary';

// test/unit/hooks/localLibraryCatalogAlbumCovers.test.ts
// The app's catalog carries the album covers lent to local songs without one of their own (#1507), so the list rows
// built with it (a collection page here; search results, the artist page and the playlist order editor build theirs the
// same way) show them at the rows' size, and follow a custom album cover set on the album page.

const library = vi.hoisted(() => ({ entities: [] as LocalLibraryEntity[], assignments: [] as LocalLibraryAssignment[] }));
vi.mock('@/services/localLibraryCatalogService', () => ({ ensureLocalLibraryInitialized: vi.fn(async () => undefined) }));
vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryEntities: vi.fn(async () => library.entities),
    getLocalLibraryAssignments: vi.fn(async () => library.assignments),
}));
vi.mock('@/library/core/collection/cover/localCollectionCovers.service', async importOriginal => {
    const actual = await importOriginal<{ createLocalCollectionCoverRegistry: typeof createLocalCollectionCoverRegistry }>();
    const stored = new Map<string, LocalCollectionCoverRecord>();
    return {
        ...actual,
        localCollectionCovers: actual.createLocalCollectionCoverRegistry({
            persistence: {
                readAll: async () => [...stored.values()],
                write: async record => { stored.set(record.key, record); },
                remove: async key => { stored.delete(key); },
            },
            createUrl: blob => `blob:${(blob as Blob & { label?: string }).label ?? 'cover'}`,
            revokeUrl: () => undefined,
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asset = `sha256:${'c'.repeat(64)}`;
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

const songs = [song('covered', { localCoverAssetId: asset }), song('bare')];

let container: HTMLDivElement;
let root: Root;
let latest: LocalLibraryCatalogSnapshot | null = null;

const Probe = ({ localSongs }: { localSongs: LocalSong[] }) => {
    latest = useLocalLibraryCatalog(localSongs);
    return null;
};
const settle = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
});
const rows = () => resolveLocalGridViewTracks(
    { type: 'album', id: 'al-1', entityId: 'al-1', name: 'al-1', songIds: ['covered', 'bare'] } as Parameters<typeof resolveLocalGridViewTracks>[0],
    songs,
    latest ?? undefined,
);

beforeEach(() => {
    (window as unknown as { electron?: unknown }).electron = { hasLocalCoverAsset: vi.fn() };
    library.entities = [album('al-1')];
    library.assignments = [assigned('covered', 'al-1'), assigned('bare', 'al-1')];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    latest = null;
});

afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    await localCollectionCovers.clear('album:al-1');
    delete (window as unknown as { electron?: unknown }).electron;
});

describe('the app catalog\'s album covers', () => {
    it('lends none before the catalog is read, nor without songs', async () => {
        await act(async () => root.render(createElement(Probe, { localSongs: [] })));
        await settle();
        expect(latest?.ready).toBe(true);
        expect(latest?.albumCoverOf).toBeUndefined();
    });

    it('lends the album cover to a list row without one, at the rows\' size, and keeps a row\'s own', async () => {
        await act(async () => root.render(createElement(Probe, { localSongs: songs })));
        await settle();
        const [covered, bare] = rows();
        expect(covered.album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 512));
        expect(isLocalAlbumCoverFallback(covered)).toBe(false);
        expect(bare.album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 512));
        expect(isLocalAlbumCoverFallback(bare)).toBe(true);
    });

    it('hands out a new catalog once a custom album cover is set or cleared, and its rows show it', async () => {
        await act(async () => root.render(createElement(Probe, { localSongs: songs })));
        await settle();
        const before = latest;

        await act(async () => localCollectionCovers.set('album:al-1', picture('custom'), 'upload'));
        await settle();
        expect(latest).not.toBe(before);
        expect(rows()[1].album.coverUrl).toBe('blob:custom');
        expect(rows()[0].album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 512));

        await act(async () => localCollectionCovers.clear('album:al-1'));
        await settle();
        expect(rows()[1].album.coverUrl).toBe(getLocalCoverAssetUrl(asset, 512));
    });

    // Bravais 的专辑墙（#1507）：宿主交来的 automaticCoverUrl 与曲目上借到的是同一张，设了自定义封面就是它。
    it('draws the Bravais album wall\'s songs without a cover from the same cover the rows are lent', async () => {
        await act(async () => root.render(createElement(Probe, { localSongs: songs })));
        await settle();
        const wall = () => {
            const tracks = rows();
            const descriptor = { type: 'album', id: 'al-1', entityId: 'al-1' };
            const trackCover = resolveLocalCollectionTrackCover(descriptor, undefined, latest?.albumCoverOf, LIST_ROW_COVER_SIZE);
            const items: BravaisItem[] = tracks.map(track => ({
                key: String(track.id), kind: 'track', title: track.name, subtitle: '', badge: '',
                coverUrl: track.album.coverUrl, ...(isLocalAlbumCoverFallback(track) ? { albumCoverLent: true } : {}),
            }));
            return { trackCover, items: assignAlbumCoverArt(items, trackCover, { lendsToCoverless: true }) };
        };

        const automatic = getLocalCoverAssetUrl(asset, 512);
        expect(wall().trackCover).toBe(automatic);
        expect(wall().items.map(item => item.coverArt?.url)).toEqual([automatic, automatic]);

        await act(async () => localCollectionCovers.set('album:al-1', picture('custom'), 'upload'));
        await settle();
        const custom = wall();
        expect(custom.trackCover).toBe('blob:custom');
        expect(custom.items[0]).toMatchObject({ coverUrl: automatic });
        expect(custom.items[0].coverArt).toBeUndefined();
        expect(custom.items[1]).toMatchObject({ coverUrl: 'blob:custom', coverArt: { mode: 'shard', url: 'blob:custom' } });

        await act(async () => localCollectionCovers.clear('album:al-1'));
        await settle();
        expect(wall().items.map(item => item.coverArt)).toEqual(Array(2).fill({ mode: 'mosaic', url: automatic }));
    });
});
