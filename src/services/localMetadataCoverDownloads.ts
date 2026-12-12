import { getLocalSongAutoMatchSettings } from '../stores/useLocalLibrarySettingsStore';
import { appDatabase } from './appDatabase';
import { fetchCoverBlob, getLocalSongCoverCacheKey, removeCachedCover, storeLocalSongOnlineCover } from './coverCache';
import { createLocalMetadataCoverLane } from './localMetadataCoverLane';

// src/services/localMetadataCoverDownloads.ts
// The download of the online covers an automatic metadata match switched local songs to, and the one app-wide lane
// (localMetadataCoverLane.ts) both the background fill and the folder batch hand them to once the match is written.

const abortError = () => {
    const error = new Error('Cover download was cancelled');
    error.name = 'AbortError';
    return error;
};

/** Whether the song still shows the online cover at this URL: only then may its cover cache hold that picture. */
const showsOnlineCover = async (songId: string, coverUrl: string): Promise<boolean> => {
    const song = await appDatabase.local_music.get(songId);
    return Boolean(song?.useOnlineCover && song.onlineMetadata?.coverUrl === coverUrl);
};

/**
 * Downloads the online cover a match switched the song to and puts it in the song's cover cache. Nothing is downloaded
 * once the cover switch is off or the song no longer shows that cover (restored, or matched again meanwhile); the
 * download stops with `signal`; the cache is written only while the library still shows that cover, and taken back
 * when a restore, a switch turned off or a cancel landed while it was written. The caller has already dropped the
 * picture cached before. False when the download or the write failed.
 */
export const cacheAutoMatchedCover = async (songId: string, coverUrl: string, signal?: AbortSignal): Promise<boolean> => {
    if (signal?.aborted) throw abortError();
    // Nothing to cache any more: not a failure.
    if (!getLocalSongAutoMatchSettings().autoMatchCover || !(await showsOnlineCover(songId, coverUrl))) return true;
    if (signal?.aborted) throw abortError();
    let coverBlob: Blob;
    try {
        coverBlob = await fetchCoverBlob(coverUrl, signal);
    } catch (error) {
        if (signal?.aborted) throw abortError();
        console.warn('[LocalMusic] Failed to download a matched cover:', error);
        return false;
    }
    if (signal?.aborted) throw abortError();
    if (!(await showsOnlineCover(songId, coverUrl))) return true;
    let stored: boolean;
    try {
        stored = await storeLocalSongOnlineCover(songId, coverBlob);
    } catch (error) {
        console.warn('[LocalMusic] Failed to cache a matched cover:', error);
        stored = false;
    }
    if (signal?.aborted || !(await showsOnlineCover(songId, coverUrl))) {
        await removeCachedCover(getLocalSongCoverCacheKey(songId));
        if (signal?.aborted) throw abortError();
        return true;
    }
    return stored;
};

/** Where every matched cover is downloaded; cancelled with the background fill, a restore or every switch off. */
export const autoMatchedCoverLane = createLocalMetadataCoverLane({ download: cacheAutoMatchedCover });
