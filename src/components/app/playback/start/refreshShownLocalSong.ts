import type { LocalSong, SongResult } from '../../../../types';
import { getLocalSongCoverCacheKey } from '../../../../services/coverCache';
import { getLocalCoverAssetUrl } from '../../../../services/localCoverAssetUrl';
import { buildLocalQueue, type LocalLibraryDisplayCatalog } from '../../../../services/playbackAdapters';
import { usePlaybackStore } from '../../../../stores/usePlaybackStore';
import {
    getPlaybackSongKey,
    isLocalPlaybackSong,
    replacePlaybackSongWhereQueued,
} from '../../../../utils/appPlaybackGuards';
import { askedSongKeyRef } from '../currentSong';

// src/components/app/playback/start/refreshShownLocalSong.ts
// The playing local song's record changed while it plays (the match window, a restore to the file's metadata, the
// background fill; all say so with LOCAL_SONGS_PATCHED_EVENT): what the player shows of it follows, without playing it
// again. Only this song is read (its record and the catalog) and rebuilt, in place and where the queue holds it; the
// rest of the library and of the queue is not touched (the library views follow LOCAL_MUSIC_UPDATED_EVENT themselves).
// Its cover is picked again, as a play picks it, only when what decides it changed: the player shows the cover it
// cached over the song's own, and setting it for every patch would flash it and work out the theme colours again.
// Nothing is written once another song was asked for, nor by a refresh of this song that a later one overtook.

export type ShownLocalSongRefreshDeps = {
    readSong: (songId: string) => Promise<LocalSong | undefined>;
    readCatalog: () => Promise<LocalLibraryDisplayCatalog>;
    /** The per-song cover cache: what is stored under the key, or the picture fetched and stored. */
    loadCover: (cacheKey: string, coverUrl: string) => Promise<string | null>;
    /** Sets the cover the player shows (the controller's managed cached cover). */
    showCover: (coverUrl: string | null) => void;
    /**
     * The shown song's lyrics follow its instrumental mark where the rebuild flipped it (the controller's step, which
     * onRefreshLocalSongs takes too). It checks on its own that the song is still shown before it writes.
     */
    followPureMusicMark: (shownBefore: SongResult, rebuilt: SongResult, record: LocalSong) => Promise<void>;
};

/** The latest refresh begun for each song: an earlier one still on its way writes nothing more. */
const latestRefreshBySong = new Map<string, number>();
let refreshesBegun = 0;
/**
 * Songs whose cover a refresh began to pick and did not show (a later refresh overtook it). The shown song already
 * carries the new cover address then, so the later refresh, finding nothing changed, has to pick it all the same.
 */
const unfinishedCoverPicks = new Set<string>();

const isBlobObjectUrl = (url: string | null): url is string => Boolean(url?.startsWith('blob:'));

/**
 * Refreshes the shown song if it is one of these local songs. Returns whether it did (to the end: false when another
 * song was asked for on the way, a later refresh of it began, or its record is gone).
 */
export const refreshShownLocalSong = async (
    songIds: readonly string[],
    deps: ShownLocalSongRefreshDeps,
): Promise<boolean> => {
    const shownBefore = usePlaybackStore.getState().currentSong;
    if (!isLocalPlaybackSong(shownBefore) || !songIds.includes(shownBefore.localRef.songId)) return false;
    const songId = shownBefore.localRef.songId;
    const songKey = getPlaybackSongKey(shownBefore);
    const refresh = ++refreshesBegun;
    latestRefreshBySong.set(songId, refresh);
    const isLatestRefresh = () => {
        const now = usePlaybackStore.getState().currentSong;
        return latestRefreshBySong.get(songId) === refresh
            && askedSongKeyRef.current === songKey
            && now !== null
            && getPlaybackSongKey(now) === songKey;
    };

    const [record, catalog] = await Promise.all([deps.readSong(songId), deps.readCatalog()]);
    // A record gone from the library is the library's to handle: its removal reloads the library and the queue.
    if (!record || !isLatestRefresh()) return false;
    const rebuilt = buildLocalQueue([record], undefined, catalog)[0];
    const { setCurrentSong, setPlayQueue } = usePlaybackStore.getState();
    // The same song patched where it is, not another song shown.
    setCurrentSong(previous => (previous && getPlaybackSongKey(previous) === songKey ? rebuilt : previous));
    setPlayQueue(previous => replacePlaybackSongWhereQueued(previous, rebuilt) ?? previous);

    const [coverDone] = await Promise.all([
        showPickedCover(record, shownBefore, rebuilt, deps, isLatestRefresh),
        deps.followPureMusicMark(shownBefore, rebuilt, record),
    ]);
    return coverDone && isLatestRefresh();
};

/**
 * Picks the cover again where the one the song's record asks for changed (the rebuilt song's album cover is the one a
 * play picks: the online cover where the song uses it, its own otherwise). False when it was overtaken on the way.
 */
const showPickedCover = async (
    record: LocalSong,
    shownBefore: SongResult,
    rebuilt: SongResult,
    deps: ShownLocalSongRefreshDeps,
    isLatestRefresh: () => boolean,
): Promise<boolean> => {
    const coverChanged = (rebuilt.album.coverUrl ?? null) !== (shownBefore.album.coverUrl ?? null);
    if (!coverChanged && !unfinishedCoverPicks.has(record.id)) return true;
    const onlineCoverUrl = record.useOnlineCover ? record.onlineMetadata?.coverUrl : undefined;
    if (!onlineCoverUrl) {
        unfinishedCoverPicks.delete(record.id);
        deps.showCover(getLocalCoverAssetUrl(record.localCoverAssetId, 1024));
        return true;
    }
    unfinishedCoverPicks.add(record.id);
    const loaded = await deps.loadCover(getLocalSongCoverCacheKey(record.id), onlineCoverUrl);
    if (!isLatestRefresh()) {
        // Not shown, so nothing would ever let go of a picture made for it here.
        if (isBlobObjectUrl(loaded)) URL.revokeObjectURL(loaded);
        return false;
    }
    unfinishedCoverPicks.delete(record.id);
    deps.showCover(loaded ?? onlineCoverUrl);
    return true;
};
