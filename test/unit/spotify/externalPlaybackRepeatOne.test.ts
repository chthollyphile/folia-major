// @builtin-sources
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerSpotifyRequests, hostSpotifySong, lazySpotifyProvider } from '../helpers/spotifySource';

// test/unit/spotify/externalPlaybackRepeatOne.test.ts — repeat one handed to the program that plays, when that
// program has a single repeat of its own (src/services/onlineMusic/externalPlayback.ts, `syncExternalRepeatOne`,
// and omni.setExternalPlaybackRepeatOne). Soloist has one (sources/spotify/client/spotifySoloistPlayback.ts, its
// own `soloist_repeat`); Spotify's own app has the other one instead (`loopsTrackNatively` and `setTrackRepeat`),
// and the two must never reach the same program: the pick answers `setRepeatOne` while Soloist plays and nothing
// while the app does.

const request = answerSpotifyRequests();
const requestSpotify = request.request;

const { omni } = await import('@/services/onlineMusic/omni');
const { spotifyExternalPlayback } = await import('../../../sources/spotify/client/spotifyExternalPlayback');
const { spotifySoloistPlayback } = await import('../../../sources/spotify/client/spotifySoloistPlayback');
const { spotifyClientPlayback } = await import('../../../sources/spotify/client/spotifyClientPlayback');

const spotifyProvider = lazySpotifyProvider;

/** The host's song of this source, as the app keeps it: the adapter's own assembly is what omni reads. */
const spotifySong = () => hostSpotifySong({
    __typename: 'Track',
    uri: 'spotify:track:' + 'a'.repeat(22),
    name: 'Song',
    artists: { items: [{ uri: 'spotify:artist:' + 'r'.repeat(22), profile: { name: 'Artist' } }] },
    albumOfTrack: { uri: 'spotify:album:' + 'm'.repeat(22), name: 'Album', coverArt: { sources: [] } },
    duration: { totalMilliseconds: 200000 },
});

const pickWay = async (mode: 'soloist' | 'client') => {
    requestSpotify.mockImplementation(async (operation: string) => (
        operation === 'playback_mode' ? { mode, soloist: true, client: true } : null
    ));
    void spotifyProvider().id;
    const { setSpotifyPlaybackMode } = await import('../../../sources/spotify/client/spotifySoloistPlayback');
    await setSpotifyPlaybackMode(mode);
    requestSpotify.mockClear();
};

afterEach(() => {
    vi.restoreAllMocks();
    requestSpotify.mockReset();
});

describe("repeat one as Soloist's own single repeat", () => {
    it("is there while Soloist plays, and is Soloist's call the pick hands it to", async () => {
        await pickWay('soloist');
        const soloist = vi.spyOn(spotifySoloistPlayback, 'setRepeatOne');
        expect(typeof spotifyExternalPlayback.setRepeatOne).toBe('function');
        await spotifyExternalPlayback.setRepeatOne?.(true);
        expect(soloist).toHaveBeenCalledTimes(1);
        expect(soloist).toHaveBeenCalledWith(true);
        expect(requestSpotify).toHaveBeenCalledWith('soloist_repeat', { enabled: true });
    });

    it("is not there while Spotify's own app plays, which repeats a track its own other way", async () => {
        await pickWay('client');
        // The pick answers no `setRepeatOne` then: the app's own repeat is reached by `setTrackRepeat`.
        expect(spotifyExternalPlayback.setRepeatOne).toBeUndefined();
        expect(spotifyClientPlayback.traits?.loopsTrackNatively).toBe(true);
    });
});

describe('omni.setExternalPlaybackRepeatOne', () => {
    it('hands the repeat to Soloist while that is the program that plays', async () => {
        await pickWay('soloist');
        await omni.setExternalPlaybackRepeatOne(spotifySong(), true);
        expect(requestSpotify).toHaveBeenCalledWith('soloist_repeat', { enabled: true });
        requestSpotify.mockClear();
        await omni.setExternalPlaybackRepeatOne(spotifySong(), false);
        expect(requestSpotify).toHaveBeenCalledWith('soloist_repeat', { enabled: false });
    });

    it("asks nothing while Spotify's own app plays: its repeat is reached by setTrackRepeat alone", async () => {
        await pickWay('client');
        await omni.setExternalPlaybackRepeatOne(spotifySong(), true);
        expect(requestSpotify).not.toHaveBeenCalled();
    });
});
