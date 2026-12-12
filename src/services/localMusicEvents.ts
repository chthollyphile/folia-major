// src/services/localMusicEvents.ts
// The window event that tells the library views the local songs changed. Its own module so services that write local
// songs (localMusicService.ts, localMetadataFill.ts) can raise it without importing each other.

export const LOCAL_MUSIC_UPDATED_EVENT = 'folia-local-music-updated';

export const notifyLocalMusicUpdated = (): void => {
    window.dispatchEvent(new CustomEvent(LOCAL_MUSIC_UPDATED_EVENT));
};
