// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/systemMediaControls/useNativeSmtc.test.ts
// Windows「由 Folia 自己登记系统媒体控制」（#1506）的渲染端：只在 Windows、这次启动时开着选项时推曲目和状态，
// 没歌时推不活动；封面按挡位要图、读成字节、缩到挡位，读不到时 http(s) 交原址；按键照页面 Media Session 的处理走；
// 主进程报登记不上时，HiFi 的保活看到的是「没有主进程的系统媒体控制」。

vi.hoisted(() => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key), clear: () => values.clear(),
    } });
});

const { PlayerState } = await import('@/types');
const {
    useNativeSmtc, useNativeSmtcStatusStore, isNativeSmtcActive, smtcStatusOf, buildNativeSmtcState, loadNativeSmtcStatus,
} = await import('@/components/systemMediaControls/useNativeSmtc');
const {
    smtcCoverCandidates, smtcCoverSourceUrl, fitWithin, readSmtcArtwork, encodeArtworkInPage, MAX_SMTC_ARTWORK_BYTES,
} = await import('@/components/systemMediaControls/smtcArtwork');
const { useDesktopSettingsStore } = await import('@/stores/useDesktopSettingsStore');
const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');

type Command = 'play' | 'pause' | 'playpause' | 'stop' | 'next' | 'previous';

let root: Root | null = null;
let setState: ReturnType<typeof vi.fn>;
let setArtwork: ReturnType<typeof vi.fn>;
let getStatus: ReturnType<typeof vi.fn>;
let commandListener: ((command: Command) => void) | null;
let statusListener: ((status: { registered: boolean }) => void) | null;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = {
    id: 1,
    name: '晴天',
    artists: [{ id: 1, name: '周杰伦' }],
    album: { id: 2, name: '叶惠美' },
} as never;

const refs = () => ({
    mediaSessionPlayRef: { current: vi.fn(async () => {}) },
    mediaSessionPauseRef: { current: vi.fn() },
    mediaSessionPrevRef: { current: vi.fn() },
    mediaSessionNextRef: { current: vi.fn() },
    isNowPlayingControlDisabledRef: { current: false },
});

type Options = Parameters<typeof useNativeSmtc>[0];

// 同一个组件类型：每次 render 都是同一个挂着的 hook 换选项，不是卸了重挂（refs 要留着）。
function Probe(props: { options: Options }) {
    useNativeSmtc(props.options);
    return null;
}

const render = (options: Options) => {
    root ??= createRoot(document.createElement('div'));
    act(() => root!.render(React.createElement(Probe, { options })));
};

const SOURCE = 'https://media.example/a.mp3';

const audio = (source = SOURCE) => {
    const element = document.createElement('audio');
    Object.defineProperty(element, 'duration', { configurable: true, value: 200 });
    Object.defineProperty(element, 'currentTime', { configurable: true, writable: true, value: 12 });
    Object.defineProperty(element, 'playbackRate', { configurable: true, writable: true, value: 1 });
    Object.defineProperty(element, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(element, 'currentSrc', { configurable: true, writable: true, value: source });
    return element;
};

const options = (overrides: Partial<Options> = {}): Options => ({
    audioRef: { current: audio() },
    audioSrc: SOURCE,
    currentSong: song,
    cachedCoverUrl: null,
    playerState: PlayerState.PLAYING,
    isNowPlayingStageActive: false,
    unknownArtistLabel: 'Unknown',
    ...refs(),
    ...overrides,
} as Options);

const lastState = () => setState.mock.calls.at(-1)?.[0];
const flush = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
});

// jsdom 的 Blob 没有 arrayBuffer()（Response.blob() 交回的也是它）：这个文件里用 FileReader 补上，页面读封面的路径才走得通。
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
const songWithCover = (coverUrl: string) => ({ ...(song as object), album: { id: 2, name: '叶惠美', coverUrl } }) as never;

/** blob: 地址读得到（JPEG），http(s) 读不到（跨域、离线）；readable 里列出的 blob: 才读得到。 */
const coverFetch = (readable: (url: string) => boolean = () => true) => vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith('blob:') && readable(url)) return new Response(JPEG_BYTES);
    throw new TypeError('Failed to fetch');
});

/**
 * jsdom 没有 createImageBitmap / OffscreenCanvas：封面是 600×600；要缩（带 resizeWidth）时解不开，
 * 于是 1024 和原图档原样交字节，300 / 512 档读回 null。
 */
const stubImageDecoding = () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async (_source: unknown, resize?: { resizeWidth?: number }) => {
        if (resize?.resizeWidth) throw new DOMException('cannot decode', 'InvalidStateError');
        return { width: 600, height: 600, close: () => {} };
    }));
};

/** 读封面要过好几轮任务（fetch、FileReader、createImageBitmap），多等几轮。 */
const settle = async () => {
    for (let i = 0; i < 5; i += 1) await flush();
};

const fetchedUrls = (spy: ReturnType<typeof coverFetch>) => spy.mock.calls.map(([input]) => String(input));
const artworkCalls = () => setArtwork.mock.calls.map(([, artwork]) => (
    artwork === null ? 'null' : 'bytes' in (artwork as object) ? 'bytes' : 'url'
));

const installApi = (platform = 'win32') => {
    setState = vi.fn(async () => {});
    setArtwork = vi.fn(async () => {});
    getStatus = vi.fn(async () => ({ supported: true, active: true, requested: true, registered: null }));
    (window as unknown as { electron?: unknown }).electron = {
        platform,
        systemMediaControls: {
            getStatus,
            setState,
            setArtwork,
            onCommand: (callback: (command: Command) => void) => {
                commandListener = callback;
                return () => { commandListener = null; };
            },
            onStatus: (callback: (status: { registered: boolean }) => void) => {
                statusListener = callback;
                return () => { statusListener = null; };
            },
        },
    };
};

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    commandListener = null;
    statusListener = null;
    useNativeSmtcStatusStore.setState({ status: { supported: true, active: true, requested: true, registered: null } });
    useDesktopSettingsStore.setState({ nativeSmtcCoverSize: 1024 });
    installApi();
});

afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    delete (window as unknown as { electron?: unknown }).electron;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('helpers', () => {
    it('maps the player state the way the page Media Session does', () => {
        expect(smtcStatusOf(PlayerState.PLAYING, false)).toBe('Playing');
        expect(smtcStatusOf(PlayerState.PAUSED, false)).toBe('Paused');
        expect(smtcStatusOf(PlayerState.PLAYING, true)).toBe('Stopped');
    });

    it('counts as active only while the switch was on at launch and main did not report a failure', () => {
        expect(isNativeSmtcActive(null)).toBe(false);
        expect(isNativeSmtcActive({ supported: true, active: false, requested: false, registered: null })).toBe(false);
        expect(isNativeSmtcActive({ supported: true, active: true, requested: true, registered: null })).toBe(true);
        expect(isNativeSmtcActive({ supported: true, requested: true, active: true, registered: true })).toBe(true);
        expect(isNativeSmtcActive({ supported: true, requested: true, active: true, registered: false })).toBe(false);
    });

    it('reads the clock of the observed media and leaves out what it does not know', () => {
        expect(buildNativeSmtcState({ song, status: 'Playing', unknownArtistLabel: 'Unknown', media: { currentTime: 5, duration: 100 }, nowMs: 7 }))
            .toMatchObject({ active: true, title: '晴天', artists: ['周杰伦'], album: '叶惠美', durationSec: 100, positionSec: 5, atMs: 7 });
        expect(buildNativeSmtcState({ song: { ...(song as object), artists: [] } as never, status: 'Paused', unknownArtistLabel: 'Unknown', media: { currentTime: Number.NaN, duration: Number.NaN }, nowMs: 7 }))
            .toMatchObject({ artists: ['Unknown'], durationSec: null, positionSec: 0 });
    });

    it('falls back to song metadata duration only when media is ready but lacks a finite duration', () => {
        const songWithDuration = { ...(song as object), durationMs: 240_000 } as never;
        expect(buildNativeSmtcState({
            song: songWithDuration,
            status: 'Playing',
            unknownArtistLabel: 'Unknown',
            media: { currentTime: 45, duration: Number.POSITIVE_INFINITY },
            nowMs: 7,
        })).toMatchObject({ durationSec: 240, positionSec: 45 });

        expect(buildNativeSmtcState({
            song: songWithDuration,
            status: 'Playing',
            unknownArtistLabel: 'Unknown',
            media: { currentTime: 300, duration: Number.NaN },
            nowMs: 7,
        })).toMatchObject({ durationSec: 240, positionSec: 240 });

        // Real media duration wins over metadata (e.g. a 30s preview clip).
        expect(buildNativeSmtcState({
            song: songWithDuration,
            status: 'Playing',
            unknownArtistLabel: 'Unknown',
            media: { currentTime: 10, duration: 30 },
            nowMs: 7,
        })).toMatchObject({ durationSec: 30, positionSec: 10 });

        // media === null (source not ready yet) never fabricates a timeline from metadata.
        expect(buildNativeSmtcState({
            song: songWithDuration,
            status: 'Playing',
            unknownArtistLabel: 'Unknown',
            media: null,
            nowMs: 7,
        })).toMatchObject({ durationSec: null, positionSec: 0 });
    });

    it('asks main for the status once per interface', async () => {
        const api = (window as unknown as { electron: { systemMediaControls: never } }).electron.systemMediaControls;
        await Promise.all([loadNativeSmtcStatus(api), loadNativeSmtcStatus(api)]);
        expect(getStatus).toHaveBeenCalledTimes(1);
    });
});

describe('smtcArtwork', () => {
    /** 只带 encodeArtworkInPage 用到的两样：size 和 arrayBuffer()。 */
    const fakeBlob = (size: number) => ({ size, arrayBuffer: async () => new ArrayBuffer(size) }) as unknown as Blob;

    /**
     * jsdom 没有的 createImageBitmap 和 OffscreenCanvas：图是 width×height；编码结果依次取 encodedSizes
     * 里的字节数（用完了取最后一个）。记下缩放参数和编码参数。
     */
    const stubCanvas = ({ width, height, encodedSizes = [1000] }: { width: number; height: number; encodedSizes?: number[] }) => {
        const bitmaps = vi.fn(async (_source: unknown, options?: { resizeWidth?: number; resizeHeight?: number }) => ({
            width: options?.resizeWidth ?? width,
            height: options?.resizeHeight ?? height,
            close: () => {},
        }));
        const encodes: Array<{ width: number; height: number; type?: string; quality?: number }> = [];
        class FakeOffscreenCanvas {
            constructor(readonly width: number, readonly height: number) {}
            getContext(kind: string) {
                return kind === 'bitmaprenderer' ? { transferFromImageBitmap: () => {} } : null;
            }
            async convertToBlob(options: { type?: string; quality?: number }) {
                encodes.push({ width: this.width, height: this.height, ...options });
                return fakeBlob(encodedSizes[Math.min(encodes.length - 1, encodedSizes.length - 1)]);
            }
        }
        vi.stubGlobal('createImageBitmap', bitmaps);
        vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
        return { bitmaps, encodes };
    };

    it('hands a known format over as it is when the size needs no scaling', async () => {
        const { bitmaps, encodes } = stubCanvas({ width: 600, height: 600 });
        await expect(encodeArtworkInPage(fakeBlob(5000), null, 'jpeg')).resolves.toMatchObject({ mimeType: 'image/jpeg' });
        expect(bitmaps).not.toHaveBeenCalled();
        const fitting = await encodeArtworkInPage(fakeBlob(5000), 1024, 'png');
        expect(fitting).toMatchObject({ mimeType: 'image/png' });
        expect(fitting!.bytes.byteLength).toBe(5000);
        expect(encodes).toEqual([]);
    });

    it('scales with createImageBitmap and keeps JPEG as JPEG, anything that may be transparent as PNG', async () => {
        const { bitmaps, encodes } = stubCanvas({ width: 2000, height: 1000 });
        await expect(encodeArtworkInPage(fakeBlob(5000), 300, 'jpeg')).resolves.toMatchObject({ mimeType: 'image/jpeg' });
        expect(bitmaps).toHaveBeenCalledWith(expect.anything(), { resizeWidth: 300, resizeHeight: 150, resizeQuality: 'high' });
        await expect(encodeArtworkInPage(fakeBlob(5000), 300, 'png')).resolves.toMatchObject({ mimeType: 'image/png' });
        // webp 读的一方未必解得开：原图档也重编码（成 PNG，透明不变黑）。
        await expect(encodeArtworkInPage(fakeBlob(5000), null, 'webp')).resolves.toMatchObject({ mimeType: 'image/png' });
        expect(encodes.map(({ width, height, type }) => [width, height, type])).toEqual([
            [300, 150, 'image/jpeg'],
            [300, 150, 'image/png'],
            [2000, 1000, 'image/png'],
        ]);
        expect(encodes[0].quality).toBeGreaterThan(0);
    });

    it('falls back to 1024 when the original would be larger than the limit', async () => {
        const { encodes } = stubCanvas({ width: 8000, height: 8000, encodedSizes: [MAX_SMTC_ARTWORK_BYTES + 1, 400_000] });
        // 原图本身超过上限：不原样交，重编码；编出来还是超过，就按 1024 再编一次。
        const result = await encodeArtworkInPage(fakeBlob(MAX_SMTC_ARTWORK_BYTES + 10), null, 'png');
        expect(result!.bytes.byteLength).toBe(400_000);
        expect(encodes.map(({ width, height }) => [width, height])).toEqual([[8000, 8000], [1024, 1024]]);
    });

    it('asks a local cover for the original or the thumbnail of the chosen size', () => {
        expect(smtcCoverSourceUrl('folia-cover://asset/abc?size=512', 'original')).toBe('folia-cover://asset/abc');
        expect(smtcCoverCandidates('', 'folia-cover://asset/abc?size=512', 'original')).toEqual(['folia-cover://asset/abc', 'folia-cover://asset/abc?size=512']);
        expect(smtcCoverCandidates('', '', 512)).toEqual([]);
    });

    it('fits a picture into the box keeping its shape', () => {
        expect(fitWithin(2000, 1000, 1024)).toEqual({ width: 1024, height: 512 });
        expect(fitWithin(600, 600, 1024)).toEqual({ width: 600, height: 600 });
        expect(fitWithin(3000, 3000, null)).toEqual({ width: 3000, height: 3000 });
    });

    it('takes the first cover it can read, and falls back to an http(s) address without logging it', async () => {
        // jsdom 的 Blob 没有 arrayBuffer()：给一个 readSmtcArtwork 读得到的替身（文件头是 PNG，type 故意写错）。
        const head = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        const blob = { size: 16, type: 'application/octet-stream', slice: () => ({ arrayBuffer: async () => head.buffer }) };
        const encode = vi.fn(async () => ({ bytes: new Uint8Array([9]), mimeType: 'image/jpeg' }));
        const fetchImpl = vi.fn(async (url: string) => {
            if (url.startsWith('blob:')) return { ok: true, blob: async () => blob } as unknown as Response;
            throw new TypeError('CORS');
        }) as unknown as typeof fetch;
        await expect(readSmtcArtwork(['https://nd.example/c?t=secret', 'blob:x'], 300, { fetchImpl, encode }))
            .resolves.toEqual({ bytes: new Uint8Array([9]), mimeType: 'image/jpeg' });
        expect(encode).toHaveBeenCalledWith(blob, 300, 'png');
        await expect(readSmtcArtwork(['https://nd.example/c?t=secret'], 'original', { fetchImpl, encode }))
            .resolves.toEqual({ url: 'https://nd.example/c?t=secret', maxSize: null });
        await expect(readSmtcArtwork(['folia-local://cover'], 512, { fetchImpl, encode })).resolves.toBeNull();
        expect(JSON.stringify((console.info as ReturnType<typeof vi.fn>).mock.calls)).not.toContain('secret');
    });
});

describe('useNativeSmtc', () => {
    it('pushes the track and the clock while the switch is on', () => {
        render(options());
        expect(lastState()).toMatchObject({ active: true, title: '晴天', artists: ['周杰伦'], status: 'Playing', durationSec: 200, positionSec: 12 });
        render(options({ playerState: PlayerState.PAUSED }));
        expect(lastState()).toMatchObject({ status: 'Paused' });
    });

    it('pushes nothing when the switch was off at launch, or off Windows', () => {
        useNativeSmtcStatusStore.setState({ status: { supported: true, active: false, requested: false, registered: null } });
        render(options());
        expect(setState).not.toHaveBeenCalled();
        act(() => root!.unmount());
        root = null;

        installApi('linux');
        useNativeSmtcStatusStore.setState({ status: { supported: true, active: true, requested: true, registered: null } });
        render(options());
        expect(setState).not.toHaveBeenCalled();
    });

    it('goes inactive once nothing plays, and only after it was active', () => {
        render(options({ currentSong: null }));
        expect(setState).not.toHaveBeenCalled();
        render(options());
        render(options({ currentSong: null }));
        expect(lastState()).toEqual({ active: false });
    });

    it('re-pushes the clock on a seek', () => {
        const element = audio();
        render(options({ audioRef: { current: element } }));
        const pushes = setState.mock.calls.length;
        act(() => {
            element.currentTime = 80;
            element.dispatchEvent(new Event('seeked'));
        });
        expect(setState.mock.calls.length).toBe(pushes + 1);
        expect(lastState()).toMatchObject({ positionSec: 80 });
    });

    it('hands over the cover of the chosen size for the current track', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            throw new TypeError('CORS');
        });
        render(options({ cachedCoverUrl: 'https://p1.music.126.net/a.jpg' }));
        await flush();
        expect(setArtwork).toHaveBeenCalled();
        const [trackKey, artwork] = setArtwork.mock.calls.at(-1)!;
        expect(trackKey).toBe(lastState().trackKey);
        expect(artwork).toMatchObject({ maxSize: 1024 });
        expect(String((artwork as { url: string }).url)).toMatch(/^https:\/\/p1\.music\.126\.net\/a\.jpg/);
        fetchSpy.mockRestore();
    });

    it('pushes a new title without the old element\'s clock until the element plays the new source', () => {
        const element = audio('https://media.example/old.mp3');
        render(options({ audioRef: { current: element } }));
        expect(lastState()).toMatchObject({ title: '晴天', durationSec: null, positionSec: 0 });
        act(() => {
            Object.defineProperty(element, 'currentSrc', { configurable: true, value: SOURCE });
            element.dispatchEvent(new Event('loadedmetadata'));
        });
        expect(lastState()).toMatchObject({ durationSec: 200, positionSec: 12 });
    });

    it('uses song metadata duration for streaming audio with Infinity duration and keeps source checks strict', () => {
        const songWithDuration = { ...(song as object), durationMs: 245_000 } as never;
        const element = audio('https://media.example/old.mp3');
        Object.defineProperty(element, 'duration', { configurable: true, value: Number.POSITIVE_INFINITY });
        element.currentTime = 300;
        render(options({ audioRef: { current: element }, currentSong: songWithDuration }));
        // Mismatched source still withholds the clock even with metadata duration.
        expect(lastState()).toMatchObject({ title: '晴天', durationSec: null, positionSec: 0 });

        act(() => {
            Object.defineProperty(element, 'currentSrc', { configurable: true, value: SOURCE });
            element.dispatchEvent(new Event('loadedmetadata'));
        });
        expect(lastState()).toMatchObject({ durationSec: 245, positionSec: 245 });

        act(() => {
            Object.defineProperty(element, 'duration', { configurable: true, value: 30 });
            element.dispatchEvent(new Event('durationchange'));
        });
        expect(lastState()).toMatchObject({ durationSec: 30, positionSec: 30 });

        // Without metadata duration, Infinity duration stays without a clock.
        Object.defineProperty(element, 'duration', { configurable: true, value: Number.POSITIVE_INFINITY });
        render(options({ audioRef: { current: element }, currentSong: song }));
        expect(lastState()).toMatchObject({ durationSec: null, positionSec: 0 });
    });

    it('hands the playback rate over and re-pushes when it changes', () => {
        const element = audio();
        render(options({ audioRef: { current: element } }));
        expect(lastState()).toMatchObject({ rate: 1 });
        act(() => {
            element.playbackRate = 1.2;
            element.dispatchEvent(new Event('ratechange'));
        });
        expect(lastState()).toMatchObject({ rate: 1.2 });
    });

    it('does not read and hand the cover again when the cached address arrives after the page handed over bytes', async () => {
        stubImageDecoding();
        const fetchSpy = coverFetch();
        render(options({ currentSong: songWithCover('blob:song-cover') }));
        await settle();
        expect(artworkCalls()).toEqual(['bytes']);
        render(options({ currentSong: songWithCover('blob:song-cover'), cachedCoverUrl: 'blob:cached-cover' }));
        await settle();
        expect(artworkCalls()).toEqual(['bytes']);
        expect(fetchedUrls(fetchSpy)).not.toContain('blob:cached-cover');
        // 换挡位照样重交。
        act(() => useDesktopSettingsStore.setState({ nativeSmtcCoverSize: 'original' }));
        await settle();
        expect(artworkCalls()).toEqual(['bytes', 'bytes']);
    });

    it('still reads a readable cached cover after it could only hand main an address (main may fail to download it)', async () => {
        stubImageDecoding();
        const fetchSpy = coverFetch();
        const current = songWithCover('https://cdn.example/cover.jpg');
        render(options({ currentSong: current }));
        await settle();
        expect(artworkCalls()).toEqual(['url']);
        render(options({ currentSong: current, cachedCoverUrl: 'blob:cached-cover' }));
        await settle();
        expect(fetchedUrls(fetchSpy)).toContain('blob:cached-cover');
        expect(artworkCalls()).toEqual(['url', 'bytes']);
    });

    it('hands the cover again when the track\'s cover address changes while it plays', async () => {
        stubImageDecoding();
        const fetchSpy = coverFetch();
        render(options({ currentSong: songWithCover('blob:cover-a') }));
        await settle();
        render(options({ currentSong: songWithCover('blob:cover-b') }));
        await settle();
        expect(fetchedUrls(fetchSpy)).toContain('blob:cover-b');
        expect(artworkCalls()).toEqual(['bytes', 'bytes']);
        // 本地歌原本没封面（只有页面显示的那张），在线补全后填上了：也重交。
        render(options({ cachedCoverUrl: 'blob:shown' }));
        await settle();
        render(options({ currentSong: songWithCover('blob:filled'), cachedCoverUrl: 'blob:shown' }));
        await settle();
        expect(fetchedUrls(fetchSpy)).toContain('blob:filled');
    });

    it('hands the cover again on going back to a size after another size cleared it', async () => {
        stubImageDecoding();
        coverFetch();
        render(options({ currentSong: songWithCover('blob:song-cover') }));
        await settle();
        expect(artworkCalls()).toEqual(['bytes']);
        act(() => useDesktopSettingsStore.setState({ nativeSmtcCoverSize: 300 }));
        await settle();
        expect(artworkCalls()).toEqual(['bytes', 'null']);
        act(() => useDesktopSettingsStore.setState({ nativeSmtcCoverSize: 1024 }));
        await settle();
        expect(artworkCalls()).toEqual(['bytes', 'null', 'bytes']);
    });

    it('neither reads nor sends a cover once main reported it could not register', async () => {
        stubImageDecoding();
        const fetchSpy = coverFetch();
        useNativeSmtcStatusStore.setState({ status: { supported: true, active: true, requested: true, registered: false } });
        render(options({ currentSong: songWithCover('blob:song-cover') }));
        await settle();
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(setArtwork).not.toHaveBeenCalled();
    });

    it('routes the buttons the way the page Media Session does', () => {
        const opts = options();
        render(opts);
        act(() => commandListener!('pause'));
        expect(opts.mediaSessionPauseRef.current).toHaveBeenCalled();
        act(() => commandListener!('next'));
        expect(opts.mediaSessionNextRef.current).toHaveBeenCalled();
        act(() => commandListener!('previous'));
        expect(opts.mediaSessionPrevRef.current).toHaveBeenCalled();
        act(() => commandListener!('play'));
        expect(opts.mediaSessionPlayRef.current).toHaveBeenCalled();
    });

    it('keeps what main reports about registering, so the HiFi keep-alive can come back when it could not', () => {
        render(options());
        act(() => statusListener!({ registered: false }));
        expect(useStatusMessageStore.getState().message).toMatchObject({ type: 'error', channel: 'setting:native_smtc' });
        expect(isNativeSmtcActive(useNativeSmtcStatusStore.getState().status)).toBe(false);
        act(() => statusListener!({ registered: true }));
        expect(isNativeSmtcActive(useNativeSmtcStatusStore.getState().status)).toBe(true);
    });
});
