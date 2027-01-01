import type { LocalSong, SongResult } from '../../../../types';
import { buildLocalPlaybackSong, type LocalLibraryDisplayCatalog } from '../../../../services/playbackAdapters';
import { isLocalPlaybackSong } from '../../../../utils/appPlaybackGuards';
import { buildLocalLibraryIndex, type LocalLibraryIndex } from '../../../../utils/localLibraryIndex';

// src/components/app/playback/start/localSongRebuild.ts
// The shown song and the queue, rebuilt from a fresh read of the library (onRefreshLocalSongs): each local entry from
// its latest record and the catalog. The catalog is indexed once, on the first local entry, for all of them: indexed
// per entry, a queue of a thousand songs over a large library held the main thread for about a second.

/** Rebuilds one entry: a song that is not local as it is, a local one from its record, null once its file left the library. */
export const createLocalSongRebuilder = (
    songs: readonly LocalSong[],
    catalog: LocalLibraryDisplayCatalog,
): ((snapshot: SongResult) => SongResult | null) => {
    const songsById = new Map(songs.map(song => [song.id, song]));
    let catalogIndex: LocalLibraryIndex | undefined;
    return (snapshot) => {
        if (!isLocalPlaybackSong(snapshot)) return snapshot;
        const localSong = songsById.get(snapshot.localRef.songId);
        if (!localSong) return null;
        catalogIndex ??= buildLocalLibraryIndex(catalog.entities, catalog.assignments);
        return buildLocalPlaybackSong(localSong, catalog, catalogIndex);
    };
};
