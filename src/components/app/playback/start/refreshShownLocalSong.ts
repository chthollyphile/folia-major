import type { LocalSong } from '../../../../types';
import { getLocalSongCoverCacheKey } from '../../../../services/coverCache';
import { getLocalCoverAssetUrl } from '../../../../services/localCoverAssetUrl';
import { usePlaybackStore } from '../../../../stores/usePlaybackStore';
import { getPlaybackSongKey, isLocalPlaybackSong } from '../../../../utils/appPlaybackGuards';
import { askedSongKeyRef } from '../currentSong';

// src/components/app/playback/start/refreshShownLocalSong.ts
// The playing local song's record changed while it plays (the match window, a restore to the file's metadata, the
// background fill; all say so with LOCAL_SONGS_PATCHED_EVENT): what the player shows of it follows, without playing
// it again. Its title, artists and album come with the library reload, which rebuilds the shown song from the latest
// record; its cover is picked again here as a play picks it, since the player shows the cover it cached over the
// song's own. Nothing is written once another song was asked for.

export type ShownLocalSongRefreshDeps = {
    /** Reads the library again and rebuilds the shown song and the queue from it (onRefreshLocalSongs). */
    reloadLibrary: () => Promise<void>;
    readSong: (songId: string) => Promise<LocalSong | undefined>;
    /** The per-song cover cache: what is stored under the key, or the picture fetched and stored. */
    loadCover: (cacheKey: string, coverUrl: string) => Promise<string | null>;
    /** Sets the cover the player shows (the controller's managed cached cover). */
    showCover: (coverUrl: string | null) => void;
};

/**
 * Refreshes the shown song if it is one of these local songs. Returns whether it did (to the end: false when another
 * song was asked for on the way).
 */
export const refreshShownLocalSong = async (
    songIds: readonly string[],
    deps: ShownLocalSongRefreshDeps,
): Promise<boolean> => {
    const shown = usePlaybackStore.getState().currentSong;
    if (!isLocalPlaybackSong(shown) || !songIds.includes(shown.localRef.songId)) return false;
    const songId = shown.localRef.songId;
    const songKey = getPlaybackSongKey(shown);
    const isStillShown = () => {
        const now = usePlaybackStore.getState().currentSong;
        return askedSongKeyRef.current === songKey && now !== null && getPlaybackSongKey(now) === songKey;
    };

    await deps.reloadLibrary();
    if (!isStillShown()) return false;
    const record = await deps.readSong(songId);
    if (!record || !isStillShown()) return false;

    // As a play picks it (resolveLocalMetadataUI): the online cover where the song uses it, its own otherwise.
    const onlineCoverUrl = record.useOnlineCover ? record.onlineMetadata?.coverUrl : undefined;
    if (!onlineCoverUrl) {
        deps.showCover(getLocalCoverAssetUrl(record.localCoverAssetId, 1024));
        return true;
    }
    const loaded = await deps.loadCover(getLocalSongCoverCacheKey(songId), onlineCoverUrl);
    if (!isStillShown()) return false;
    deps.showCover(loaded ?? onlineCoverUrl);
    return true;
};
