import type { SongResult } from '../../../../types';
import { isLocalPlaybackSong, isStagePlaybackSong } from '../../../../utils/appPlaybackGuards';

// src/components/app/playback/start/lyricMatchAvailability.ts
// Which songs have a lyric match window. The library playback controller opens it on this answer, the player panel's
// "match lyrics" buttons go through that opening, and the command palette offers the window on the same answer.

/**
 * A local song's window is filled from its library record: without the record there is no window to draw. Any other
 * kind of song has one.
 */
export const hasLyricMatchWindowFor = (
    song: SongResult,
    hasLocalRecord: (song: SongResult) => boolean,
): boolean => !isLocalPlaybackSong(song) || hasLocalRecord(song);

/** Whether the window can be opened for this song: there is one, and the song is not a stage song, which has none. */
export const canOpenLyricMatchFor = (
    song: SongResult | null,
    hasLocalRecord: (song: SongResult) => boolean,
): song is SongResult => (
    song !== null && !isStagePlaybackSong(song) && hasLyricMatchWindowFor(song, hasLocalRecord)
);
