import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import type { SongResult } from '../../types';

// src/services/analysis/playingTrackSource.ts
// The address the player is playing now, and the song it was set for: so what reads a playing track's
// bytes for analysis (beatFx/beatFxSource.ts `readTrackBytes`: the beats, the drum hits, 雾笺's voice,
// 分轨调音台) can read the very file the element plays, rather than only what the prefetcher was handed
// - whose 20-minute expiry is a guess at the provider's, and stays old while the element goes on
// playing the address it has (a song on single loop, say).
//
// An address is paired with the song that is current at the moment `audioSrc` changes, and the pair
// is dropped as soon as the current song changes without the address changing. Most paths show the
// song first and set its address after (usePlaybackQueueController.ts clears it to null in between),
// but not all: cancelling an automix blend (App.tsx) sets the outgoing song's address back while the
// incoming song is still current, and shows the outgoing song only on the next line. Paired at the
// address change alone, that would hand the incoming song the outgoing one's file, and its beats would
// be stored under the wrong key. Dropped here, both songs fall back to the other ways of reading
// (the prefetch entry, the media cache). Both writes happen in one synchronous run, so nothing that
// awaits can see the wrong pair in between.
//
// A pair is only ever known from a change seen here: what was current before this module was first
// imported (at startup, before anything plays) is not trusted.

interface Pair { songKey: string; src: string }

let pair: Pair | null = null;

const songKeyOf = (song: SongResult | null): string | null => (song ? getPlaybackSongKey(song) : null);

usePlaybackStore.subscribe((state, previous) => {
    // Most writes are other fields (the lyric line, the gain): nothing to do for them.
    if (state.currentSong === previous.currentSong && state.audioSrc === previous.audioSrc) return;
    const songKey = songKeyOf(state.currentSong);
    // The same song re-shown (its gain or lyrics state filled in) keeps its pair; another song does not.
    if (songKey !== songKeyOf(previous.currentSong)) pair = null;
    if (state.audioSrc !== previous.audioSrc) pair = state.audioSrc && songKey ? { songKey, src: state.audioSrc } : null;
});

/** The address the player is playing for `song` now, when it is known to be that song's; null otherwise. */
export const playingSourceOf = (song: SongResult): string | null => {
    if (!pair || pair.songKey !== getPlaybackSongKey(song)) return null;
    // The store moves on before this module hears of it only within one synchronous run; checked anyway.
    return usePlaybackStore.getState().audioSrc === pair.src ? pair.src : null;
};

/** Forgets the pair; for tests. */
export const resetPlayingSourceForTests = (): void => {
    pair = null;
};
