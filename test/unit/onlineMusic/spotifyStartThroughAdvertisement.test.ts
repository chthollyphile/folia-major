// @vitest-environment jsdom
// 这套用例讲的是 Windows 桌面版转控 Spotify 窗口，系统由这里钉住，不跟着跑测试的机器走。
import '../helpers/spotifyClientPlatform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceSong } from '@folia/folium';
import type { SongResult } from '@/types';
import { toHostSong } from '@/mods/folium/registries/sourceDtos';
import type { ExternalPlaybackTraits } from '@/types/onlineMusic';

// test/unit/onlineMusic/spotifyStartThroughAdvertisement.test.ts
// A free account is shown an advertisement between songs, and the call that plays the song waits the
// advertisement out (sources/spotify/main/officialClient.cjs: START_CALL_LIMIT_MS is the
// advertisement's wait and one ordinary call on top of it). The renderer waits for its own start for
// START_PENDING_LIMIT_MS, and that window is about a call that never answers - not about one the
// listener's free account is legitimately still working through. Counting the advertisement against
// it ended the wait while the app was still on the track before this song, and the read of that
// leftover was then taken for a pick of the listener's, which put the screen back on the song the
// press had just left. The advertisement is therefore not counted, and the wait goes on until the app
// says it has the song.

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
        ? { code: String((error as unknown as { code?: unknown }).code), message: error.message } : null),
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
    prepareExternalPlaybackQueue: vi.fn(async () => {}),
    playSongExternally: vi.fn<(song: SongResult, startSec: number, options?: unknown) => Promise<void>>(async () => {}),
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
const {
    resetSpotifyClientPlayback, spotifyClientAttempt, spotifyClientPlayback, statusOfClient,
} = await import('../../../sources/spotify/client/spotifyClientPlayback');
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

/** What the app answers a read right now. */
let readOfApp: () => SpotifyWireClientStatus = () => wire('');

/** Makes the next call that plays a song hang in the app until the returned function releases it. */
const holdNextStart = () => {
    let release: (() => void) | null = null;
    let asked = false;
    request.mockImplementation(async (operation: string) => {
        if (operation === 'client_status') return readOfApp();
        if (operation !== 'client_play') return { available: true };
        asked = true;
        return await new Promise(resolve => { release = () => resolve('loaded'); });
    });
    return { asked: () => asked && release !== null, release: () => release?.() };
};

const shownName = () => usePlaybackStore.getState().currentSong?.name ?? null;
const startPending = () => spotifyClientAttempt()?.startPending ?? false;

/** Only what a bridge acts on: a plain status tick is the clock's, not a change of the song. */
const recordEvents = () => {
    const events: string[] = [];
    const unsubscribe = engine.subscribeExternalPlayback(event => {
        if (event.type === 'track-changed' || event.type === 'ended' || event.type === 'foreign-track') events.push(event.type);
    });
    return { events, unsubscribe };
};

describe('a start that waits through a free account\'s advertisement', () => {
    beforeEach(async () => {
        vi.useFakeTimers();
        request.mockReset();
        request.mockImplementation(async (operation: string) => (
            operation === 'client_play' ? 'loaded' : operation === 'client_status' ? readOfApp() : { available: true }
        ));
        resetSpotifyClientPlayback();
        engine.installExternalPlayback();
        engine.stopExternalPlayback('test reset');
        readOfApp = () => wire('');
        omniMock.getExternalPlaybackStatus.mockReset();
        omniMock.getExternalPlaybackStatus.mockImplementation(async () => statusOfClient(readOfApp()) as never);
        omniMock.playSongExternally.mockReset();
        omniMock.playSongExternally.mockImplementation(async (song: SongResult, startSec: number, options: unknown) => {
            await spotifyClientPlayback.playWith!(toSourceSong(song), startSec, options as never);
        });
        omniMock.pauseExternalPlayback.mockClear();
        useAudioSettingsStore.setState({ volume: 1, isMuted: false, loopMode: 'all' });

        // The app sounds song b, and the screen is on it: the queue is [a, b, c].
        await spotifyClientPlayback.play!(songOf('b'), 0);
        readOfApp = () => wire(id('b'), { positionMs: 30_000 });
        const queue = [toHostSong('spotify', songOf('a')), toHostSong('spotify', songOf('b')), toHostSong('spotify', songOf('c'))];
        usePlaybackStore.setState({
            playbackRoute: 'web', audioSrc: null, playerState: PlayerState.PLAYING, duration: 200,
            currentSong: queue[1], playQueue: queue, isFmMode: false,
        });
        const first = engine.startExternalPlayback(queue[1], 30);
        engine.announceExternalPlayback();
        await first.seeded;
        await vi.advanceTimersByTimeAsync(600);
        expect(shownName()).toBe('Song b');
    });

    afterEach(() => {
        engine.stopExternalPlayback('test end');
        usePlaybackStore.setState({ playbackRoute: 'web', audioSrc: null, playerState: PlayerState.IDLE, playQueue: [] });
        resetSpotifyClientPlayback();
        vi.useRealTimers();
    });

    it('does not take the leftover for a pick after an advertisement the window did not count', async () => {
        // "Previous": Folia's queue steps from b to a, and the app is asked for a.
        const queue = usePlaybackStore.getState().playQueue;
        usePlaybackStore.setState({ currentSong: queue[0] });
        const held = holdNextStart();
        const start = engine.startExternalPlayback(queue[0], 0);
        engine.announceExternalPlayback();
        await vi.advanceTimersByTimeAsync(0);
        expect(held.asked()).toBe(true);
        expect(startPending()).toBe(true);

        // An advertisement of the listener's free account: nothing about this song, and it lasts
        // longer than the wait the renderer allows a start of its own that never answers.
        readOfApp = () => wire('', { ad: true });
        const { events, unsubscribe } = recordEvents();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(engine.isExternalAdvertisement()).toBe(true);

        // The advertisement ends and the app is still on the track before the one asked for: that is
        // this start's own leftover, not a song the listener picked in Spotify's window.
        readOfApp = () => wire(id('b'), { positionMs: 31_000 });
        await vi.advanceTimersByTimeAsync(600);
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();

        expect(events).toEqual([]);
        expect(shownName()).toBe('Song a');
        expect(usePlaybackStore.getState().playQueue.map(song => song.name)).toEqual(['Song a', 'Song b', 'Song c']);

        // The app gets to the song asked for: the start has landed, and the screen keeps it.
        held.release();
        readOfApp = () => wire(id('a'), { positionMs: 0 });
        await vi.advanceTimersByTimeAsync(600);
        expect(startPending()).toBe(false);
        expect(shownName()).toBe('Song a');
        await start.started;
    });

    it('starts the song asked for once the advertisement is over, and does not end the wait on it', async () => {
        const queue = usePlaybackStore.getState().playQueue;
        usePlaybackStore.setState({ currentSong: queue[0] });
        const held = holdNextStart();
        const start = engine.startExternalPlayback(queue[0], 0);
        engine.announceExternalPlayback();
        await vi.advanceTimersByTimeAsync(0);
        expect(startPending()).toBe(true);

        // An advertisement, said once, and then one read of it per poll for a while: nothing of it is
        // counted against the wait, and none of it lands the start.
        readOfApp = () => wire('', { ad: true });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(engine.isExternalAdvertisement()).toBe(true);

        // The advertisement is over and the app is on the song asked for: that ends the wait, and the
        // read is this song's own from there.
        readOfApp = () => wire(id('a'), { positionMs: 0 });
        await vi.advanceTimersByTimeAsync(600);
        expect(engine.isExternalAdvertisement()).toBe(false);
        expect(startPending()).toBe(false);
        expect(shownName()).toBe('Song a');

        // The app took the call, which waited the advertisement out: the song was never reported as a
        // failure, and the queue is where the press put it.
        held.release();
        await start.started;
        expect(usePlaybackStore.getState().playQueue.map(song => song.name)).toEqual(['Song a', 'Song b', 'Song c']);
    });
});
