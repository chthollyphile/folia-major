import type { LocalSong, SongResult } from '../../../../types';
import { getLocalSongCoverCacheKey } from '../../../../services/coverCache';
import { buildLocalQueue, isLocalAlbumCoverFallback, type LocalLibraryDisplayCatalog } from '../../../../services/playbackAdapters';
import { usePlaybackStore } from '../../../../stores/usePlaybackStore';
import {
    getPlaybackSongKey,
    isLocalPlaybackSong,
    replacePlaybackSongWhereQueued,
} from '../../../../utils/appPlaybackGuards';
import { askedSongKeyRef } from '../currentSong';

// src/components/app/playback/start/refreshShownLocalSong.ts
// The playing local song's record may have changed while it plays (the match window, a restore to the file's metadata,
// the background fill say so with LOCAL_SONGS_PATCHED_EVENT; a library-wide change such as a switch turned off only
// with LOCAL_MUSIC_UPDATED_EVENT): what the player shows of it follows, without playing it again. Only this song is
// read (its record and the catalog) and rebuilt, in place and where the queue holds it, and only written where the
// rebuild differs; the rest of the library and of the queue is not touched.
// Its cover is picked again, as a play picks it, only when the source it comes from (the online cover where the song
// uses it, its own otherwise) differs from the one the shown cover was picked from, which the controller keeps: the
// player shows the cover it cached over the song's own, and setting it for every change would flash it and work out the
// theme colours again. Nothing is written once another song was asked for, nor by a refresh a later one overtook.
// The model of the orders these can come in: test/formal/shownLocalSongRefresh.model.test.ts.

export type ShownLocalSongRefreshDeps = {
    readSong: (songId: string) => Promise<LocalSong | undefined>;
    readCatalog: () => Promise<LocalLibraryDisplayCatalog>;
    /** The per-song cover cache: what is stored under the key, or the picture fetched and stored. */
    loadCover: (cacheKey: string, coverUrl: string) => Promise<string | null>;
    /**
     * The source the cover shown for this song was picked from (null: it has none); undefined when not known (the
     * cover was set by something else), which counts as changed.
     */
    shownCoverSource: (songKey: string) => string | null | undefined;
    /** Shows this cover for the song and remembers the source it was picked from (the controller's managed cover). */
    showCover: (songKey: string, coverUrl: string | null, source: string | null) => void;
    /**
     * The shown song's lyrics follow its instrumental mark where the rebuild flipped it (the controller's step, which
     * onRefreshLocalSongs takes too). It asks `isLatest` again before it writes.
     */
    followPureMusicMark: (shownBefore: SongResult, rebuilt: SongResult, record: LocalSong, isLatest: () => boolean) => Promise<void>;
};

/** The latest refresh begun: an earlier one still on its way writes nothing more (another song's is stopped by the ask). */
let latestRefresh = 0;

const isBlobObjectUrl = (url: string | null): url is string => Boolean(url?.startsWith('blob:'));

/** Built from the same record and catalog, the rebuilt song is plain data: equal content means nothing to write. */
const sameContent = (left: SongResult, right: SongResult): boolean => JSON.stringify(left) === JSON.stringify(right);

/**
 * Refreshes the shown song if it is a local one among `songIds` ('shown': whichever local song is shown). Returns
 * whether it did (to the end: false when another song was asked for on the way, a later refresh began, or its record
 * is gone).
 */
export const refreshShownLocalSong = async (
    songIds: readonly string[] | 'shown',
    deps: ShownLocalSongRefreshDeps,
): Promise<boolean> => {
    const shownBefore = usePlaybackStore.getState().currentSong;
    if (!isLocalPlaybackSong(shownBefore)) return false;
    const songId = shownBefore.localRef.songId;
    if (songIds !== 'shown' && !songIds.includes(songId)) return false;
    const songKey = getPlaybackSongKey(shownBefore);
    const refresh = ++latestRefresh;
    const isLatestRefresh = () => {
        const now = usePlaybackStore.getState().currentSong;
        return latestRefresh === refresh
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
    setCurrentSong(previous => (
        previous && getPlaybackSongKey(previous) === songKey && !sameContent(previous, rebuilt) ? rebuilt : previous
    ));
    setPlayQueue(previous => (
        previous.some(song => getPlaybackSongKey(song) === songKey && !sameContent(song, rebuilt))
            ? replacePlaybackSongWhereQueued(previous, rebuilt) ?? previous
            : previous
    ));

    const [coverDone] = await Promise.all([
        showPickedCover(songKey, record, rebuilt, deps, isLatestRefresh),
        deps.followPureMusicMark(shownBefore, rebuilt, record, isLatestRefresh),
    ]);
    return coverDone && isLatestRefresh();
};

/**
 * Picks the cover again where its source changed (the rebuilt song's album cover is the source a play picks: the online
 * cover where the song uses it, its own otherwise). False when it was overtaken on the way.
 */
const showPickedCover = async (
    songKey: string,
    record: LocalSong,
    rebuilt: SongResult,
    deps: ShownLocalSongRefreshDeps,
    isLatestRefresh: () => boolean,
): Promise<boolean> => {
    // A cover lent by the song's album is shown as the song is (album.coverUrl), not cached as the song's own.
    const source = isLocalAlbumCoverFallback(rebuilt) ? null : rebuilt.album.coverUrl ?? null;
    if (deps.shownCoverSource(songKey) === source) return true;
    const onlineCoverUrl = record.useOnlineCover ? record.onlineMetadata?.coverUrl : undefined;
    // The song's own cover (or none) is served by the app as it is, as a play shows it.
    if (!onlineCoverUrl || onlineCoverUrl !== source) {
        deps.showCover(songKey, source, source);
        return true;
    }
    const loaded = await deps.loadCover(getLocalSongCoverCacheKey(record.id), onlineCoverUrl);
    if (!isLatestRefresh()) {
        // Not shown, so nothing would ever let go of a picture made for it here.
        if (isBlobObjectUrl(loaded)) URL.revokeObjectURL(loaded);
        return false;
    }
    deps.showCover(songKey, loaded ?? onlineCoverUrl, source);
    return true;
};
