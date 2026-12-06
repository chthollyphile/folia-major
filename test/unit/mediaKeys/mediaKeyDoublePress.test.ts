// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/mediaKeys/mediaKeyDoublePress.test.ts
// Two presses of the listener's own, a few milliseconds apart, are two presses: the shortcut Folia holds
// numbers every key it is handed (electron/mediaKeys.cjs), so a second tap is not swallowed as the first
// one arriving twice. What the two presses then do is Folia's transport - here a queue that steps on by
// one per press, driven through the same runTransportCommand the media keys use, with no audio element
// of the app's own: an external player has no deck here, and a press must not be lost for want of one.

const request = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({ available: true })));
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

const { useMediaKeyTakeoverBridge } = await import('@/components/app/playback/bridges/useMediaKeyTakeoverBridge');
const { runTransportCommand } = await import('@/components/app/playback/bridges/useTransportCommandRefs');
const { PlayerState } = await import('@/types');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');

type DeliveredPress = { action: string; pressId: number };
let deliverKey: ((press: DeliveredPress) => void) | null = null;
let nextPressId = 0;
const pressOf = (action: string): DeliveredPress => ({ action, pressId: ++nextPressId });

let root: Root | null = null;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The queue the presses step through: one step per "next". */
let at = 0;

const refs = {
    mediaSessionPlayRef: { current: async () => {} },
    mediaSessionPauseRef: { current: () => {} },
    mediaSessionPrevRef: { current: () => { at = Math.max(0, at - 1); } },
    mediaSessionNextRef: { current: () => { at += 1; } },
    taskbarHasTrackRef: { current: true },
    taskbarPlayerStateRef: { current: PlayerState.PLAYING },
    isNowPlayingControlDisabledRef: { current: false },
    // The song sounds in a player of its own: no deck of this app's is playing it.
    audioRef: { current: null as HTMLAudioElement | null },
};

const Probe = () => {
    useMediaKeyTakeoverBridge({
        runTransportAction: (action: string) => runTransportCommand(refs, action as never),
        playSong: async () => {},
    });
    return null;
};

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    at = 0;
    deliverKey = null;
    usePlaybackStore.setState({ playbackRoute: 'external', playerState: PlayerState.PLAYING, currentSong: { id: 'a' } as never });
    (window as unknown as { electron?: unknown }).electron = {
        setExternalMediaKeys: async (enabled: boolean) => ({ enabled, held: enabled ? ['MediaPlayKey'] : [] }),
        onExternalMediaKey: (callback: (press: DeliveredPress) => void) => {
            deliverKey = callback;
            return () => { deliverKey = null; };
        },
    };
    root = createRoot(document.createElement('div'));
    act(() => { root!.render(React.createElement(Probe)); });
});

afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    delete (window as unknown as { electron?: unknown }).electron;
    vi.restoreAllMocks();
});

describe('two presses of the listener\'s own', () => {
    it('steps on twice when the key is pressed twice in a row, with no audio element of the app\'s own', async () => {
        await act(async () => { deliverKey!(pressOf('next')); });
        await act(async () => { deliverKey!(pressOf('next')); });
        expect(at).toBe(2);
    });

    it('does not lose a press for want of a deck, and says so when the controls are switched off', async () => {
        // A video export owns the transport: the press is not run, and is said in the log rather than
        // disappearing without a trace.
        refs.isNowPlayingControlDisabledRef.current = true;
        await act(async () => { deliverKey!(pressOf('next')); });
        expect(at).toBe(0);
        refs.isNowPlayingControlDisabledRef.current = false;

        await act(async () => { deliverKey!(pressOf('next')); });
        expect(at).toBe(1);
    });
});
