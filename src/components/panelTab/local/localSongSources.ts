import type { ActiveLocalLyricsSource, LocalLyricsPriority, LocalSong } from '../../../types';
import type { LocalLibraryAssignment } from '../../../types/localLibrary';
import { getImportedAlbumName, getImportedArtistNames } from '../../../utils/localLibraryNames';
import { selectLocalSongLyricsSource } from '../../../utils/lyrics/localSongLyrics';
import {
    hasLocalCoverForPlan,
    isManualAssignmentOrigin,
    type LocalSongFieldPlan,
    type LocalSongFieldSource,
} from '../../../utils/localSongFieldPlan';

// src/components/panelTab/local/localSongSources.ts
// Where each thing the local tab names comes from, for the song as it is shown now: the title, artists, album and cover
// in the field plan's words (utils/localSongFieldPlan.ts: manual, the file, an online fill, the file name, nothing),
// and the lyrics in use. The fields are read from what was written (the title's origin, the assignment's origins, the
// cover switch), not planned again from the switches: a value an older loose match filled stays shown until the plan
// replaces it, and the tab says what is on screen. With no assignment yet the file's artists and album are shown
// (services/localSongShownMetadata.ts), and so they are named here.
// An online lyric is told manual or automatic by hasManualLyricSelection, which says the last lyric choice was made by
// hand, not that this lyric was. Three cases are named wrong, and that is accepted: a song set by hand to its own lyric
// file and then switched back to its automatically matched online lyric in the panel reads "matched by hand"; a song
// whose lyric was picked by hand and then replaced by the "Auto-match best lyrics" command still reads "matched by
// hand", as that command leaves the flag set; and a record from before the flag existed whose online lyric was picked
// by hand reads "auto-matched".

export type ShownFieldAssignment = Pick<LocalLibraryAssignment, 'artistOrigin' | 'albumOrigin'>;

const titleSource = (song: LocalSong): LocalSongFieldSource => {
    if (song.titleOrigin === 'manual-match') return 'manual';
    if (song.titleOrigin === 'auto-match') return 'online';
    return song.importedMetadata.titleSource === 'embedded' ? 'import' : 'filename';
};

const artistsSource = (song: LocalSong, assignment: ShownFieldAssignment | undefined): LocalSongFieldSource => {
    if (isManualAssignmentOrigin(assignment?.artistOrigin)) return 'manual';
    if (assignment?.artistOrigin === 'auto-match') return 'online';
    const hasImported = getImportedArtistNames(song).length > 0;
    if (!hasImported) return 'empty';
    // A record scanned before artistSource existed reads its names as tags, as the field plan does.
    return song.importedMetadata.artistSource === 'filename' ? 'filename' : 'import';
};

const albumSource = (song: LocalSong, assignment: ShownFieldAssignment | undefined): LocalSongFieldSource => {
    if (isManualAssignmentOrigin(assignment?.albumOrigin)) return 'manual';
    if (assignment?.albumOrigin === 'auto-match') return 'online';
    return getImportedAlbumName(song) ? 'import' : 'empty';
};

const coverSource = (song: LocalSong): LocalSongFieldSource => {
    const matchMode = song.onlineMetadata?.matchMode;
    // The player shows the online cover when the switch says so and there is one (playbackAdapters.ts).
    if (song.useOnlineCover && song.onlineMetadata?.coverUrl) {
        // Picked in the match dialog, or shown since before the v8 migration: the field plan keeps both as manual.
        return matchMode === 'manual' || matchMode === 'legacy' ? 'manual' : 'online';
    }
    // The file's own cover kept in the match window is a choice made by hand. "Don't use online data" forgets the
    // stored match and sets the song to the file's own tags (noAutoMatch), so its cover reads as the file's, as its
    // title, artists and album do; records it wrote before it forgot the match still hold matchMode 'manual' next to
    // noAutoMatch, and read the same.
    if (hasLocalCoverForPlan(song)) return matchMode === 'manual' && !song.noAutoMatch ? 'manual' : 'import';
    return 'empty';
};

/** Where the shown title, artists, album and cover of a local song come from. */
export const resolveShownLocalSongFieldSources = (
    song: LocalSong,
    assignment: ShownFieldAssignment | undefined,
): LocalSongFieldPlan => ({
    title: titleSource(song),
    artists: artistsSource(song, assignment),
    album: albumSource(song, assignment),
    cover: coverSource(song),
});

/**
 * Where the lyrics in use come from: a lyric file beside the song ('file'), one the listener imported in the panel
 * ('upload'), the file's own tags ('embedded'), an online lyric matched automatically ('online') or picked by hand
 * ('manual'), an instrumental mark ('pure-music'), a mod that supplied lyrics after the load ended with none ('mod'),
 * or nothing: none found and the automatic search stopped after misses in a row ('stopped',
 * services/localLyricSearchStop.ts), or simply none.
 */
export type LocalLyricOrigin = 'file' | 'upload' | 'embedded' | 'online' | 'manual' | 'pure-music' | 'mod' | 'stopped' | 'none';

/** The lyric sources a local song has, in the order the tab offers them. */
export const listLocalLyricSources = (song: LocalSong): ActiveLocalLyricsSource[] => [
    ...(song.hasLocalLyrics ? ['local' as const] : []),
    ...(song.hasEmbeddedLyrics ? ['embedded' as const] : []),
    ...((song.matchedLyrics?.lines.length ?? 0) > 0 ? ['online' as const] : []),
];

/**
 * Where the lyrics of the song come from, given the source the player loaded (null before it has, or when it found
 * none). Without one, the player's own choice (selectLocalSongLyricsSource) is asked: before loading it names the source
 * that will be used, and when a source the song is set to has gone it names none, as the player then shows none.
 * `suppliedByMod`: the lyrics on screen are what a mod supplied once the load had ended with none
 * (hostExtensionHooks.isSuppliedForNoLyrics). They can come after the load, and the source the player loaded (none, or
 * an online one without lines) does not say so. `searchStopped`: the song's automatic lyric search is stopped for what
 * it would search now (localLyricsMatch.isLocalSongLyricSearchStopped); it names a song with no lyrics.
 */
export const resolveLocalLyricOrigin = (
    song: LocalSong,
    active: ActiveLocalLyricsSource | null,
    priority: LocalLyricsPriority,
    suppliedByMod = false,
    searchStopped = false,
): LocalLyricOrigin => {
    if (suppliedByMod) return 'mod';
    const none: LocalLyricOrigin = searchStopped ? 'stopped' : 'none';
    const inUse = active ?? selectLocalSongLyricsSource(song, priority);
    if (inUse === 'local') return song.localLyricsOrigin === 'upload' ? 'upload' : 'file';
    if (inUse === 'embedded') return 'embedded';
    if (inUse === 'online') {
        if ((song.matchedLyrics?.lines.length ?? 0) > 0) return song.hasManualLyricSelection ? 'manual' : 'online';
        // The online source without lines: the song was marked, or found online, to be instrumental.
        return song.markedPureMusic || song.matchedIsPureMusic ? 'pure-music' : none;
    }
    return song.markedPureMusic ? 'pure-music' : none;
};
