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

export const notifyLocalMusicUpdated = (): void => {
    window.dispatchEvent(new CustomEvent(LOCAL_MUSIC_UPDATED_EVENT));
};

export const notifyLocalSongsPatched = (songIds: readonly string[]): void => {
    if (songIds.length === 0) return;
    window.dispatchEvent(new CustomEvent<LocalSongsPatchedDetail>(LOCAL_SONGS_PATCHED_EVENT, { detail: { songIds: [...songIds] } }));
};
