// @vitest-environment jsdom
// 这套用例讲的是 Windows 桌面版转控 Spotify 窗口，系统由这里钉住，不跟着跑测试的机器走。
import '../helpers/spotifyClientPlatform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceSong } from '@folia/folium';
import type { SongResult } from '@/types';
import { toHostSong } from '@/mods/folium/registries/sourceDtos';
import type { ExternalPlaybackTraits } from '@/types/onlineMusic';

// test/unit/onlineMusic/externalWayChanged.test.ts
// The way a source plays changes under a song that is already sounding: the listener switches it to the
// standard way, signs out, or the source is turned off. The renderer's external session, its poll and
// its hold on the media keys are this route's, and none of it is the source's any more. Left standing,
// every poll came back "unsupported" and the listener was told the song had failed while it had not;
// here the session is given up quietly instead.

const request = vi.hoisted(() => vi.fn(async (operation: string): Promise<unknown> => (
    operation === 'client_play' ? 'loaded' : { available: true }
)));
const errors = vi.hoisted(() => ({
    spotifyError: (code: string, message: string, reason?: string) => {
        const error = Object.assign(new Error(message), { code });
        if (reason) Object.defineProperty(error, 'cause', { value: { reason }, enumerable: false });
        return error;
    },
    spotifyCodeOf: (error: unknown) => (error instanceof Error && typeof (error as unknown as { code?: unknown }).code === 'string'
        ? { code: String((error as unknown as { code: unknown }).code), message: error.message } : null),
    spotifyReasonOf: (error: unknown) => {
        const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
        return typeof cause === 'object' && cause !== null && typeof (cause as { reason?: unknown }).reason === 'string'
            ? String((cause as { reason: unknown }).reason) : null;
    },
}));
vi.mock('../../../sources/spotify/client/spotifyTransport', () => ({
    requestSpotify: request,
    getSpotifyTransportAvailability: () => ({ configured: true }),
    ...errors,
}));

/** Whether the source still declares the song as one that plays in a player of its own. */
let playsExternally = true;

const omniMock = vi.hoisted(() => ({
    canPlayExternally: vi.fn(() => true),
    canPlaySong: vi.fn(() => true),
    prepareExternalPlaybackQueue: vi.fn(async () => {}),
    playSongExternally: vi.fn<(song?: SongResult, startSec?: number, options?: unknown) => Promise<void>>(async () => {}),
    pauseExternalPlayback: vi.fn(async () => {}),
    resumeExternalPlayback: vi.fn(async () => {}),
    seekExternalPlayback: vi.fn(async () => {}),
    setExternalPlaybackVolume: vi.fn(async () => {}),
    setExternalPlaybackRepeatOne: vi.fn(async () => {}),
    setExternalTrackRepeat: vi.fn(async () => undefined),
    getExternalPlaybackStatus: vi.fn(async () => {
        if (!playsExternally) {
            // The provider is gone from this capability: omni's own answer for a route nobody declares.
            const error = Object.assign(new Error('externalPlayback is not supported by spotify'), { code: 'unsupported' });
            throw error;
        }
        return { mediaId: 'a'.repeat(22), isPlaying: true, positionMs: 1000, durationMs: 200000, ended: false } as never;
    }),
    isExternalPlaybackStatusForSong: vi.fn((song: FoliumSourceSong, status: { mediaId: string }) => (
        status.mediaId !== '' && status.mediaId === String((song as unknown as { sourceRef?: { mediaId?: unknown } }).sourceRef?.mediaId ?? '')
    )),
    adoptExternalPlayback: vi.fn(() => {}),
    externalPlaybackTraits: vi.fn((): ExternalPlaybackTraits => ({
        capturesSystemAudio: true,
        startsWithoutWaiting: true,
        backsOffStatusPolls: true,
        holdsMediaKeysWhilePlaying: true,
        seekLimitMs: 8000,
        loopsTrackNatively: true,
        followsPlayerChanges: true,
    })),
}));

vi.mock('@/services/onlineMusic/omni', () => ({ omni: omniMock }));

const engine = await import('@/services/onlineMusic/externalPlayback');
const registry = await import('@/services/onlineMusic/providerRegistry');
const { toSourceSong } = await import('@/mods/folium/registries/sourceDtos');
const { spotifySongOf } = await import('../../../sources/spotify/client/spotifyNormalize');
const { resetSpotifyClientPlayback, spotifyClientPlayback } = await import('../../../sources/spotify/client/spotifyClientPlayback');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { PlayerState } = await import('@/types');
const { useAudioSettingsStore } = await import('@/stores/useAudioSettingsStore');

const id = (letter: string) => letter.repeat(22);
const songOf = (letter: string): FoliumSourceSong => spotifySongOf({
    __typename: 'Track', uri: `spotify:track:${id(letter)}`, name: `Song ${letter}`,
    artists: { items: [{ uri: `spotify:artist:${id('r')}`, profile: { name: 'Artist' } }] },
    albumOfTrack: { uri: `spotify:album:${id('m')}`, name: 'Album', coverArt: { sources: [] } },
    duration: { totalMilliseconds: 200000 },
} as never)!;

describe('the way a source plays changes under a song that is already sounding', () => {
    beforeEach(async () => {
        vi.useFakeTimers();
        playsExternally = true;
        omniMock.canPlayExternally.mockImplementation(() => playsExternally);
        request.mockReset();
        request.mockImplementation(async (operation: string) => (operation === 'client_play' ? 'loaded' : { available: true }));
        resetSpotifyClientPlayback();
        engine.installExternalPlayback();
        engine.stopExternalPlayback('test reset');
        omniMock.pauseExternalPlayback.mockClear();
        omniMock.playSongExternally.mockReset();
        omniMock.playSongExternally.mockImplementation(async (song = toHostSong('spotify', songOf('a')), startSec = 0, options?: unknown) => {
            await spotifyClientPlayback.playWith!(toSourceSong(song), startSec, options as never);
        });
        useAudioSettingsStore.setState({ volume: 1, isMuted: false, loopMode: 'all' });
        const a = toHostSong('spotify', songOf('a'));
        usePlaybackStore.setState({
            playbackRoute: 'web', audioSrc: null, playerState: PlayerState.PLAYING, duration: 200,
            currentSong: a, playQueue: [a], isFmMode: false,
        });
        const start = engine.startExternalPlayback(a, 10);
        engine.announceExternalPlayback();
        await start.seeded;
        await vi.advanceTimersByTimeAsync(600);
        expect(engine.getExternalSong()?.name).toBe('Song a');
    });

    afterEach(() => {
        engine.stopExternalPlayback('test end');
        usePlaybackStore.setState({ playbackRoute: 'web', audioSrc: null, playerState: PlayerState.IDLE, playQueue: [] });
        resetSpotifyClientPlayback();
        vi.useRealTimers();
    });

    it('gives the session up, with no failure of the song said, and lets the media keys go', async () => {
        const failures: unknown[] = [];
        const unsubscribe = engine.subscribeExternalPlayback(event => {
            if (event.type === 'failure') failures.push(event.error);
        });

        // The source stops playing this song in a player of its own: the standard way, or a sign-out
        // that took the capability with it.
        playsExternally = false;
        registry.registerOnlineMusicProvider({ id: 'spotify', capabilities: {} } as never);
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();

        // Nothing of the route is left: no session, no poll to answer unsupported, and the song kept.
        expect(engine.getExternalSong()).toBeNull();
        expect(usePlaybackStore.getState().playbackRoute).toBe('web');
        expect(failures).toEqual([]);
        expect(usePlaybackStore.getState().currentSong?.name).toBe('Song a');
    });
});
