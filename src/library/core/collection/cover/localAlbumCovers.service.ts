import type { LocalSong } from '../../../../types';
import { getLocalCoverAssetUrl } from '../../../../services/localCoverAssetUrl';
import { QUEUE_COVER_SIZE, type LocalLibraryDisplayCatalog } from '../../../../services/playbackAdapters';
import { createLocalAlbumCoverLookup, type LocalAlbumCoverOf } from './localAlbumCoverFallback';
import { localCollectionCovers } from './localCollectionCovers.service';

// src/library/core/collection/cover/localAlbumCovers.service.ts
// 本地歌曲借用专辑封面时用的查表函数：取应用里的自定义封面（localCollectionCovers）与本地封面资源的运行时 URL，
// 没给尺寸时按播放器的尺寸。同一份曲库（歌的列表、实体目录、自定义封面都还是同一份）只建一次：起播、重建、队列补封面、
// 列表行都拿同一个函数，不每次取封面都重扫曲库。同时在用的曲库不止一份（应用持有的目录、播放路径读的目录快照、
// 恢复会话时读的歌），各留一个，最近用过的在前。

type CachedLookup = {
    songs: readonly LocalSong[];
    entities: LocalLibraryDisplayCatalog['entities'];
    assignments: LocalLibraryDisplayCatalog['assignments'];
    overrides: ReadonlyMap<string, string>;
    lookup: LocalAlbumCoverOf;
};

const MAX_CACHED_LOOKUPS = 3;
let cached: CachedLookup[] = [];

/** 这份曲库的专辑封面查表（自定义封面默认取此刻的快照）。 */
export const getLocalAlbumCoverLookup = (
    songs: readonly LocalSong[],
    catalog: Pick<LocalLibraryDisplayCatalog, 'entities' | 'assignments'>,
    overrides: ReadonlyMap<string, string> = localCollectionCovers.getSnapshot(),
): LocalAlbumCoverOf => {
    const hit = cached.find(entry => (
        entry.songs === songs
        && entry.entities === catalog.entities
        && entry.assignments === catalog.assignments
        && entry.overrides === overrides
    ));
    if (hit) {
        cached = [hit, ...cached.filter(entry => entry !== hit)];
        return hit.lookup;
    }
    const lookup = createLocalAlbumCoverLookup({
        songs,
        catalog,
        overrides,
        coverAssetUrl: getLocalCoverAssetUrl,
        size: QUEUE_COVER_SIZE,
    });
    cached = [
        { songs, entities: catalog.entities, assignments: catalog.assignments, overrides, lookup },
        ...cached,
    ].slice(0, MAX_CACHED_LOOKUPS);
    return lookup;
};

/** 带上专辑封面的显示目录：用它建出来的本地歌曲，自己没有封面的借用专辑封面（services/playbackAdapters）。 */
export const withLocalAlbumCovers = <C extends LocalLibraryDisplayCatalog>(
    catalog: C,
    songs: readonly LocalSong[],
): C => ({ ...catalog, albumCoverOf: getLocalAlbumCoverLookup(songs, catalog) });
