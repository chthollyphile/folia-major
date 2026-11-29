import type {
    FoliumSourceExternalPlayback, FoliumSourceExternalStatus, FoliumSourceExternalTraits, FoliumSourceSong,
    FoliumSourceTrackRepeatAnswer,
} from '@folia/folium';
import { spotifyClientPlayback } from './spotifyClientPlayback';
import { readSpotifyPlaybackMode, setSpotifyPlaybackMode, spotifyPlaybackMode, spotifySoloistPlayback } from './spotifySoloistPlayback';

// sources/spotify/client/spotifyExternalPlayback.ts
// Spotify's external player is one of two programs, by the way Spotify plays (spotifySoloistPlayback.ts keeps
// which): Soloist, or Spotify's own desktop app. Every call goes to the one that is on at that moment. The standard
// way has no external player at all: the source's route is `audio` then, and nothing here is called.

const current = (): FoliumSourceExternalPlayback => (spotifyPlaybackMode() === 'client' ? spotifyClientPlayback : spotifySoloistPlayback);

export const spotifyExternalPlayback: FoliumSourceExternalPlayback = {
    // Spotify's own app is not started again by an advance of Folia's own; Soloist's failures are reported.
    stopsAutoAdvanceWhenUnreachable: () => spotifyPlaybackMode() === 'client',
    // The way back out: an app that is not installed, or a build whose player Folia no longer finds, is played by
    // Folia itself instead (the standard way). The other program is left as it is.
    async useStandardPlayback() {
        await setSpotifyPlaybackMode('standard');
    },
    isUnreachableFailure: error => (current().isUnreachableFailure?.(error) ?? false),
    // Both programs sound the song outside every page of the app, so both take the machine's own sound for a real
    // spectrum; the rest are the official app's alone. Read from whichever way is on, so the answers follow a change
    // of it.
    get traits(): FoliumSourceExternalTraits {
        const player = current();
        const own = player.traits ?? {};
        return {
            capturesSystemAudio: true,
            startsWithoutWaiting: own.startsWithoutWaiting === true,
            backsOffStatusPolls: own.backsOffStatusPolls === true,
            holdsMediaKeysWhilePlaying: own.holdsMediaKeysWhilePlaying === true,
            // Only the official app gives its calls a limit to declare; Soloist declares none, so this answers
            // nothing while that is the way Spotify plays.
            seekLimitMs: own.seekLimitMs,
            // Only the way that runs Spotify's own app has a repeat of the track of its own; Soloist is steered by
            // Folia alone, as every other player is.
            loopsTrackNatively: own.loopsTrackNatively === true,
            // The listener uses Spotify's own window by hand; Soloist is steered from here alone, so a change made
            // in it is not one to follow.
            followsPlayerChanges: own.followsPlayerChanges === true,
        };
    },
    canPlay: song => current().canPlay?.(song) ?? true,
    isPrepared: song => current().isPrepared?.(song) ?? false,
    async prepareNext(song, upcoming, options) {
        await current().prepareNext?.(song, upcoming, options);
    },
    play: (song, startSec, options) => current().play(song, startSec, options),
    adopt: song => current().adopt?.(song),
    pause: () => current().pause(),
    resume: () => current().resume(),
    seek: seconds => current().seek(seconds),
    // Soloist's own single repeat, which Folia's repeat one is handed to while that is the way Spotify plays.
    // Spotify's own app repeats the track through `setTrackRepeat` below instead, so this answers nothing there: the
    // route would otherwise take the app's repeat for the one the hifi way sets and leave Folia's own replay out of
    // the song that goes round.
    get setRepeatOne() {
        const player = current();
        return player.setRepeatOne ? player.setRepeatOne.bind(player) : undefined;
    },
    setVolume: volume => current().setVolume?.(volume) ?? Promise.resolve(),
    // Only the way that runs Spotify's own app can be running a track Folia is not: Soloist's player is steered by
    // Folia alone, so it answers nothing here.
    runningPositionMs: async song => (await current().runningPositionMs?.(song)) ?? null,
    // The app left running by an earlier run, which this run may have found no port for yet: its own read brings the
    // one search for that port. Soloist is steered by Folia alone and answers nothing.
    runningStatus: song => current().runningStatus?.(song) ?? Promise.resolve(null),
    // The same read for the player rather than for a song of Folia's: the listener may be playing something there
    // while the screen shows a song of another kind. Soloist is steered by Folia alone, so only Spotify's own app
    // answers anything here.
    runningTrack: () => current().runningTrack?.() ?? Promise.resolve(null),
    getStatus: song => current().getStatus(song),
    isStatusForSong: (song: FoliumSourceSong, status: FoliumSourceExternalStatus) => current().isStatusForSong(song, status),
    // Only the official app answers a repeat write: Soloist's own single repeat is the `setRepeatOne` above.
    setTrackRepeat: (on: boolean): Promise<FoliumSourceTrackRepeatAnswer | undefined> => current().setTrackRepeat?.(on) ?? Promise.resolve(undefined),
    // Only Spotify's own app has to be running before a song can sound in it; Soloist is started by the setup
    // checklist, not by the wake-up setting.
    async warmUp() {
        // The way Spotify plays may not be read yet this early in the run.
        await readSpotifyPlaybackMode();
        if (spotifyPlaybackMode() === 'client') await spotifyClientPlayback.warmUp?.();
    },
};
