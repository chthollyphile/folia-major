// src/services/localMusicEvents.ts
// The window events that tell the library views the local songs changed. Their own module so services that write
// local songs (localMusicService.ts, localMetadataFill.ts) can raise them without importing each other.

/** Anything about the local library may have changed: the views read it again in full. */
export const LOCAL_MUSIC_UPDATED_EVENT = 'folia-local-music-updated';

/** Only these songs changed (their records, their assignments): the views swap in their latest records. */
export const LOCAL_SONGS_PATCHED_EVENT = 'folia-local-songs-patched';

export interface LocalSongsPatchedDetail {
    songIds: string[];
}

/**
 * An automatic match was stored for these songs without changing anything shown (it only confirmed it): the views
 * have nothing to swap in, but what a restore would do for the song changed (it would forget the match). Same detail
 * as LOCAL_SONGS_PATCHED_EVENT.
 */
export const LOCAL_SONG_MATCH_STORED_EVENT = 'folia-local-song-match-stored';

/**
 * These songs' automatic lyric search stopped (misses in a row) or was let go again (localLyricSearchStop.ts). Only
 * what names the stop listens (the local tab); the views have nothing to swap in, and a record swapped into an open
 * match window would start its search over. Same detail as LOCAL_SONGS_PATCHED_EVENT.
 */
export const LOCAL_LYRIC_SEARCH_STOP_EVENT = 'folia-local-lyric-search-stop';

export const notifyLocalMusicUpdated = (): void => {
    window.dispatchEvent(new CustomEvent(LOCAL_MUSIC_UPDATED_EVENT));
};

export const notifyLocalSongMatchStored = (songIds: readonly string[]): void => {
    if (songIds.length === 0) return;
    window.dispatchEvent(new CustomEvent<LocalSongsPatchedDetail>(LOCAL_SONG_MATCH_STORED_EVENT, { detail: { songIds: [...songIds] } }));
};

export const notifyLocalSongsPatched = (songIds: readonly string[]): void => {
    if (songIds.length === 0) return;
    window.dispatchEvent(new CustomEvent<LocalSongsPatchedDetail>(LOCAL_SONGS_PATCHED_EVENT, { detail: { songIds: [...songIds] } }));
};

export const notifyLocalLyricSearchStopChanged = (songIds: readonly string[]): void => {
    if (songIds.length === 0) return;
    window.dispatchEvent(new CustomEvent<LocalSongsPatchedDetail>(LOCAL_LYRIC_SEARCH_STOP_EVENT, { detail: { songIds: [...songIds] } }));
};
