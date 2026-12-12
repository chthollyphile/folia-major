import type { LocalSong } from '../../../../types';
import { hasLocalSongCover } from '../../../../utils/localSongCover';
import { hasAutomaticAmllLyricsWithoutDetails } from '../../../../utils/lyrics/localSongMatchContext';

// src/components/app/playback/start/localSongCoverMatch.ts
// Whether playing or prewarming a local song runs the automatic match again for its cover.

// The songs whose automatic match this run of the app already tried for a cover and left with AMLL DB lyrics and no
// online details. Matching them again would search AMLL DB and the platforms on every play: they wait for the next
// run (a platform that timed out or was not registered yet may answer then). Kept in memory only, by song id.
const triedThisRun = new Set<string>();

/** Whether the song is matched again for a cover: it has none of its own or online, and was not tried this run already. */
export const needsLocalSongCoverMatch = (song: LocalSong): boolean => (
    !hasLocalSongCover(song)
    && !song.onlineMetadata?.coverUrl
    && !(triedThisRun.has(song.id) && hasAutomaticAmllLyricsWithoutDetails(song))
);

/** Notes a song the automatic match has just run for, as it was left: one still without online details is not run again this run. */
export const noteLocalSongCoverMatchRun = (song: LocalSong): void => {
    if (hasAutomaticAmllLyricsWithoutDetails(song)) triedThisRun.add(song.id);
};
