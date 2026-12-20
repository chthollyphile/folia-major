import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, SongResult, UnifiedSong } from '@/types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '@/types/localLibrary';
import { createLocalAlbumCoverLookup } from '@/library/core/collection/cover/localAlbumCoverFallback';
import { getLocalAlbumCoverLookup, withLocalAlbumCovers } from '@/library/core/collection/cover/localAlbumCovers.service';
import {
    localCollectionCovers,
    type createLocalCollectionCoverRegistry,
    type LocalCollectionCoverRecord,
} from '@/library/core/collection/cover/localCollectionCovers.service';
import {
    applyLocalAlbumCoverFallback,
    applyLocalAlbumCoverFallbackToQueue,
    applyLocalLibraryEntityDisplay,
    buildLocalPlaybackSong,
    buildLocalQueue,
    isLocalAlbumCoverFallback,
    type LocalLibraryDisplayCatalog,
} from '@/services/playbackAdapters';
import { getLocalCoverAssetUrl } from '@/services/localCoverAssetUrl';

// test/unit/library/core/localAlbumCoverFallback.test.ts
// 本地歌曲自己没有封面时借用专辑封面（#1507）：自己有封面的照旧用自己的；没有的用专辑的自定义封面，没设就用由同专辑
// 别的歌推出来的自动封面；都没有就没有。专辑按曲库实体认（同名不同歌手的两张专辑互不借用、合并的跟随重定向），
// 借来的封面带着记号，专辑封面变了跟着变、没了就收回；歌曲记录本身不改。借的是歌在播放器里显示的那张：关掉了的在线
// 封面不借（专辑卡片的自动封面规则不同，见 localHomeModel 的 getLocalCoverUrl）。

// The custom covers kept in memory instead of the app database; object URLs named after the picture.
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

const asset = (n: number) => `sha256:${String(n).repeat(64).slice(0, 64)}`;
const song = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/${id}.flac`,
    title: `Title ${id}`,
    titleOrigin: 'import',
    importedMetadata: { title: `Title ${id}`, titleSource: 'embedded', albumName: 'Album', artistNames: ['Artist'] },
    duration: 1,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});
const album = (id: string, displayName = 'Album', patch: Partial<LocalLibraryEntity> = {}): LocalLibraryEntity => ({
    id,
    kind: 'album',
    displayName,
    aliases: [displayName],
    normalizedAliases: [displayName.toLowerCase()],
    createdAt: 1,
    updatedAt: 1,
    ...patch,
});
const assigned = (songId: string, albumEntityId?: string): LocalLibraryAssignment => ({
    songId,
    artistEntityIds: [],
    artistOrigin: 'import',
    albumEntityId,
    albumOrigin: 'import',
    updatedAt: 1,
});
const fakeAssetUrl = (assetId: string | undefined, size?: number) => (assetId ? `asset://${assetId}?size=${size ?? 0}` : null);
const online = (coverUrl: string): LocalSong['onlineMetadata'] => ({
    source: 'qq', artists: [], coverUrl, matchMode: 'manual', matchedAt: 1,
});

/** 两首同专辑（只有早加入的那首有封面）、一首同名不同歌手的另一张专辑、一首没有专辑。 */
const library = () => {
    const songs = [
        song('withCover', { localCoverAssetId: asset(1), addedAt: 1 }),
        song('noCover', { addedAt: 2 }),
        song('otherAlbumNoCover', { addedAt: 3 }),
        song('noAlbum', { addedAt: 4 }),
    ];
    const catalog: LocalLibraryDisplayCatalog = {
        entities: [album('al-1'), album('al-2')],
        assignments: [
            assigned('withCover', 'al-1'),
            assigned('noCover', 'al-1'),
            assigned('otherAlbumNoCover', 'al-2'),
            assigned('noAlbum'),
        ],
    };
    return { songs, catalog };
};

describe('local album cover lookup', () => {
    it('takes the album\'s custom cover first, then the cover its songs give it, at the size asked for', () => {
        const { songs, catalog } = library();
        const lookup = createLocalAlbumCoverLookup({
            songs, catalog, overrides: new Map([['album:al-2', 'blob:custom-2']]), coverAssetUrl: fakeAssetUrl, size: 1024,
        });
        expect(lookup('al-1')).toBe(`asset://${asset(1)}?size=1024`);
        expect(lookup('al-2')).toBe('blob:custom-2');
        expect(lookup('al-missing')).toBeUndefined();
    });

    it('gives a local cover at the size asked for, and a custom one as it is', () => {
        const { songs, catalog } = library();
        const lookup = createLocalAlbumCoverLookup({
            songs, catalog, overrides: new Map([['album:al-2', 'blob:custom-2']]), coverAssetUrl: fakeAssetUrl, size: 1024,
        });
        expect(lookup('al-1', 512)).toBe(`asset://${asset(1)}?size=512`);
        expect(lookup('al-1')).toBe(`asset://${asset(1)}?size=1024`);
        expect(lookup('al-2', 512)).toBe('blob:custom-2');
    });

    it('picks the most recently added song with a cover, its online cover where it uses that', () => {
        const songs = [
            song('old', { localCoverAssetId: asset(1), addedAt: 1 }),
            song('new', {
                localCoverAssetId: asset(2),
                addedAt: 5,
                useOnlineCover: true,
                onlineMetadata: online('https://example.test/online.jpg'),
            }),
            song('newest', { addedAt: 9 }),
        ];
        const catalog = { entities: [album('al')], assignments: songs.map(item => assigned(item.id, 'al')) };
        const lookup = createLocalAlbumCoverLookup({ songs, catalog, overrides: new Map(), coverAssetUrl: fakeAssetUrl, size: 1024 });
        expect(lookup('al')).toBe('https://example.test/online.jpg');
    });

    it('never lends an online cover the song itself has turned off', () => {
        const songs = [
            song('old', { localCoverAssetId: asset(1), addedAt: 1 }),
            // The most recently added: an online cover it does not use, and nothing of its own.
            song('newest', { addedAt: 9, useOnlineCover: false, onlineMetadata: online('https://example.test/off.jpg') }),
        ];
        const catalog = { entities: [album('al')], assignments: songs.map(item => assigned(item.id, 'al')) };
        const lookup = createLocalAlbumCoverLookup({ songs, catalog, overrides: new Map(), coverAssetUrl: fakeAssetUrl, size: 1024 });
        expect(lookup('al')).toBe(`asset://${asset(1)}?size=1024`);

        // The same song with a local cover as well lends that one, not the online one it turned off.
        const withLocal = [songs[0], { ...songs[1], localCoverAssetId: asset(2) }];
        const lookupWithLocal = createLocalAlbumCoverLookup({
            songs: withLocal, catalog, overrides: new Map(), coverAssetUrl: fakeAssetUrl, size: 1024,
        });
        expect(lookupWithLocal('al')).toBe(`asset://${asset(2)}?size=1024`);
    });

    it('has nothing to lend in an album of one song: its cover is its own, or there is none', () => {
        const offOnline = [song('only', { useOnlineCover: false, onlineMetadata: online('https://example.test/off.jpg') })];
        const covered = [song('only', { localCoverAssetId: asset(3) })];
        const catalog = { entities: [album('al')], assignments: [assigned('only', 'al')] };
        const lookupOf = (songs: LocalSong[]) => createLocalAlbumCoverLookup({
            songs, catalog, overrides: new Map(), coverAssetUrl: fakeAssetUrl, size: 1024,
        });
        expect(lookupOf(offOnline)('al')).toBeUndefined();
        expect(lookupOf(covered)('al')).toBe(`asset://${asset(3)}?size=1024`);
    });

    it('keeps two albums of the same name apart', () => {
        const songs = [song('a', { localCoverAssetId: asset(1) }), song('b')];
        const catalog = {
            entities: [album('al-a', 'Greatest Hits'), album('al-b', 'Greatest Hits')],
            assignments: [assigned('a', 'al-a'), assigned('b', 'al-b')],
        };
        const lookup = createLocalAlbumCoverLookup({ songs, catalog, overrides: new Map(), coverAssetUrl: fakeAssetUrl, size: 512 });
        expect(lookup('al-a')).toBe(`asset://${asset(1)}?size=512`);
        expect(lookup('al-b')).toBeUndefined();
    });

    it('counts the songs of an album merged into another as songs of that one', () => {
        // Only the song still assigned to the merged album has a cover: the album it went into has it through the redirect.
        const songs = [song('kept'), song('moved', { localCoverAssetId: asset(4) })];
        const catalog = {
            entities: [album('al-a', 'Hits'), album('al-merged', 'Hits (Deluxe)', { mergedInto: 'al-a' })],
            assignments: [assigned('kept', 'al-a'), assigned('moved', 'al-merged')],
        };
        const lookup = createLocalAlbumCoverLookup({ songs, catalog, overrides: new Map(), coverAssetUrl: fakeAssetUrl, size: 512 });
        expect(lookup('al-a')).toBe(`asset://${asset(4)}?size=512`);
    });
});

describe('a local song without a cover of its own', () => {
    // 桌面版的本地封面地址（folia-cover://）：网页版要 OPFS，测试环境里没有。
    beforeEach(() => {
        vi.stubGlobal('window', { electron: { hasLocalCoverAsset: vi.fn() } });
    });
    afterEach(() => vi.unstubAllGlobals());

    const lookupOf = (songs: LocalSong[], catalog: LocalLibraryDisplayCatalog, overrides = new Map<string, string>()) => (
        createLocalAlbumCoverLookup({ songs, catalog, overrides, coverAssetUrl: getLocalCoverAssetUrl, size: 1024 })
    );

    it('keeps its own cover even where the album has another one', () => {
        const { songs, catalog } = library();
        const built = buildLocalPlaybackSong(songs[0], {
            ...catalog, albumCoverOf: lookupOf(songs, catalog, new Map([['album:al-1', 'blob:custom-1']])),
        });
        expect(built.album.coverUrl).toBe(getLocalCoverAssetUrl(asset(1), 1024));
        expect(isLocalAlbumCoverFallback(built)).toBe(false);
    });

    it('shows its album\'s custom cover', () => {
        const { songs, catalog } = library();
        const built = buildLocalPlaybackSong(songs[2], {
            ...catalog, albumCoverOf: lookupOf(songs, catalog, new Map([['album:al-2', 'blob:custom-2']])),
        });
        expect(built.album.coverUrl).toBe('blob:custom-2');
        expect(isLocalAlbumCoverFallback(built)).toBe(true);
    });

    it('shows the cover another song of its album has', () => {
        const { songs, catalog } = library();
        const before = structuredClone(songs[1]);
        const built = buildLocalPlaybackSong(songs[1], { ...catalog, albumCoverOf: lookupOf(songs, catalog) });
        expect(built.album.coverUrl).toBe(getLocalCoverAssetUrl(asset(1), 1024));
        expect(built.album.entityId).toBe('al-1');
        expect(isLocalAlbumCoverFallback(built)).toBe(true);
        // 只在显示的歌上补：曲库记录不改。
        expect(songs[1]).toEqual(before);
    });

    it('has no cover where neither it nor its album has one, nor where it has no album', () => {
        const { songs, catalog } = library();
        const albumCoverOf = lookupOf(songs, catalog);
        const [, , otherAlbum, noAlbum] = buildLocalQueue(songs, undefined, { ...catalog, albumCoverOf });
        expect(otherAlbum.album.coverUrl).toBeUndefined();
        expect(isLocalAlbumCoverFallback(otherAlbum)).toBe(false);
        expect(noAlbum.album.coverUrl).toBeUndefined();
    });

    it('is built as before where the catalog carries no album covers', () => {
        const { songs, catalog } = library();
        expect(buildLocalPlaybackSong(songs[1], catalog).album.coverUrl).toBeUndefined();
    });

    it('follows its album\'s cover when it changes, and gives it back once the album has none', () => {
        const { songs, catalog } = library();
        const lent = buildLocalPlaybackSong(songs[2], {
            ...catalog, albumCoverOf: lookupOf(songs, catalog, new Map([['album:al-2', 'blob:first']])),
        });
        const replaced = applyLocalAlbumCoverFallback(lent, {
            ...catalog, albumCoverOf: lookupOf(songs, catalog, new Map([['album:al-2', 'blob:second']])),
        });
        expect(replaced.album.coverUrl).toBe('blob:second');

        const cleared = applyLocalAlbumCoverFallback(replaced, { ...catalog, albumCoverOf: lookupOf(songs, catalog) });
        expect(cleared.album.coverUrl).toBeUndefined();
        expect(isLocalAlbumCoverFallback(cleared)).toBe(false);
        expect(cleared.album.entityId).toBe('al-2');
    });

    it('takes the cover of the album the catalog puts it in now, not of the one it was built with', () => {
        const { songs, catalog } = library();
        const overrides = new Map([['album:al-2', 'blob:custom-2']]);
        const lent = buildLocalPlaybackSong(songs[1], { ...catalog, albumCoverOf: lookupOf(songs, catalog, overrides) });
        expect(lent.album.entityId).toBe('al-1');
        expect(lent.album.coverUrl).toBe(getLocalCoverAssetUrl(asset(1), 1024));

        // Moved to the other album since: the queued song still says al-1, the catalog says al-2.
        const moved = {
            ...catalog,
            assignments: catalog.assignments.map(item => (item.songId === 'noCover' ? assigned('noCover', 'al-2') : item)),
        };
        const patched = applyLocalAlbumCoverFallback(lent, { ...moved, albumCoverOf: lookupOf(songs, moved, overrides) });
        expect(patched.album.coverUrl).toBe('blob:custom-2');
        expect(isLocalAlbumCoverFallback(patched)).toBe(true);
    });

    it('is lent the cover of the album its merged album went into', () => {
        const songs = [song('covered', { localCoverAssetId: asset(5) }), song('bare')];
        const catalog: LocalLibraryDisplayCatalog = {
            entities: [album('al-a'), album('al-merged', 'Album (Deluxe)', { mergedInto: 'al-a' })],
            assignments: [assigned('covered', 'al-a'), assigned('bare', 'al-merged')],
        };
        const built = buildLocalPlaybackSong(songs[1], { ...catalog, albumCoverOf: lookupOf(songs, catalog) });
        expect(built.album.entityId).toBe('al-a');
        expect(built.album.coverUrl).toBe(getLocalCoverAssetUrl(asset(5), 1024));
    });

    it('is lent the list rows\' size in a list, and keeps it when shown again without a size', () => {
        const { songs, catalog } = library();
        const shownCatalog = { ...catalog, albumCoverOf: lookupOf(songs, catalog) };
        const [, row] = buildLocalQueue(songs, undefined, shownCatalog, 512);
        expect(row.album.coverUrl).toBe(getLocalCoverAssetUrl(asset(1), 512));
        expect(applyLocalLibraryEntityDisplay(row, shownCatalog).album.coverUrl).toBe(row.album.coverUrl);
        expect(applyLocalAlbumCoverFallback(row, shownCatalog)).toBe(row);
    });

    it('takes a cover of its own over the lent one once its record has one', () => {
        const { songs, catalog } = library();
        const albumCoverOf = lookupOf(songs, catalog);
        expect(isLocalAlbumCoverFallback(buildLocalPlaybackSong(songs[1], { ...catalog, albumCoverOf }))).toBe(true);
        const withOwn = buildLocalPlaybackSong({ ...songs[1], localCoverAssetId: asset(2) }, { ...catalog, albumCoverOf });
        expect(withOwn.album.coverUrl).toBe(getLocalCoverAssetUrl(asset(2), 1024));
        expect(isLocalAlbumCoverFallback(withOwn)).toBe(false);
    });

    it('leaves songs that are not local alone, and a queue with nothing to change as the same array', () => {
        const { songs, catalog } = library();
        const shownCatalog = { ...catalog, albumCoverOf: lookupOf(songs, catalog) };
        const onlineSong: SongResult = {
            id: 1, name: 'Online', artists: [], album: { id: 1, name: 'Album', entityId: 'al-1' }, durationMs: 1,
        };
        expect(applyLocalAlbumCoverFallback(onlineSong, shownCatalog)).toBe(onlineSong);

        const queue = buildLocalQueue(songs, undefined, shownCatalog);
        expect(applyLocalAlbumCoverFallbackToQueue(queue, shownCatalog)).toBe(queue);
        const bare = buildLocalQueue(songs, undefined, catalog);
        const patched = applyLocalAlbumCoverFallbackToQueue(bare, shownCatalog);
        expect(patched).not.toBe(bare);
        expect(patched.map(item => item.album.coverUrl)).toEqual(queue.map(item => item.album.coverUrl));
        expect((patched[1] as UnifiedSong).albumCoverFallback).toBe(true);
        // Only the song that changed is a new object.
        expect(patched[0]).toBe(bare[0]);
        expect(patched[2]).toBe(bare[2]);
    });
});

describe('the app\'s album cover lookup', () => {
    beforeEach(() => {
        vi.stubGlobal('window', { electron: { hasLocalCoverAsset: vi.fn() } });
    });
    afterEach(async () => {
        await localCollectionCovers.clear('album:al-1');
        vi.unstubAllGlobals();
    });

    const picture = (label: string) => Object.assign(new Blob(['x'], { type: 'image/png' }), { label });

    it('reuses one lookup for the same library, and another song list gets its own', () => {
        const { songs, catalog } = library();
        const first = getLocalAlbumCoverLookup(songs, catalog);
        expect(getLocalAlbumCoverLookup(songs, catalog)).toBe(first);
        expect(withLocalAlbumCovers(catalog, songs).albumCoverOf).toBe(first);
        const other = getLocalAlbumCoverLookup([...songs], catalog);
        expect(other).not.toBe(first);
        // Both stay cached: the one asked for first is not built again.
        expect(getLocalAlbumCoverLookup(songs, catalog)).toBe(first);
    });

    it('builds another lookup once a custom album cover is set or cleared, and that one gives the new cover', async () => {
        const { songs, catalog } = library();
        await localCollectionCovers.hydrate();
        const automatic = getLocalAlbumCoverLookup(songs, catalog);
        expect(automatic('al-1')).toBe(getLocalCoverAssetUrl(asset(1), 1024));

        await localCollectionCovers.set('album:al-1', picture('custom'), 'upload');
        const custom = getLocalAlbumCoverLookup(songs, catalog);
        expect(custom).not.toBe(automatic);
        expect(custom('al-1')).toBe('blob:custom');
        expect(getLocalAlbumCoverLookup(songs, catalog)).toBe(custom);

        await localCollectionCovers.clear('album:al-1');
        const cleared = getLocalAlbumCoverLookup(songs, catalog);
        expect(cleared).not.toBe(custom);
        expect(cleared('al-1')).toBe(getLocalCoverAssetUrl(asset(1), 1024));
    });
});
