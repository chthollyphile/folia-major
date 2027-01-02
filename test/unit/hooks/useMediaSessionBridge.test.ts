// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { PlayerState } from '@/types';

// test/unit/hooks/useMediaSessionBridge.test.ts
// 覆盖 useMediaSessionBridge 在流式音源 duration 无效时用元数据时长兜底、真实时长优先、源核对与混音过渡一致性。

vi.hoisted(() => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
            clear: () => values.clear(),
        },
    });
});

const { useMediaSessionBridge } = await import('@/hooks/useMediaSessionBridge');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');

type Options = Parameters<typeof useMediaSessionBridge>[0];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const mediaSession = {
    metadata: null as Record<string, unknown> | null,
    playbackState: 'none',
    setActionHandler: vi.fn(),
    setPositionState: vi.fn(),
};

const SOURCE = 'https://music.example/stream.mp3';

const createSong = (overrides: Partial<SongResult> = {}): SongResult => ({
    id: 101,
    name: '夜曲',
    artists: [{ id: 1, name: '周杰伦' }],
    album: { id: 2, name: '十一月的萧邦' },
    durationMs: 226_000,
    ...overrides,
});

const createAudio = ({
    currentSrc = SOURCE,
    readyState = 1,
    duration = Number.POSITIVE_INFINITY,
    currentTime = 12,
    playbackRate = 1,
} = {}) => {
    const element = document.createElement('audio');
    Object.defineProperty(element, 'currentSrc', { configurable: true, writable: true, value: currentSrc });
    Object.defineProperty(element, 'readyState', { configurable: true, writable: true, value: readyState });
    Object.defineProperty(element, 'duration', { configurable: true, writable: true, value: duration });
    Object.defineProperty(element, 'currentTime', { configurable: true, writable: true, value: currentTime });
    Object.defineProperty(element, 'playbackRate', { configurable: true, writable: true, value: playbackRate });
    return element;
};

function Probe(props: { options: Options }) {
    useMediaSessionBridge(props.options);
    return null;
}

const render = (options: Options) => {
    root ??= createRoot(document.createElement('div'));
    act(() => root!.render(React.createElement(Probe, { options })));
};

const createOptions = (overrides: Partial<Options> = {}): Options => ({
    audioRef: { current: createAudio() },
    audioSrc: SOURCE,
    currentSong: createSong(),
    cachedCoverUrl: null,
    playerState: PlayerState.PLAYING,
    isNowPlayingStageActive: false,
    unknownArtistLabel: 'Unknown',
    mediaSessionPlayRef: { current: vi.fn(async () => undefined) },
    mediaSessionPauseRef: { current: vi.fn() },
    mediaSessionPrevRef: { current: vi.fn() },
    mediaSessionNextRef: { current: vi.fn() },
    isNowPlayingControlDisabledRef: { current: false },
    ...overrides,
});

beforeEach(() => {
    mediaSession.metadata = null;
    mediaSession.playbackState = 'none';
    mediaSession.setActionHandler.mockClear();
    mediaSession.setPositionState.mockClear();
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: mediaSession });
    (globalThis as { MediaMetadata?: unknown }).MediaMetadata = function MediaMetadata(
        this: Record<string, unknown>,
        init: Record<string, unknown>,
    ) {
        Object.assign(this, init);
    };
    usePlaybackStore.setState({ playbackRoute: 'web' });
});

afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    vi.restoreAllMocks();
});

describe('useMediaSessionBridge duration fallback', () => {
    it('falls back to song metadata duration when streaming audio reports Infinity, NaN, or 0', () => {
        for (const duration of [Number.POSITIVE_INFINITY, Number.NaN, 0]) {
            mediaSession.metadata = null;
            mediaSession.setPositionState.mockClear();
            const audio = createAudio({ duration, currentTime: 18.5, readyState: 1 });
            render(createOptions({ audioRef: { current: audio } }));

            expect(mediaSession.setPositionState).toHaveBeenLastCalledWith({
                duration: 226,
                playbackRate: 1,
                position: 18.5,
            });
            expect(mediaSession.metadata).toMatchObject({
                title: '夜曲',
                artist: '周杰伦',
                album: '十一月的萧邦',
            });
        }
    });

    it('keeps real media duration when valid, and switches from fallback to real duration on durationchange', () => {
        const audio = createAudio({ duration: Number.POSITIVE_INFINITY, currentTime: 35, readyState: 1 });
        render(createOptions({ audioRef: { current: audio } }));
        expect(mediaSession.setPositionState).toHaveBeenLastCalledWith({
            duration: 226,
            playbackRate: 1,
            position: 35,
        });

        // Preview clip resolves its real 30s duration later: real duration wins and position is clamped.
        act(() => {
            Object.defineProperty(audio, 'duration', { configurable: true, value: 30 });
            audio.dispatchEvent(new Event('durationchange'));
        });
        expect(mediaSession.setPositionState).toHaveBeenLastCalledWith({
            duration: 30,
            playbackRate: 1,
            position: 30,
        });
    });

    it('clamps position to fallback duration and skips publishing when neither media nor metadata has a valid duration', () => {
        const audio = createAudio({ duration: Number.POSITIVE_INFINITY, currentTime: 260, readyState: 2 });
        render(createOptions({ audioRef: { current: audio } }));
        expect(mediaSession.setPositionState).toHaveBeenLastCalledWith({
            duration: 226,
            playbackRate: 1,
            position: 226,
        });

        mediaSession.metadata = null;
        mediaSession.setPositionState.mockClear();
        const noDurationSong = createSong({ durationMs: 0 });
        render(createOptions({ audioRef: { current: audio }, currentSong: noDurationSong }));
        expect(mediaSession.setPositionState).not.toHaveBeenCalled();
        expect(mediaSession.metadata).toBeNull();
    });

    it('blocks late events from a mismatched source or readyState 0 even when metadata duration exists', () => {
        const staleAudio = createAudio({
            currentSrc: 'https://music.example/previous.mp3',
            readyState: 4,
            duration: Number.POSITIVE_INFINITY,
            currentTime: 90,
        });
        render(createOptions({ audioRef: { current: staleAudio } }));
        expect(mediaSession.setPositionState).not.toHaveBeenCalled();
        expect(mediaSession.metadata).toBeNull();

        act(() => {
            Object.defineProperty(staleAudio, 'currentSrc', { configurable: true, value: SOURCE });
            Object.defineProperty(staleAudio, 'readyState', { configurable: true, value: 0 });
            staleAudio.dispatchEvent(new Event('playing'));
        });
        expect(mediaSession.setPositionState).not.toHaveBeenCalled();

        act(() => {
            Object.defineProperty(staleAudio, 'readyState', { configurable: true, value: 1 });
            staleAudio.currentTime = 5;
            staleAudio.dispatchEvent(new Event('loadedmetadata'));
        });
        expect(mediaSession.setPositionState).toHaveBeenLastCalledWith({
            duration: 226,
            playbackRate: 1,
            position: 5,
        });
    });

    it('keeps title, fallback duration, and position on the displayed deck during a blend', () => {
        const outgoingSrc = 'https://music.example/outgoing.mp3';
        const incomingSrc = 'https://music.example/incoming.mp3';
        const outgoingAudio = createAudio({
            currentSrc: outgoingSrc,
            readyState: 4,
            duration: Number.POSITIVE_INFINITY,
            currentTime: 190,
        });
        const incomingAudio = createAudio({
            currentSrc: incomingSrc,
            readyState: 4,
            duration: 180,
            currentTime: 3,
        });
        const outgoingSong = createSong({ id: 1, name: '旧歌', durationMs: 200_000 });

        render(createOptions({
            audioRef: { current: incomingAudio },
            getDisplayAudioElement: () => outgoingAudio,
            audioSrc: outgoingSrc,
            currentSong: outgoingSong,
        }));

        expect(mediaSession.setPositionState).toHaveBeenLastCalledWith({
            duration: 200,
            playbackRate: 1,
            position: 190,
        });
        expect(mediaSession.metadata).toMatchObject({ title: '旧歌' });
    });
});
