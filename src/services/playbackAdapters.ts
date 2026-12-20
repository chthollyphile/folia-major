import { AmllDbPlatform, LocalSong, LyricProviderSource, SongResult, UnifiedSong } from '../types';
import { NavidromeSong } from '../types/navidrome';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '../types/localLibrary';
import { followEntityRedirect, getLocalLibraryIndex, type LocalLibraryIndex } from '../utils/localLibraryIndex';
import { getLocalCoverAssetUrl } from './localCoverAssetUrl';
import { buildLocalSourceRevision, buildNavidromeSourceRevision } from './playbackRecovery/sourceRevision';

export type LocalLibraryDisplayCatalog = {
    entities: LocalLibraryEntity[];
    assignments: LocalLibraryAssignment[];
    /**
     * The cover of a local album (its entity id, redirects followed; `size` the local thumbnail asked for), lent to its
     * songs that have none of their own
     * (library/core/collection/cover/localAlbumCovers.service withLocalAlbumCovers). Absent: the songs' covers stay as they are.
     */
    albumCoverOf?: (albumEntityId: string, size?: number) => string | undefined;
};

export type ResolvedLocalSongMetadata = {
    artists: Array<{ entityId: string; name: string }>;
    album?: { entityId: string; name: string };
};

// Resolves the canonical artist and album display from stable entity assignments only.
export const resolveLocalSongMetadata = (
    songId: string,
    catalog: LocalLibraryDisplayCatalog,
    preparedIndex?: LocalLibraryIndex,
): ResolvedLocalSongMetadata => {
    const index = preparedIndex || getLocalLibraryIndex(catalog.entities, catalog.assignments);
    const assignment = index.assignmentsBySongId.get(songId);
    const artists = assignment?.artistEntityIds.flatMap(entityId => {
        const activeEntityId = followEntityRedirect(entityId, index.entitiesById);
        const entity = activeEntityId ? index.entitiesById.get(activeEntityId) : undefined;
        return entity?.kind === 'artist' ? [{ entityId: entity.id, name: entity.displayName }] : [];
    }) || [];
    const activeAlbumId = assignment?.albumEntityId
        ? followEntityRedirect(assignment.albumEntityId, index.entitiesById)
        : undefined;
    const albumEntity = activeAlbumId ? index.entitiesById.get(activeAlbumId) : undefined;
    return {
        artists,
        album: albumEntity?.kind === 'album'
            ? { entityId: albumEntity.id, name: albumEntity.displayName }
            : undefined,
    };
};

const resolveLocalLibraryDisplayArtists = (
    songId: string,
    catalog?: LocalLibraryDisplayCatalog,
    preparedIndex?: LocalLibraryIndex,
) => {
    if (!catalog) return [];

    const resolved = resolveLocalSongMetadata(songId, catalog, preparedIndex);
    const seenEntityIds = new Set<string>();
    return resolved.artists.flatMap(entity => {
        if (seenEntityIds.has(entity.entityId)) return [];
        seenEntityIds.add(entity.entityId);
        return [{ id: 0, entityId: entity.entityId, name: entity.name }];
    });
};

// Replaces legacy joined artist text with the song's stable local-library artist entities.
export const applyLocalLibraryArtistDisplay = <T extends SongResult>(
    song: T,
    catalog?: LocalLibraryDisplayCatalog,
    preparedIndex?: LocalLibraryIndex,
): T => {
    const songId = (song as UnifiedSong).localRef?.songId;
    if (!songId) return song;

    const artists = resolveLocalLibraryDisplayArtists(songId, catalog, preparedIndex);
    if (artists.length === 0) return song;

    return {
        ...song,
        artists,
    };
};

// Maps a local song's album assignment onto both album fields used by GridView and player surfaces.
const applyLocalLibraryAlbumDisplay = <T extends SongResult>(
    song: T,
    catalog?: LocalLibraryDisplayCatalog,
    preparedIndex?: LocalLibraryIndex,
): T => {
    const songId = (song as UnifiedSong).localRef?.songId;
    if (!songId || !catalog) return song;

    const entity = resolveLocalSongMetadata(songId, catalog, preparedIndex).album;
    if (!entity) return song;

    return {
        ...song,
        album: {
            ...song.album,
            entityId: entity.entityId,
            name: entity.name,
        },
    };
};

/** Whether the song shows its album's cover for want of its own (see applyLocalAlbumCoverFallback). */
export const isLocalAlbumCoverFallback = (song: SongResult | null | undefined): boolean => (
    Boolean((song as UnifiedSong | null | undefined)?.albumCoverFallback)
);

/**
 * A local song with no cover of its own shows the cover of the album the catalog puts it in now (not the album the song
 * object last carried: a song moved to another album since takes that one's), marked as lent so that it is never taken
 * for the song's own: a cover of its own always stands. A lent cover follows the album's (another one, or none any
 * more). `coverSize` is the thumbnail asked for (list rows ask for the small one); left out, a lent cover keeps the size
 * it was lent at. Without the catalog's `albumCoverOf`, or for a song that is not local, the song is returned as it is.
 */
export const applyLocalAlbumCoverFallback = <T extends SongResult>(
    song: T,
    catalog: LocalLibraryDisplayCatalog | undefined,
    preparedIndex?: LocalLibraryIndex,
    coverSize?: number,
): T => {
    const unified = song as T & UnifiedSong;
    const songId = unified.localRef?.songId;
    if (!catalog?.albumCoverOf || !songId) return song;
    const { albumCoverOf } = catalog;
    const lent = unified.albumCoverFallback === true;
    if (!lent && song.album.coverUrl) return song;
    const albumEntityId = resolveLocalSongMetadata(songId, catalog, preparedIndex).album?.entityId;
    const coverAt = (size: number) => (albumEntityId ? albumCoverOf(albumEntityId, size) : undefined);
    let albumCover = coverAt(coverSize ?? QUEUE_COVER_SIZE);
    if (lent && coverSize === undefined && albumCover !== song.album.coverUrl) {
        const listRowCover = coverAt(LIST_ROW_COVER_SIZE);
        if (listRowCover === song.album.coverUrl) albumCover = listRowCover;
    }
    if (albumCover === (lent ? song.album.coverUrl : undefined)) return song;
    if (!albumCover) {
        const { albumCoverFallback: _lent, ...rest } = unified;
        const { coverUrl: _cover, ...album } = song.album;
        return { ...rest, album } as T;
    }
    return {
        ...song,
        album: { ...song.album, coverUrl: albumCover },
        albumCoverFallback: true,
    };
};

/** The queue with the lent album covers brought up to date; the same array when none changed. */
export const applyLocalAlbumCoverFallbackToQueue = <T extends SongResult>(
    queue: T[],
    catalog: LocalLibraryDisplayCatalog | undefined,
): T[] => {
    if (!catalog?.albumCoverOf) return queue;
    const index = getLocalLibraryIndex(catalog.entities, catalog.assignments);
    let next: T[] | null = null;
    for (let position = 0; position < queue.length; position += 1) {
        const patched = applyLocalAlbumCoverFallback(queue[position], catalog, index);
        if (patched === queue[position]) continue;
        next ??= queue.slice();
        next[position] = patched;
    }
    return next ?? queue;
};

// Applies the complete local entity display model used by cards, queues, and CoverTab, and the album cover a song
// without one of its own borrows where the catalog carries album covers. The catalog is indexed once (and kept with its
// arrays, see getLocalLibraryIndex) unless an index is passed.
export const applyLocalLibraryEntityDisplay = <T extends SongResult>(
    song: T,
    catalog?: LocalLibraryDisplayCatalog,
    preparedIndex?: LocalLibraryIndex,
    coverSize?: number,
): T => {
    if (!catalog || !(song as UnifiedSong).localRef?.songId) return song;
    const index = preparedIndex ?? getLocalLibraryIndex(catalog.entities, catalog.assignments);
    return applyLocalAlbumCoverFallback(
        applyLocalLibraryAlbumDisplay(
            applyLocalLibraryArtistDisplay(song, catalog, index),
            catalog,
            index,
        ),
        catalog,
        index,
        coverSize,
    );
};

// Applies a resolved local cover URL to the canonical album field used by song cards.
export const applyLocalSongCoverDisplay = <T extends SongResult>(song: T, coverUrl: string): T => ({
    ...song,
    album: song.album
        ? { ...song.album, coverUrl }
        : { id: 0, name: '', coverUrl },
});

export const getLocalSongId = (localSong: LocalSong): number => {
    // Generate a reliable 52-bit hash from the string ID to avoid parsing long digits and losing precision or colliding.
    // DJB2 style hash into two parts to create a safe integer
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    
    for (let i = 0; i < localSong.id.length; i++) {
        const char = localSong.id.charCodeAt(i);
        h1 ^= char;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= char;
        h2 = Math.imul(h2, 0x10a9055);
    }
    
    // Combine into a 53-bit safe positive integer, then make it negative
    const high = (h1 & 0x1FFFFF) * 0x100000000;
    const low = (h2 >>> 0);
    const combined = high + low;
    return combined === 0 ? -1 : -combined;
};

export function buildUnifiedLocalSong({
    localSong,
    matchedSong,
    coverUrl,
    preferOnlineMetadata,
}: {
    localSong: LocalSong;
    matchedSong: SongResult | null;
    coverUrl: string | null;
    preferOnlineMetadata: boolean;
}): UnifiedSong {
    // 与 selectLocalSongLyricsSource 同一条规则：标记为纯音乐的歌在自动来源下也用在线判定（纯音乐）。
    const useMatchedLyrics =
        localSong.lyricsSource === 'online'
        || (!localSong.lyricsSource && (Boolean(localSong.markedPureMusic) || (!localSong.hasLocalLyrics && !localSong.hasEmbeddedLyrics)));
    const displayTitle = localSong.title;
    // The file's own artists and album: what applyLocalLibraryEntityDisplay shows from the song's assignment (where
    // the field plan put the online values it allows) replaces them. Never the stored online match as a whole.
    const displayArtists = localSong.importedMetadata.artistNames.map(name => ({ id: 0, name }));
    const displayAlbum = localSong.importedMetadata.albumName;

    const unifiedSong: UnifiedSong = {
        id: getLocalSongId(localSong),
        name: displayTitle,
        artists: displayArtists,
        // The cover has to survive an empty album tag: a file with artwork but no album name still
        // needs `album.coverUrl`, which is the only cover channel queue-derived surfaces read.
        album: { id: 0, name: displayAlbum || '', ...(coverUrl ? { coverUrl } : {}) },
        durationMs: localSong.duration,
        isPureMusic: useMatchedLyrics ? localSong.matchedIsPureMusic : false,
        isLocal: true,
        localRef: { songId: localSong.id },
        sourceRef: { kind: 'local', mediaId: localSong.id },
        playbackSourceRevision: buildLocalSourceRevision(localSong),
    };

    if (!matchedSong) {
        return unifiedSong;
    }

    if (coverUrl) {
        if (unifiedSong.album) {
            unifiedSong.album.coverUrl = coverUrl;
        }
    }

    return unifiedSong;
}

// Local covers are served in two thumbnail buckets. Player surfaces render the artwork full-bleed
// and take the large one; list rows ask for the small one so a long list does not decode four times
// the pixels it shows, and so both callers land in the same bucket the preloader warmed.
export const QUEUE_COVER_SIZE = 1024;
export const LIST_ROW_COVER_SIZE = 512;

/**
 * One local song as the player and the queue show it: its record, the catalog's artists and album, and the cover it
 * uses (the online one where it uses that, its own otherwise). Pass the catalog's index when building many songs:
 * indexing the catalog is the costly part.
 */
export function buildLocalPlaybackSong(
    song: LocalSong,
    catalog?: LocalLibraryDisplayCatalog,
    catalogIndex?: LocalLibraryIndex,
    coverSize: number = QUEUE_COVER_SIZE,
): UnifiedSong {
    const localCoverUrl = getLocalCoverAssetUrl(song.localCoverAssetId, coverSize);
    return applyLocalLibraryEntityDisplay(buildUnifiedLocalSong({
        localSong: song,
        matchedSong: null,
        coverUrl: song.useOnlineCover
            ? song.onlineMetadata?.coverUrl || localCoverUrl
            : localCoverUrl,
        preferOnlineMetadata: false,
    }), catalog, catalogIndex, coverSize);
}

export function buildLocalQueue(
    queue: LocalSong[],
    currentSong?: UnifiedSong,
    catalog?: LocalLibraryDisplayCatalog,
    coverSize: number = QUEUE_COVER_SIZE,
): UnifiedSong[] {
    const catalogIndex = catalog
        ? getLocalLibraryIndex(catalog.entities, catalog.assignments)
        : undefined;
    const convertedQueue = queue.map(song => buildLocalPlaybackSong(song, catalog, catalogIndex, coverSize));

    if (!currentSong) {
        return convertedQueue;
    }

    return convertedQueue.map(song => {
        if (song.id === currentSong.id) {
            return applyLocalLibraryEntityDisplay(currentSong, catalog, catalogIndex);
        }
        return song;
    });
}

export function buildUnifiedNavidromeSong(
    navidromeSong: NavidromeSong,
    options?: {
        coverUrl?: string;
        useOnlineMetadata?: boolean;
        matchedArtists?: string;
        matchedAlbumName?: string;
        matchedLyricsSource?: LyricProviderSource;
        matchedLyricsProviderPlatform?: AmllDbPlatform;
    }
): SongResult {
    const displayArtists = (options?.useOnlineMetadata && options.matchedArtists)
        ? [{ id: 0, name: options.matchedArtists }]
        : (navidromeSong.artists || []);
    const displayAlbum = navidromeSong.album || { id: 0, name: '' };
    const displayAlbumWithCover = options?.coverUrl
        ? { ...displayAlbum, coverUrl: options.coverUrl }
        : displayAlbum;

    const unifiedSong = {
        id: navidromeSong.id,
        name: (options?.useOnlineMetadata && options.matchedAlbumName) ? options.matchedAlbumName : navidromeSong.name,
        artists: displayArtists,
        album: displayAlbumWithCover,
        durationMs: navidromeSong.durationMs || 0,
        isPureMusic: navidromeSong.lyricsSource === 'online' ? navidromeSong.matchedIsPureMusic : false,
        isNavidrome: true,
        navidromeData: navidromeSong,
        sourceRef: { kind: 'navidrome', mediaId: navidromeSong.navidromeData.id },
        matchedLyricsSource: options?.matchedLyricsSource,
        matchedLyricsProviderPlatform: options?.matchedLyricsProviderPlatform
    } as SongResult;
    unifiedSong.playbackSourceRevision = buildNavidromeSourceRevision(
        unifiedSong,
        navidromeSong.navidromeData.streamUrl,
    );
    return unifiedSong;
}

export function buildNavidromeQueue(queue: NavidromeSong[], currentSong?: SongResult): SongResult[] {
    const convertedQueue = queue.map(song => buildUnifiedNavidromeSong(song));

    if (!currentSong) {
        return convertedQueue;
    }

    return convertedQueue.map(song => song.id === currentSong.id ? currentSong : song);
}
