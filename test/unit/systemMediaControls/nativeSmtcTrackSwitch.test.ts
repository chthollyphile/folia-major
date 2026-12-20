// @vitest-environment jsdom
import { createRequire } from 'node:module';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/systemMediaControls/nativeSmtcTrackSwitch.test.ts
// 页面（useNativeSmtc）和主进程控制器（smtcIpc.cjs 的 createSmtcController）连起来跑：主进程换歌就丢掉缩略图，
// 页面切走又在另一首的封面读完之前切回来（A → B → A）时，回到的那首要再交一次封面（#1506）。
// WinRT 那层换成记下系统会显示什么的替身。

vi.hoisted(() => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key), clear: () => values.clear(),
    } });
});

const { PlayerState } = await import('@/types');
const { useNativeSmtc, useNativeSmtcStatusStore } = await import('@/components/systemMediaControls/useNativeSmtc');
const { useDesktopSettingsStore } = await import('@/stores/useDesktopSettingsStore');

const require = createRequire(import.meta.url);
const { createSmtcController } = require('../../../electron/systemMediaControls/smtcIpc.cjs') as {
    createSmtcController: (options: unknown) => {
        update: (state: unknown) => void;
        setArtwork: (trackKey: string, artwork: unknown) => Promise<void>;
    };
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom 的 Blob 没有 arrayBuffer()。
if (typeof Blob.prototype.arrayBuffer !== 'function') {
    Object.defineProperty(Blob.prototype, 'arrayBuffer', {
        configurable: true,
        value(this: Blob) {
            return new Promise<ArrayBuffer>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as ArrayBuffer);
                reader.onerror = () => reject(reader.error);
                reader.readAsArrayBuffer(this);
            });
        },
    });
}

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const SOURCE = 'https://media.example/a.mp3';
const songA = { id: 1, name: 'A', artists: [{ id: 1, name: 'x' }], album: { id: 2, name: 'al', coverUrl: 'blob:cover-a' } };
const songB = { id: 9, name: 'B', artists: [{ id: 1, name: 'x' }], album: { id: 3, name: 'bl', coverUrl: 'blob:cover-b' } };

const createAudio = () => {
    const element = document.createElement('audio');
    Object.defineProperty(element, 'duration', { configurable: true, value: 200 });
    Object.defineProperty(element, 'currentTime', { configurable: true, writable: true, value: 12 });
    Object.defineProperty(element, 'playbackRate', { configurable: true, writable: true, value: 1 });
    Object.defineProperty(element, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(element, 'currentSrc', { configurable: true, writable: true, value: SOURCE });
    return element;
};

type Options = Parameters<typeof useNativeSmtc>[0];

function Probe({ options }: { options: Options }) {
    useNativeSmtc(options);
    return null;
}

let root: Root | null = null;
const audio = createAudio();
const render = (currentSong: unknown) => {
    root ??= createRoot(document.createElement('div'));
    const options = {
        audioRef: { current: audio },
        audioSrc: SOURCE,
        currentSong,
        cachedCoverUrl: null,
        playerState: PlayerState.PLAYING,
        isNowPlayingStageActive: false,
        unknownArtistLabel: 'U',
        mediaSessionPlayRef: { current: vi.fn(async () => {}) },
        mediaSessionPauseRef: { current: vi.fn() },
        mediaSessionPrevRef: { current: vi.fn() },
        mediaSessionNextRef: { current: vi.fn() },
        isNowPlayingControlDisabledRef: { current: false },
    } as unknown as Options;
    act(() => root!.render(React.createElement(Probe, { options })));
};
const settle = async () => {
    for (let index = 0; index < 6; index += 1) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    }
};

describe('useNativeSmtc with the main-process controller', () => {
    let shown: Array<{ title: string; thumbnail: boolean }>;
    let releaseCoverB: (() => void) | null;

    beforeEach(() => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        shown = [];
        releaseCoverB = null;
        const controller = createSmtcController({
            createBinding: () => ({
                setEnabled: () => {},
                setPlaybackStatus: () => {},
                setTimeline: () => {},
                dispose: () => {},
                setMetadata: ({ title, thumbnail }: { title: string; thumbnail: unknown }) => {
                    shown.push({ title, thumbnail: thumbnail !== null });
                },
            }),
            onCommand: () => {},
            onRegistered: () => {},
        });
        (window as unknown as { electron?: unknown }).electron = {
            platform: 'win32',
            systemMediaControls: {
                getStatus: async () => ({ supported: true, active: true, requested: true, registered: null }),
                setState: async (state: unknown) => { controller.update(state); },
                setArtwork: async (trackKey: string, artwork: unknown) => { await controller.setArtwork(trackKey, artwork); },
                onCommand: () => () => {},
                onStatus: () => () => {},
            },
        };
        useNativeSmtcStatusStore.setState({ status: { supported: true, active: true, requested: true, registered: null } });
        useDesktopSettingsStore.setState({ nativeSmtcCoverSize: 1024 });
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 600, height: 600, close: () => {} })));
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            if (String(input) === 'blob:cover-b') await new Promise<void>((resolve) => { releaseCoverB = resolve; });
            return new Response(JPEG_BYTES);
        });
    });

    afterEach(() => {
        if (root) act(() => root!.unmount());
        root = null;
        delete (window as unknown as { electron?: unknown }).electron;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('hands the cover over again after A -> B -> A when B was left before its cover was read', async () => {
        render(songA);
        await settle();
        expect(shown.at(-1)).toEqual({ title: 'A', thumbnail: true });

        render(songB); // B's cover read hangs; main already dropped A's thumbnail
        await settle();
        render(songA); // back to A before B's read finishes
        await settle();
        releaseCoverB?.();
        await settle();

        expect(shown.at(-1)).toEqual({ title: 'A', thumbnail: true });
    });
});
