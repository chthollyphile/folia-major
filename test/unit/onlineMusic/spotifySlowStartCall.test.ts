// @vitest-environment jsdom
// 这套用例讲的是 Windows 桌面版转控 Spotify 窗口，系统由这里钉住，不跟着跑测试的机器走。
import '../helpers/spotifyClientPlatform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceSong } from '@folia/folium';
import type { SongResult } from '@/types';
import { toHostSong } from '@/mods/folium/registries/sourceDtos';
import type { ExternalPlaybackTraits } from '@/types/onlineMusic';

// test/unit/onlineMusic/spotifySlowStartCall.test.ts
// The call that plays a song is the start's own limit: the desktop side gives it the advertisement's
// wait and one ordinary call on top of it (START_CALL_LIMIT_MS in sources/spotify/main/officialClient.cjs),
// so a start that takes thirty seconds is a start still working, not one that never answers. The wait
// on this side therefore lasts as long as that call is out: what the player answers meanwhile names
// the track before this song whatever the call is doing, and reading it as a pick of the listener's
// put the screen and the queue back on the track the press had just left. A call that fails, one a
// newer start overtakes and a session that is given up all end the wait as they always did, and a
// track the listener really picks in the app meanwhile is taken at once.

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

describe('a start whose call that plays the song takes longer than the wait', () => {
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
        // The app is still on b for as long as that call is out.
        readOfApp = () => wire(id('b'), { positionMs: 30_000 });
        return { held, start };
    };

    it('keeps the leftover for the start\'s own for as long as its call is out', async () => {
        const { held, start } = await pressPrevious();
        const { events, unsubscribe } = recordEvents();
        // Thirty seconds of reads that still name the track before the one asked for: the call is
        // still working, and none of that is the listener's own pick.
        await vi.advanceTimersByTimeAsync(30_000);
        unsubscribe();

        expect(events).toEqual([]);
        expect(shownName()).toBe('Song a');
        expect(queuedNames()).toEqual(['Song a', 'Song b', 'Song c']);
        expect(omniMock.pauseExternalPlayback).not.toHaveBeenCalled();
        held.release();
        await start.started;
    });

    it('starts the song asked for once that call comes back', async () => {
        const { held, start } = await pressPrevious();
        await vi.advanceTimersByTimeAsync(30_000);
        // The call comes back and the app has the song: the screen keeps it and the wait is over.
        held.release();
        readOfApp = () => wire(id('a'), { positionMs: 0 });
        await start.started;
        await vi.advanceTimersByTimeAsync(600);

        expect(startPending()).toBe(false);
        expect(shownName()).toBe('Song a');
        expect(queuedNames()).toEqual(['Song a', 'Song b', 'Song c']);
    });

    it('takes a track the listener really picks in the app while that call is out', async () => {
        const { held, start } = await pressPrevious();
        const { events, unsubscribe } = recordEvents();
        // Ten seconds in, a track that is neither the song asked for nor the one the app was on: that
        // is no leftover of this start, and waiting out a slow call never hides it.
        await vi.advanceTimersByTimeAsync(10_000);
        readOfApp = () => wire(id('d'), { positionMs: 1000 });
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();

        expect(events).toEqual(['track-changed']);
        held.release();
        await start.started.catch(() => undefined);
    });

    it('ends the wait when that call fails, and the reads are the app\'s own again', async () => {
        await pressPrevious();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        // A start the app refuses: the call comes back as a failure, which is no start on its way.
        request.mockImplementation(async (operation: string) => {
            if (operation === 'client_status') return readOfApp();
            if (operation === 'client_play') throw new Error('the app did not answer');
            return { available: true };
        });
        const queue = usePlaybackStore.getState().playQueue;
        const failed = engine.startExternalPlayback(queue[0], 0);
        engine.announceExternalPlayback();
        await failed.started.catch(() => undefined);
        warn.mockRestore();

        // The route is given back and nothing of the player's is followed here any more.
        expect(engine.getExternalSong()).toBeNull();
        expect(usePlaybackStore.getState().playbackRoute).toBe('web');

        // A start that answers, then a read naming another track: nothing of the failed one is waited
        // for any more, and a track the app moved to after the new start landed is the listener's.
        request.mockImplementation(async (operation: string) => (
            operation === 'client_play' ? 'loaded' : operation === 'client_status' ? readOfApp() : { available: true }
        ));
        readOfApp = () => wire(id('a'), { positionMs: 0 });
        const again = engine.startExternalPlayback(queue[0], 0);
        engine.announceExternalPlayback();
        await again.seeded;
        await vi.advanceTimersByTimeAsync(600);
        const { events, unsubscribe } = recordEvents();
        readOfApp = () => wire(id('d'), { positionMs: 1000 });
        await vi.advanceTimersByTimeAsync(600);
        unsubscribe();
        expect(events).toEqual(['track-changed']);
    });

    it('gives up once that call has spent its own allowance, which no honest start runs past', async () => {
        const { held, start } = await pressPrevious();
        const { events, unsubscribe } = recordEvents();
        // The call that plays the song has its own limit on the desktop side: one that runs past it
        // never answers at all, and the wait is counted from there.
        await vi.advanceTimersByTimeAsync(90_000);
        unsubscribe();

        expect(startPending()).toBe(false);
        expect(events).toEqual(['track-changed']);
        held.release();
        await start.started.catch(() => undefined);
    });
});
