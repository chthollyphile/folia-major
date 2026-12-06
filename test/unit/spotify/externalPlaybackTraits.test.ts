// @builtin-sources
import { afterEach, describe, expect, it } from 'vitest';
import { answerSpotifyRequests, hostSpotifySong, lazySpotifyProvider } from '../helpers/spotifySource';

// test/unit/spotify/externalPlaybackTraits.test.ts — what the Spotify source declares about how its external player
// plays (playback.external@1.traits, sources/spotify/client/spotifyExternalPlayback.ts): a real spectrum that needs
// the machine's own sound, a start the interface does not wait on, spaced-out status polls, the keys held while a
// song of Folia's sounds, and how long a move of the player may take. omni.externalPlaybackTraits reads them and
// answers false, with no limit, for anything a source left out.

const { omni } = await import('@/services/onlineMusic/omni');
const { spotifyClientPlayback } = await import('../../../sources/spotify/client/spotifyClientPlayback');
const { spotifySoloistPlayback } = await import('../../../sources/spotify/client/spotifySoloistPlayback');

// The main entry the source asks: every way it can play is offered, and this test picks one.
const { request } = answerSpotifyRequests();
request.mockImplementation(async (operation: string) => (
    operation === 'playback_mode' ? { mode: 'soloist', soloist: true, client: true } : null
));

// The source is registered by the setup files (test/unit/helpers/builtinSources.ts) through the adapter, so what the
// host reads of it is the adapter's own assembly.
const spotifyProvider = lazySpotifyProvider;
const providerSong = () => spotifyProvider().id;

/** The host's song of this source, as the app keeps it: the adapter's own assembly is what omni reads. */
const song = () => hostSpotifySong({
    __typename: 'Track',
    uri: 'spotify:track:' + 'a'.repeat(22),
    name: 'Song',
    artists: { items: [{ uri: 'spotify:artist:' + 'r'.repeat(22), profile: { name: 'Artist' } }] },
    albumOfTrack: { uri: 'spotify:album:' + 'm'.repeat(22), name: 'Album', coverArt: { sources: [] } },
    duration: { totalMilliseconds: 200000 },
});

const NONE = {
    capturesSystemAudio: false,
    startsWithoutWaiting: false,
    backsOffStatusPolls: false,
    holdsMediaKeysWhilePlaying: false,
    seekLimitMs: null,
    loopsTrackNatively: false,
    followsPlayerChanges: false,
};

const pickWay = async (mode: 'soloist' | 'client') => {
    request.mockImplementation(async (operation: string) => (
        operation === 'playback_mode' ? { mode, soloist: true, client: true } : null
    ));
    const { setSpotifyPlaybackMode } = await import('../../../sources/spotify/client/spotifySoloistPlayback');
    // The provider is read once, so the source is registered and its own way of playing is the one the pick sets.
    void providerSong();
    await setSpotifyPlaybackMode(mode);
};

afterEach(() => {
    request.mockReset();
});

describe('what the source declares', () => {
    it('the official app declares all of them, and the eight seconds its every call is given', () => {
        expect(spotifyClientPlayback.traits).toMatchObject({
            capturesSystemAudio: true,
            startsWithoutWaiting: true,
            backsOffStatusPolls: true,
            holdsMediaKeysWhilePlaying: true,
            seekLimitMs: 8000,
            // Repeat one is the app's own repeat of the track: it sounds the song again itself.
            loopsTrackNatively: true,
            followsPlayerChanges: true,
        });
    });

    it('Soloist declares nothing of its own: the pick adds the machine\'s own sound for both ways', async () => {
        // Soloist declares no traits at all: both ways sound the song outside the app, and the pick says so.
        expect(spotifySoloistPlayback.traits).toBeUndefined();
        await pickWay('soloist');
        expect(omni.externalPlaybackTraits(song())).toEqual({ ...NONE, capturesSystemAudio: true });
    });

    it('the official app\'s answers are the pick\'s while it is the way Spotify plays', async () => {
        await pickWay('client');
        expect(omni.externalPlaybackTraits(song())).toEqual({ ...NONE, ...spotifyClientPlayback.traits, seekLimitMs: 8000 });
    });

    it('a source that declares nothing answers false everywhere and no limit', async () => {
        await pickWay('soloist');
        // Apple Music's own player declares nothing of them; the host reads that as false everywhere.
        const other = { ...song(), sourceRef: { kind: 'online' as const, providerId: 'appleMusic', mediaId: 'x', providerData: {} } };
        expect(omni.externalPlaybackTraits(other)).toEqual(NONE);
    });
});
