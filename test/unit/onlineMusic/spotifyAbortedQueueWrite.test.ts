// @vitest-environment jsdom
// 这套用例讲的是 Windows 桌面版转控 Spotify 窗口，系统由这里钉住，不跟着跑测试的机器走。
import '../helpers/spotifyClientPlatform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceSong } from '@folia/folium';
import type { SongResult } from '@/types';
import { toHostSong } from '@/mods/folium/registries/sourceDtos';
import type { ExternalPlaybackTraits } from '@/types/onlineMusic';

// test/unit/onlineMusic/spotifyAbortedQueueWrite.test.ts
// A write of the songs behind the song playing, dropped by the app because a newer play took its page
// while the write was in flight. None of those songs is in the app's queue, so the write was no
// preparation at all: the route gives up the key it remembers the prepared list by, and the next
// trigger writes that same list again. Read as prepared, the songs behind this one were never written
// for the rest of the song - the app went on to whatever it held instead of Folia's next song.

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

const omniMock = vi.hoisted(() => ({
    canPlayExternally: vi.fn(() => true),
    canPlaySong: vi.fn(() => true),
    // The route hands its songs, which are the host's own: the source is given the Folium 2 songs the
    // adapter makes of them, and its answer (the write the app dropped) is the route's to read.
    prepareExternalPlaybackQueue: vi.fn<(song?: SongResult, upcoming?: SongResult[]) => Promise<void>>(async () => undefined),
    playSongExternally: vi.fn<(song?: SongResult, startSec?: number, options?: unknown) => Promise<void>>(async () => {}),
    pauseExternalPlayback: vi.fn(async () => {}),
    resumeExternalPlayback: vi.fn(async () => {}),
    seekExternalPlayback: vi.fn(async () => {}),
    setExternalPlaybackVolume: vi.fn(async () => {}),
    setExternalPlaybackRepeatOne: vi.fn(async () => {}),
    setExternalTrackRepeat: vi.fn(async () => undefined),
    getExternalPlaybackStatus: vi.fn(async () => ({ mediaId: '', isPlaying: false, positionMs: 0, durationMs: 0, ended: false }) as never),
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
const { toSourceSong } = await import('@/mods/folium/registries/sourceDtos');
const { spotifySongOf } = await import('../../../sources/spotify/client/spotifyNormalize');
const { resetSpotifyClientPlayback, spotifyClientPlayback, statusOfClient } = await import('../../../sources/spotify/client/spotifyClientPlayback');
type SpotifyWireClientStatus = Parameters<typeof statusOfClient>[0];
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

const wire = (mediaId: string, extra: Record<string, unknown> = {}): SpotifyWireClientStatus => ({
    id: mediaId, ad: false, isPaused: false, isBuffering: false, positionMs: 1000, durationMs: 200000, ...extra,
} as SpotifyWireClientStatus);

describe('a queue write the app dropped', () => {
    beforeEach(async () => {
        vi.useFakeTimers();
        request.mockReset();
        request.mockImplementation(async (operation: string) => {
            if (operation === 'client_play') return 'loaded';
            if (operation === 'client_queue') return { aborted: true };
            return { available: true };
        });
        resetSpotifyClientPlayback();
        engine.installExternalPlayback();
        engine.stopExternalPlayback('test reset');
        omniMock.prepareExternalPlaybackQueue.mockClear();
        omniMock.getExternalPlaybackStatus.mockReset();
        // Two playing answers with the position moving: the route has what it needs to prepare the
        // songs that follow (see isExternalPlaybackReadyForPrefetch).
        let positionMs = 10_000;
        omniMock.getExternalPlaybackStatus.mockImplementation(async () => {
            positionMs += 1000;
            return statusOfClient(wire(id('a'), { positionMs })) as never;
        });
        omniMock.playSongExternally.mockReset();
        omniMock.playSongExternally.mockImplementation(async (song = toHostSong('spotify', songOf('a')), startSec = 0, options?: unknown) => {
            await spotifyClientPlayback.playWith!(toSourceSong(song), startSec, options as never);
        });
        omniMock.prepareExternalPlaybackQueue.mockImplementation(async (song?: SongResult, upcoming?: SongResult[]) => (
            spotifyClientPlayback.prepareNext!(toSourceSong(song!), (upcoming ?? []).map(toSourceSong))
        ));
        useAudioSettingsStore.setState({ volume: 1, isMuted: false, loopMode: 'all' });
        const a = toHostSong('spotify', songOf('a'));
        const b = toHostSong('spotify', songOf('b'));
        const c = toHostSong('spotify', songOf('c'));
        usePlaybackStore.setState({
            playbackRoute: 'web', audioSrc: null, playerState: PlayerState.PLAYING, duration: 200,
            currentSong: a, playQueue: [a, b, c], isFmMode: false,
        });
        const start = engine.startExternalPlayback(a, 10);
        engine.announceExternalPlayback();
        await start.seeded;
        await vi.advanceTimersByTimeAsync(600);
    });

    afterEach(() => {
        engine.stopExternalPlayback('test end');
        usePlaybackStore.setState({ playbackRoute: 'web', audioSrc: null, playerState: PlayerState.IDLE, playQueue: [] });
        resetSpotifyClientPlayback();
        vi.useRealTimers();
    });

    it('says the write failed rather than that the songs were prepared', async () => {
        // The preparation itself answers nothing on a write the app took (its contract is a Promise of
        // void); a write the app dropped is a failure of the preparation, which is what the route reads
        // as "this list is not prepared" and writes again.
        await expect(spotifyClientPlayback.prepareNext!(songOf('a'), [songOf('b'), songOf('c')]))
            .rejects.toThrow(/newer play took the Spotify app/);
    });

    it('writes the same list again at the next turn of the poll rather than reading it as prepared', async () => {
        // The write that went out with the start was dropped: none of those songs is behind the song
        // playing. The next turn of the poll writes the same list once more - a route that had kept
        // its key would write nothing here, the list having not moved at all.
        const writes = () => omniMock.prepareExternalPlaybackQueue.mock.calls.length;
        const before = writes();
        expect(before).toBeGreaterThan(0);

        await vi.advanceTimersByTimeAsync(600);

        expect(writes()).toBeGreaterThan(before);
    });
});
