import type { LocalSong } from '../../../../types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '../../../../types/localLibrary';
import { followEntityRedirect } from '../../../../utils/localLibraryIndex';
import type { LocalCoverAssetUrlResolver } from '../../home/localHomeModel';
import { localCollectionCoverKey } from './localCollectionCover';

// src/library/core/collection/cover/localAlbumCoverFallback.ts
// 本地歌曲自己没有封面时借用的那张专辑封面：设了自定义封面就是它；否则是专辑里最近加入、播放器里有封面可显示的
// 那首歌显示的封面（播放器的规则：用在线封面的歌是在线封面，没有就是本地封面；其余只看本地 / 内嵌封面，关掉了的
// 在线封面不算——那张图这首歌自己都不显示，不能借给别人）。专辑卡片的自动封面（首页 getLocalCoverUrl）规则更宽，
// 关掉了的在线封面也算，这里不沿用它。专辑按曲库实体认（跟随合并重定向），同名不同歌手的专辑是两个实体，互不借用；
// 没有专辑实体的歌（「未知专辑」）和文件夹、歌单都不借。只是显示时补上的，不写回歌曲文件和曲库记录；往歌曲上放的
// 那一步在 services/playbackAdapters 的 applyLocalAlbumCoverFallback。

/** 专辑实体 id（跟随重定向之后的）→ 这张专辑的封面（本地封面按 size 取缩略图）；没有封面时为 undefined。 */
export type LocalAlbumCoverOf = (albumEntityId: string, size?: number) => string | undefined;

export type LocalAlbumCoverCatalog = {
    entities: readonly LocalLibraryEntity[];
    assignments: readonly LocalLibraryAssignment[];
};

/** 这首歌在播放器里显示的封面（同 services/playbackAdapters 的 buildLocalPlaybackSong）；没有时为 undefined。 */
export const getShownLocalSongCoverUrl = (
    song: LocalSong,
    coverAssetUrl: LocalCoverAssetUrlResolver,
    size?: number,
): string | undefined => {
    const localCoverUrl = coverAssetUrl(song.localCoverAssetId, size) || undefined;
    return song.useOnlineCover ? song.onlineMetadata?.coverUrl || localCoverUrl : localCoverUrl;
};

/**
 * 一份曲库（歌、实体目录、自定义封面）对应的查表函数。按专辑分组只在第一次查自动封面时做一遍（一万首的曲库也只扫一次），
 * 每张专辑挑中的那首歌查过就记住（各尺寸共用）；自定义封面直接按键取，不用分组。
 */
export const createLocalAlbumCoverLookup = ({
    songs,
    catalog,
    overrides,
    coverAssetUrl,
    size: defaultSize,
}: {
    songs: readonly LocalSong[];
    catalog: LocalAlbumCoverCatalog;
    /** 本地集合的自定义封面（键 → URL，localCollectionCovers 的快照）。 */
    overrides: ReadonlyMap<string, string>;
    coverAssetUrl: LocalCoverAssetUrlResolver;
    /** 没给尺寸时本地封面资源的缩略图尺寸。 */
    size: number;
}): LocalAlbumCoverOf => {
    let songsByAlbum: Map<string, LocalSong[]> | null = null;
    const preferredSongs = new Map<string, LocalSong | undefined>();

    // 按 catalog.assignments 的顺序分组，与首页专辑分组同序：最近加入的歌并列时挑中的是同一首。
    const groupSongsByAlbum = () => {
        const songsById = new Map(songs.map(song => [song.id, song]));
        const entitiesById = new Map(catalog.entities.map(entity => [entity.id, entity]));
        const groups = new Map<string, LocalSong[]>();
        catalog.assignments.forEach(assignment => {
            if (!assignment.albumEntityId) return;
            const song = songsById.get(assignment.songId);
            const albumEntityId = song ? followEntityRedirect(assignment.albumEntityId, entitiesById) : undefined;
            if (!song || !albumEntityId) return;
            const group = groups.get(albumEntityId);
            if (group) group.push(song);
            else groups.set(albumEntityId, [song]);
        });
        return groups;
    };

    // 最近加入、有封面可显示的那首（加入时间相同的按分组顺序取前面的）。
    const preferredSongOf = (albumEntityId: string) => {
        if (preferredSongs.has(albumEntityId)) return preferredSongs.get(albumEntityId);
        songsByAlbum ??= groupSongsByAlbum();
        let preferred: LocalSong | undefined;
        (songsByAlbum.get(albumEntityId) ?? []).forEach(song => {
            if (preferred && (song.addedAt || 0) <= (preferred.addedAt || 0)) return;
            if (getShownLocalSongCoverUrl(song, coverAssetUrl)) preferred = song;
        });
        preferredSongs.set(albumEntityId, preferred);
        return preferred;
    };

    return (albumEntityId, size = defaultSize) => {
        const key = localCollectionCoverKey({ type: 'album', id: albumEntityId, entityId: albumEntityId });
        const override = key ? overrides.get(key) : undefined;
        if (override) return override;
        const preferred = preferredSongOf(albumEntityId);
        return preferred ? getShownLocalSongCoverUrl(preferred, coverAssetUrl, size) : undefined;
    };
};
