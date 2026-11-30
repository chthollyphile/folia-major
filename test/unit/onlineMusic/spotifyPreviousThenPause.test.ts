// @vitest-environment jsdom
// 这套用例讲的是 Windows 桌面版转控 Spotify 窗口，系统由这里钉住，不跟着跑测试的机器走。
import '../helpers/spotifyClientPlatform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceSong } from '@folia/folium';
import type { SongResult } from '@/types';
import { toHostSong } from '@/mods/folium/registries/sourceDtos';
import type { ExternalPlaybackTraits } from '@/types/onlineMusic';

// test/unit/onlineMusic/spotifyPreviousThenPause.test.ts
// The listener's own press of "previous", then "pause", while the app is still sounding the track
// before it. Folia asked the app for the previous song; the app answers about the one it was on for
// as long as that start is on its way. That answer is the start's own leftover - the track Folia
// itself has just left - and must not be read as a track the listener picked in the app's window,
// which put the screen, and then the queue, back on the track they had just left. A track the
// listener really does pick there, which is neither the song asked for nor the one it was on, is
// still taken at once.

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

/** The media session's answer: no track id at all, and the title and artist it shows instead. */
const coarse = (title: string, extra: Record<string, unknown> = {}): SpotifyWireClientStatus => wire('', {
    fallback: true, durationMs: 0, title, artist: 'Artist', ...extra,
});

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
const queuedNames = () => usePlaybackStore.getState().playQueue.map(song => song.name);
const startPending = () => spotifyClientAttempt()?.startPending ?? false;

/** Only what a bridge acts on: a plain status tick is the clock's, not a change of the song. */
const recordEvents = () => {
    const events: string[] = [];
    const unsubscribe = engine.subscribeExternalPlayback(event => {
        if (event.type === 'track-changed' || event.type === 'ended' || event.type === 'foreign-track') events.push(event.type);
    });
    return { events, unsubscribe };
};

describe('the listener presses previous, then pause, while the app still sounds the track before it', () => {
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

    /** The press of "previous": Folia's own queue steps from b to a, and the app is asked for a. */
    const pressPrevious = async () => {
        const queue = usePlaybackStore.getState().playQueue;
        usePlaybackStore.setState({ currentSong: queue[0] });
        const held = holdNextStart();
        const start = engine.startExternalPlayback(queue[0], 0);
        engine.announceExternalPlayback();
        await vi.advanceTimersByTimeAsync(0);
        expect(held.asked()).toBe(true);
        // The app is still on b for as long as that start is on its way.
        readOfApp = () => wire(id('b'), { positionMs: 30_000 });
        return { held, start };
    };

    it('keeps the screen on the song Folia asked for, and the queue as it was', async () => {
        const { held, start } = await pressPrevious();
        const { events, unsubscribe } = recordEvents();
        await vi.advanceTimersByTimeAsync(600);
        await vi.advanceTimersByTimeAsync(600);
        // The pause pressed right after: the app is still naming b as its track.
        usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        engine.pauseExternalPlayback();
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();

        expect(events).toEqual([]);
        expect(shownName()).toBe('Song a');
        expect(queuedNames()).toEqual(['Song a', 'Song b', 'Song c']);
        // The pause is the listener's own press and reaches the app; nothing else is asked of it, and
        // in particular the track it still names is not taken over.
        expect(omniMock.pauseExternalPlayback).toHaveBeenCalledTimes(1);
        held.release();
        await start.started;
    });

    it('takes the leftover for the start\'s own only until the app answers that it has the song', async () => {
        const { held } = await pressPrevious();
        expect(startPending()).toBe(true);
        await vi.advanceTimersByTimeAsync(600);
        expect(shownName()).toBe('Song a');

        // The app has the song: nothing of the start is waited for any more.
        held.release();
        readOfApp = () => wire(id('a'), { positionMs: 0 });
        await vi.advanceTimersByTimeAsync(600);
        await vi.advanceTimersByTimeAsync(600);
        expect(startPending()).toBe(false);

        const { events, unsubscribe } = recordEvents();
        readOfApp = () => wire(id('c'), { positionMs: 1000 });
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();
        // A track the app moved to by itself after that is the listener's, and is taken over.
        expect(events).toEqual(['track-changed']);
    });

    it('takes a track the listener really picks in the app while the start is on its way', async () => {
        const { held } = await pressPrevious();
        const { events, unsubscribe } = recordEvents();
        // A track that is neither the song asked for nor the one the app was on: the listener's pick.
        readOfApp = () => wire(id('d'), { positionMs: 1000 });
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();
        expect(events).toEqual(['track-changed']);
        held.release();
    });
});

// The coarse channel names no track id at all, so a name that happens to be the song asked for is not
// the track the app reports: it is what the media session shows, and until the start lands that is the
// song before it. Ending the wait on such a name let the leftover of the start through, and the reader
// below took the track the app was still on for a pick of the listener's, which put the screen and the
// queue back on the song "previous" had just left. Under this channel the wait is therefore left to
// what already ends it: the call that plays the song, or its own limit.
describe('the same press on the coarse channel, whose names are no track id', () => {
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

    it('does not end the wait on a name the media session shows, and does not pull the song back on the pause after it', async () => {
        const queue = usePlaybackStore.getState().playQueue;
        usePlaybackStore.setState({ currentSong: queue[0] });
        const held = holdNextStart();
        const start = engine.startExternalPlayback(queue[0], 0);
        engine.announceExternalPlayback();
        await vi.advanceTimersByTimeAsync(0);
        expect(held.asked()).toBe(true);
        expect(startPending()).toBe(true);

        // The port is down: the media session answers, and what it shows is song a - the song Folia has
        // just asked for, since the app is still on the one before it. No track id comes with it.
        readOfApp = () => coarse('Song a', { positionMs: 0 });
        const { events, unsubscribe } = recordEvents();
        await vi.advanceTimersByTimeAsync(600);
        // The name alone is no landing: the wait stands.
        expect(startPending()).toBe(true);

        // The pause pressed right after, then another read of the same leftover.
        usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        engine.pauseExternalPlayback();
        await vi.advanceTimersByTimeAsync(600);
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();

        // Nothing was taken over and nothing moved: the screen and the queue are where "previous" put them.
        expect(events).toEqual([]);
        expect(shownName()).toBe('Song a');
        expect(queuedNames()).toEqual(['Song a', 'Song b', 'Song c']);
        void start;
        held.release();
    });
});
