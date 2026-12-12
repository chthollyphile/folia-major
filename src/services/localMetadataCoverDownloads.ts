import { getLocalSongAutoMatchSettings } from '../stores/useLocalLibrarySettingsStore';
import { appDatabase } from './appDatabase';
import { fetchCoverBlob, getLocalSongCoverCacheKey, removeCachedCover, storeLocalSongOnlineCover } from './coverCache';
import { createLocalMetadataCoverLane } from './localMetadataCoverLane';

// src/services/localMetadataCoverDownloads.ts
// The download of the online covers an automatic metadata match switched local songs to, and the one app-wide lane
// (localMetadataCoverLane.ts) both the background fill and the folder batch hand them to once the match is written.

/**
 * A cover host that neither answers nor fails would hold a slot of the lane for good (fetch has no time limit of its
 * own), and with it the searches waiting for room behind the lane. A picture of a few hundred kB comes in well within
 * this even on a slow line; one that does not counts as a failed download.
 */
export const COVER_DOWNLOAD_TIMEOUT_MS = 20_000;

const abortError = () => {
    const error = new Error('Cover download was cancelled');
    error.name = 'AbortError';
    return error;
};

/**
 * fetchCoverBlob that also gives up after COVER_DOWNLOAD_TIMEOUT_MS. The download's signal follows `signal` for good,
 * so what is handed on with the picture still tells whether the download was let go: the listener goes with the first
 * abort (`once`), or at the time limit, when there is nothing left to follow. Written out rather than AbortSignal.any,
 * which Safari has only since 17.4; a plain timer rather than AbortSignal.timeout, so that tests can move the clock.
 */
const fetchCoverWithTimeout = async (coverUrl: string, signal?: AbortSignal): Promise<Blob> => {
    const controller = new AbortController();
    const follow = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', follow, { once: true });
    const timer = setTimeout(() => {
        signal?.removeEventListener('abort', follow);
        controller.abort();
    }, COVER_DOWNLOAD_TIMEOUT_MS);
    try {
        return await fetchCoverBlob(coverUrl, controller.signal);
    } finally {
        clearTimeout(timer);
    }
};

/** Whether the song still shows the online cover at this URL: only then may its cover cache hold that picture. */
const showsOnlineCover = async (songId: string, coverUrl: string): Promise<boolean> => {
    const song = await appDatabase.local_music.get(songId);
    return Boolean(song?.useOnlineCover && song.onlineMetadata?.coverUrl === coverUrl);
};

/**
 * Downloads the online cover a match switched the song to and puts it in the song's cover cache. Nothing is downloaded
 * once the cover switch is off or the song no longer shows that cover (restored, or matched again meanwhile); the
 * download stops with `signal`, or after COVER_DOWNLOAD_TIMEOUT_MS (a failure); the cache is written only while the
 * library still shows that cover, and taken back when a restore, a switch turned off or a cancel landed while it was
 * written. The caller has already dropped the picture cached before. False when the download or the write failed.
 */
export const cacheAutoMatchedCover = async (songId: string, coverUrl: string, signal?: AbortSignal): Promise<boolean> => {
    if (signal?.aborted) throw abortError();
    // Nothing to cache any more: not a failure.
    if (!getLocalSongAutoMatchSettings().autoMatchCover || !(await showsOnlineCover(songId, coverUrl))) return true;
    if (signal?.aborted) throw abortError();
    let coverBlob: Blob;
    try {
        coverBlob = await fetchCoverWithTimeout(coverUrl, signal);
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

/** Where every matched cover is downloaded, by the background fill (owner 'background') and the folder batches. */
export const autoMatchedCoverLane = createLocalMetadataCoverLane({ download: cacheAutoMatchedCover });

/** The owner of the background fill's requests in autoMatchedCoverLane. */
export const BACKGROUND_COVER_OWNER = 'background';

/**
 * Lets go of these songs' cover downloads, whoever asked, and waits until none of them is still running: for a write
 * that changes their cover, so that a download in the middle of writing the cache cannot take the new picture back out.
 */
export const releaseAutoMatchedCovers = async (songIds: readonly string[]): Promise<void> => {
    autoMatchedCoverLane.drop(songIds);
    await Promise.all(songIds.map(songId => autoMatchedCoverLane.whenSettled(songId)));
};

// A hot reload brings a new lane: the old one stops its downloads, so they write nothing behind the new one's back.
if (import.meta.hot) {
    import.meta.hot.dispose(() => autoMatchedCoverLane.cancel());
}
