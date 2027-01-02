import { useEffect } from 'react';
import type { LocalSong } from '../../../types';
import {
    applyLocalAlbumCoverFallback,
    applyLocalAlbumCoverFallbackToQueue,
    type LocalLibraryDisplayCatalog,
} from '../../../services/playbackAdapters';
import { getLocalLibraryCatalogSnapshot } from '../../../services/localLibraryEntityRepository';
import { withLocalAlbumCovers } from '../../../library/core/collection/cover/localAlbumCovers.service';
import { localCollectionCovers } from '../../../library/core/collection/cover/localCollectionCovers.service';
import { setCurrentSong, setPlayQueue, usePlaybackStore } from '../../../stores/usePlaybackStore';

// src/components/app/playback/useLocalAlbumCoverSync.ts
// Keeps the album cover lent to local songs without one of their own (services/playbackAdapters
// applyLocalAlbumCoverFallback, #1507) up to date where the player holds them: the shown song and the queue.
// A play and a restore build their songs with the cover already lent; this covers what is not built that way
// (a queue handed over from a collection page) and every later change of the album's cover: one set or cleared
// on the album page (whose old picture's blob URL is revoked at once), a song of the album gaining or losing its
// cover, moved to another album, a library read again. The custom covers are read before the first patch, so a
// song is not lent the automatic cover first and the custom one right after.
//
// It writes the song and the queue after a wait (the catalog read) without a play token, and that is on purpose:
// every write here is a function patch of what the store holds when it lands, and it only changes a lent cover
// (album.coverUrl with albumCoverFallback) of the songs it finds there, by their own album. A song asked for in the
// meantime is not replaced by an older one, nor is a queue written over: whatever is current is patched as it is.
// That is why this file stays out of the stale-after-await check (Dedicatus D311, PLAYBACK_PATH_FILES): keep every
// write in it such a patch; a write of anything else belongs to the playback paths and their tokens.
//
// Cost: a change of the shown song patches only that song; the queue is gone over only when another queue is
// written, and a queue in which no cover changes is left the same array (no write, no wake-up of subscribers).

type PatchScope = { song: boolean; queue: boolean };

const patchShownSong = (catalog: LocalLibraryDisplayCatalog) => {
    const { currentSong } = usePlaybackStore.getState();
    if (!currentSong || applyLocalAlbumCoverFallback(currentSong, catalog) === currentSong) return;
    setCurrentSong(previous => (previous ? applyLocalAlbumCoverFallback(previous, catalog) : previous));
};

const patchQueue = (catalog: LocalLibraryDisplayCatalog) => {
    const { playQueue } = usePlaybackStore.getState();
    if (applyLocalAlbumCoverFallbackToQueue(playQueue, catalog) === playQueue) return;
    setPlayQueue(previous => applyLocalAlbumCoverFallbackToQueue(previous, catalog));
};

export const useLocalAlbumCoverSync = (localSongs: readonly LocalSong[]): void => {
    useEffect(() => {
        // The library is not read yet: lending nothing now would take back covers a restore lent.
        if (localSongs.length === 0) return undefined;
        let disposed = false;
        let unsubscribeCovers: (() => void) | null = null;
        let unsubscribePlayback: (() => void) | null = null;
        const patch = (scope: PatchScope) => {
            void getLocalLibraryCatalogSnapshot().then(snapshot => {
                if (disposed) return;
                const catalog = withLocalAlbumCovers(snapshot, localSongs);
                if (scope.song) patchShownSong(catalog);
                if (scope.queue) patchQueue(catalog);
            }).catch((error: unknown) => {
                console.warn('[LocalAlbumCover] Failed to read the library catalog for album covers:', error);
            });
        };
        void localCollectionCovers.hydrate().then(() => {
            if (disposed) return;
            patch({ song: true, queue: true });
            // A custom album cover set, replaced or cleared reaches the player at once (the lookup reads the
            // same snapshot).
            unsubscribeCovers = localCollectionCovers.subscribe(() => patch({ song: true, queue: true }));
            // Another song shown, or another queue written: those songs may want a cover lent. A patch that
            // changes nothing writes nothing, so it does not come round again.
            unsubscribePlayback = usePlaybackStore.subscribe((state, previous) => {
                const song = state.currentSong !== previous.currentSong;
                const queue = state.playQueue !== previous.playQueue;
                if (song || queue) patch({ song, queue });
            });
        });
        return () => {
            disposed = true;
            unsubscribeCovers?.();
            unsubscribePlayback?.();
        };
    }, [localSongs]);
};
