import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// test/unit/electron/nativeSmtc.test.ts
// 钉住 Windows「由 Folia 自己登记系统媒体控制」（#1506）的主进程一侧：开关只在 Windows 上生效，开着而且探得到 WinRT 时
// 才关掉 Chromium 的 HardwareMediaKeyHandling；SMTC 第一次有活动状态时才登记、登记不上只试一次；标题和封面一起写、
// 没变不重写；晚到的旧封面（换了歌、换了挡位）不写；页面没了时收起会话；封面按文件头认图、原址边读边限大小地下载、
// 按挡位缩（PNG 留 PNG，解不开的不交，原图太大退回 1024）；通道只认主窗口。WinRT 本身由真机验证。

const require = createRequire(import.meta.url);
const setting = require('../../../electron/systemMediaControls/nativeSmtcSetting.cjs') as {
    NATIVE_SMTC_SETTING_KEY: string;
    applyNativeSmtcSetting: (options: Record<string, unknown>) => { supported: boolean; requested: boolean; active: boolean };
};
const ipc = require('../../../electron/systemMediaControls/smtcIpc.cjs') as {
    validateSmtcState: (value: unknown) => Record<string, unknown>;
    positionNow: (state: Record<string, unknown>, nowMs: number) => number;
    createSmtcController: (options: Record<string, unknown>) => Controller;
    registerSmtcIpc: (options: Record<string, unknown>) => { suspend: () => void; dispose: () => void };
};
const artwork = require('../../../electron/systemMediaControls/smtcArtwork.cjs') as {
    MAX_ARTWORK_BYTES: number;
    MAX_DOWNLOAD_BYTES: number;
    sniffImageType: (bytes: Uint8Array) => string | null;
    validateSmtcArtwork: (value: unknown) => Record<string, unknown> | null;
    downloadSmtcArtwork: (url: string, fetchImpl: unknown, signal?: AbortSignal) => Promise<Buffer | null>;
    createNativeImageNormalizer: (nativeImage: unknown) => (bytes: Buffer, maxSize: number | null) => Buffer | null;
};

type Controller = {
    update: (state: unknown) => void;
    suspend: () => void;
    setArtwork: (trackKey: string, artwork: unknown) => Promise<void>;
    currentTrackKey: () => string | null;
    registered: () => boolean | null;
    dispose: () => void;
};

const pad = (head: number[], tail: number) => new Uint8Array([...head, ...new Array(12).fill(0), tail]);
const JPEG = pad([0xff, 0xd8, 0xff, 0xe0], 1);
const OTHER_JPEG = pad([0xff, 0xd8, 0xff, 0xe0], 9);
const PNG = pad([0x89, 0x50, 0x4e, 0x47], 2);
const WEBP = new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), 0, 0, 0, 0]);

const state = (overrides: Record<string, unknown> = {}) => ({
    active: true,
    trackKey: 'local:1',
    title: '晴天',
    artists: ['周杰伦', 'Guest'],
    album: '叶惠美',
    durationSec: 269.5,
    status: 'Playing',
    positionSec: 10,
    atMs: 1000,
    rate: 1,
    ...overrides,
});

const fakeBinding = () => ({
    setEnabled: vi.fn(),
    setPlaybackStatus: vi.fn(),
    setMetadata: vi.fn(),
    setTimeline: vi.fn(),
    dispose: vi.fn(),
});

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
};

const setup = (overrides: Record<string, unknown> = {}) => {
    const binding = fakeBinding();
    const createBinding = vi.fn((onButton: (command: string) => void) => {
        (binding as unknown as { onButton: typeof onButton }).onButton = onButton;
        return binding;
    });
    const onCommand = vi.fn();
    const onRegistered = vi.fn();
    const controller = ipc.createSmtcController({
        createBinding,
        onCommand,
        onRegistered,
        now: () => 3000,
        ...overrides,
    });
    return { binding, controller, createBinding, onCommand, onRegistered };
};

describe('applyNativeSmtcSetting', () => {
    const store = (value: unknown) => ({ get: (key: string) => (key === setting.NATIVE_SMTC_SETTING_KEY ? value : undefined) });

    it('switches Chromium\'s media keys handling off only on Windows, with the switch on and WinRT there', () => {
        const appendFeature = vi.fn();
        const probe = vi.fn();
        expect(setting.applyNativeSmtcSetting({ store: store(true), appendFeature, probe, platform: 'win32' })).toEqual({ supported: true, requested: true, active: true });
        expect(probe).toHaveBeenCalledTimes(1);
        expect(appendFeature).toHaveBeenCalledWith('HardwareMediaKeyHandling', 'disable-features');
        appendFeature.mockClear();
        probe.mockClear();
        expect(setting.applyNativeSmtcSetting({ store: store(false), appendFeature, probe, platform: 'win32' })).toEqual({ supported: true, requested: false, active: false });
        expect(setting.applyNativeSmtcSetting({ store: store('yes'), appendFeature, probe, platform: 'win32' })).toEqual({ supported: true, requested: false, active: false });
        expect(setting.applyNativeSmtcSetting({ store: store(true), appendFeature, probe, platform: 'linux' })).toEqual({ supported: false, requested: false, active: false });
        expect(setting.applyNativeSmtcSetting({ store: store(true), appendFeature, probe, platform: 'darwin' })).toEqual({ supported: false, requested: false, active: false });
        expect(probe).not.toHaveBeenCalled();
        expect(appendFeature).not.toHaveBeenCalled();
    });

    it('leaves Chromium\'s controls on when the probe fails', () => {
        const appendFeature = vi.fn();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const probe = () => { throw new Error('no koffi'); };
        expect(setting.applyNativeSmtcSetting({ store: store(true), appendFeature, probe, platform: 'win32' })).toEqual({ supported: true, requested: true, active: false });
        expect(appendFeature).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe('state and position', () => {
    it('keeps the MPRIS shape and adds a sane playback rate', () => {
        expect(ipc.validateSmtcState(state({ rate: 1.25, seeked: true }))).toMatchObject({ rate: 1.25, title: '晴天' });
        expect(ipc.validateSmtcState(state({ rate: 1.25, seeked: true }))).not.toHaveProperty('seeked');
        expect(ipc.validateSmtcState(state({ rate: 40 }))).toMatchObject({ rate: 1 });
        expect(ipc.validateSmtcState(state({ rate: 'fast' }))).toMatchObject({ rate: 1 });
        expect(ipc.validateSmtcState({ active: false })).toEqual({ active: false });
    });

    it('moves the position on at the playback rate while playing, never past the duration', () => {
        expect(ipc.positionNow(state(), 3000)).toBe(12);
        expect(ipc.positionNow(state({ rate: 1.5 }), 3000)).toBe(13);
        expect(ipc.positionNow(state({ status: 'Paused' }), 3000)).toBe(10);
        expect(ipc.positionNow(state({ positionSec: 269 }), 9000)).toBe(269.5);
        expect(ipc.positionNow(state({ durationSec: null, positionSec: 269 }), 9000)).toBe(277);
    });
});

describe('smtcArtwork (main)', () => {
    it('tells pictures by their first bytes', () => {
        expect(artwork.sniffImageType(JPEG)).toBe('jpeg');
        expect(artwork.sniffImageType(PNG)).toBe('png');
        expect(artwork.sniffImageType(WEBP)).toBe('webp');
        expect(artwork.sniffImageType(new Uint8Array(20))).toBeNull();
    });

    it('takes picture bytes the readers understand and http(s) addresses, whatever mimeType says', () => {
        expect(artwork.validateSmtcArtwork({ bytes: JPEG, mimeType: 'application/octet-stream' })).toEqual({ bytes: Buffer.from(JPEG) });
        expect(artwork.validateSmtcArtwork({ bytes: WEBP, mimeType: 'image/webp' })).toBeNull();
        expect(artwork.validateSmtcArtwork({ bytes: new Uint8Array(0), mimeType: 'image/jpeg' })).toBeNull();
        expect(artwork.validateSmtcArtwork({ url: 'https://example.com/a.jpg', maxSize: 512 })).toEqual({ url: 'https://example.com/a.jpg', maxSize: 512 });
        expect(artwork.validateSmtcArtwork({ url: 'https://example.com/a.jpg', maxSize: 777 })).toEqual({ url: 'https://example.com/a.jpg', maxSize: null });
        expect(artwork.validateSmtcArtwork({ url: 'file:///C:/a.jpg', maxSize: 512 })).toBeNull();
        expect(artwork.validateSmtcArtwork(null)).toBeNull();
    });

    const response = (chunks: Uint8Array[], headers: Record<string, string> = {}) => new Response(new ReadableStream({
        start(controller) {
            chunks.forEach(chunk => controller.enqueue(chunk));
            controller.close();
        },
    }), { headers });

    it('downloads without looking at Content-Type and stops reading past the limit', async () => {
        const fetchImpl = vi.fn(async () => response([JPEG], { 'content-type': 'application/octet-stream' }));
        await expect(artwork.downloadSmtcArtwork('https://nd.example/c?t=secret', fetchImpl)).resolves.toEqual(Buffer.from(JPEG));
        const big = new Uint8Array(artwork.MAX_DOWNLOAD_BYTES / 2 + 1);
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        await expect(artwork.downloadSmtcArtwork('https://nd.example/c?t=secret', async () => response([big, big]))).resolves.toBeNull();
        await expect(artwork.downloadSmtcArtwork('https://nd.example/c?t=secret', async () => response([JPEG], { 'content-length': String(artwork.MAX_DOWNLOAD_BYTES + 1) }))).resolves.toBeNull();
        await expect(artwork.downloadSmtcArtwork('https://nd.example/c?t=secret', async () => { throw new TypeError('offline'); })).resolves.toBeNull();
        // 被更新的请求中止：答 null，也不算失败记日志；fetch 拿到的 signal 跟着中止。
        const aborter = new AbortController();
        const calls = info.mock.calls.length;
        let seen: AbortSignal | undefined;
        const pending = artwork.downloadSmtcArtwork('https://nd.example/c?t=secret', (_url: string, init: { signal: AbortSignal }) => {
            seen = init.signal;
            return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
        }, aborter.signal);
        aborter.abort();
        await expect(pending).resolves.toBeNull();
        expect(seen?.aborted).toBe(true);
        expect(info.mock.calls.length).toBe(calls);
        expect(JSON.stringify(info.mock.calls)).not.toContain('secret');
        info.mockRestore();
    });

    const image = (width: number, height: number, empty = false) => {
        const resized = { toJPEG: vi.fn(() => Buffer.from('jpeg')), toPNG: vi.fn(() => Buffer.from('png')) };
        return {
            isEmpty: () => empty,
            getSize: () => ({ width, height }),
            resize: vi.fn(() => resized),
            toJPEG: vi.fn(() => Buffer.from('whole-jpeg')),
            toPNG: vi.fn(() => Buffer.from('whole-png')),
            resized,
        };
    };

    it('fits a larger picture into the box, keeps PNG as PNG and leaves the rest alone', () => {
        const big = image(3000, 1500);
        const normalize = artwork.createNativeImageNormalizer({ createFromBuffer: () => big });
        expect(normalize(Buffer.from(JPEG), 1024)!.toString()).toBe('jpeg');
        expect(big.resize).toHaveBeenCalledWith({ width: 1024, height: 512, quality: 'best' });
        expect(normalize(Buffer.from(PNG), 1024)!.toString()).toBe('png');
        expect(artwork.createNativeImageNormalizer({ createFromBuffer: () => image(800, 800) })(Buffer.from(JPEG), 1024)).toEqual(Buffer.from(JPEG));
        expect(normalize(Buffer.from(JPEG), null)).toEqual(Buffer.from(JPEG));
    });

    it('re-encodes what the readers may not understand, and leaves out what it cannot decode', () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        expect(artwork.createNativeImageNormalizer({ createFromBuffer: () => image(600, 600) })(Buffer.from(WEBP), null)!.toString()).toBe('whole-png');
        expect(artwork.createNativeImageNormalizer({ createFromBuffer: () => image(0, 0, true) })(Buffer.from(WEBP), 300)).toBeNull();
        info.mockRestore();
    });

    it('falls back to 1024 when the original is over the limit', () => {
        const huge = image(8000, 8000);
        huge.toPNG.mockReturnValue(Buffer.alloc(artwork.MAX_ARTWORK_BYTES + 1));
        expect(artwork.createNativeImageNormalizer({ createFromBuffer: () => huge })(Buffer.from(WEBP), null)!.toString()).toBe('png');
        expect(huge.resize).toHaveBeenCalledWith({ width: 1024, height: 1024, quality: 'best' });
    });
});

describe('createSmtcController', () => {
    it('registers on the first active state and shows the track, status and timeline', () => {
        const { binding, controller, createBinding, onRegistered } = setup();
        controller.update({ active: false });
        expect(createBinding).not.toHaveBeenCalled();
        controller.update(state({ rate: 1.25 }));
        expect(createBinding).toHaveBeenCalledTimes(1);
        expect(onRegistered).toHaveBeenCalledWith(true);
        expect(controller.registered()).toBe(true);
        expect(binding.setEnabled).toHaveBeenCalledWith(true);
        expect(binding.setMetadata).toHaveBeenCalledWith({ title: '晴天', artist: '周杰伦, Guest', album: '叶惠美', thumbnail: null });
        expect(binding.setPlaybackStatus).toHaveBeenCalledWith('Playing');
        expect(binding.setTimeline).toHaveBeenCalledWith({ positionSec: 12.5, durationSec: 269.5, rate: 1.25 });
        controller.update(state({ status: 'Paused', rate: 1.25 }));
        expect(binding.setTimeline).toHaveBeenLastCalledWith({ positionSec: 10, durationSec: 269.5, rate: 1 });
    });

    it('rewrites the track only when it changed, and the status and timeline on every push', () => {
        const { binding, controller } = setup();
        controller.update(state());
        controller.update(state({ status: 'Paused', positionSec: 20 }));
        expect(binding.setMetadata).toHaveBeenCalledTimes(1);
        expect(binding.setPlaybackStatus).toHaveBeenLastCalledWith('Paused');
        expect(binding.setTimeline).toHaveBeenLastCalledWith({ positionSec: 20, durationSec: 269.5, rate: 1 });
        controller.update(state({ trackKey: 'local:2', title: '七里香' }));
        expect(binding.setMetadata).toHaveBeenCalledTimes(2);
        expect(binding.setEnabled).toHaveBeenCalledTimes(1);
    });

    it('takes the session down when nothing plays or the page is gone, and shows it again later', () => {
        const { binding, controller } = setup();
        controller.update(state());
        controller.update({ active: false });
        expect(binding.setPlaybackStatus).toHaveBeenLastCalledWith('Closed');
        expect(binding.setEnabled).toHaveBeenLastCalledWith(false);
        controller.update({ active: false });
        expect(binding.setEnabled).toHaveBeenCalledTimes(2);
        controller.update(state());
        expect(binding.setEnabled).toHaveBeenLastCalledWith(true);
        expect(binding.setMetadata).toHaveBeenCalledTimes(2);
        controller.suspend();
        expect(binding.setEnabled).toHaveBeenLastCalledWith(false);
        expect(controller.currentTrackKey()).toBeNull();
    });

    it('tries to register only once', () => {
        const createBinding = vi.fn(() => {
            throw new Error('no SMTC');
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { controller, onRegistered } = setup({ createBinding });
        controller.update(state());
        controller.update(state({ status: 'Paused' }));
        expect(createBinding).toHaveBeenCalledTimes(1);
        expect(onRegistered).toHaveBeenCalledTimes(1);
        expect(onRegistered).toHaveBeenCalledWith(false);
        expect(controller.registered()).toBe(false);
        warn.mockRestore();
    });

    it('passes the pressed buttons on', () => {
        const { binding, controller, onCommand } = setup();
        controller.update(state());
        (binding as unknown as { onButton: (command: string) => void }).onButton('next');
        expect(onCommand).toHaveBeenCalledWith('next');
    });

    it('writes the cover with the track and ignores a cover of another track', async () => {
        const { binding, controller } = setup();
        controller.update(state());
        await controller.setArtwork('local:1', { bytes: JPEG, mimeType: 'image/jpeg' });
        expect(binding.setMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ thumbnail: Buffer.from(JPEG) }));
        await controller.setArtwork('local:9', { bytes: OTHER_JPEG, mimeType: 'image/jpeg' });
        expect(binding.setMetadata).toHaveBeenCalledTimes(2);
        controller.update(state({ trackKey: 'local:2' }));
        expect(binding.setMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ thumbnail: null }));
    });

    it('downloads an address in main and prepares it for the chosen size', async () => {
        const fetchArtwork = vi.fn(async () => Buffer.from(OTHER_JPEG));
        const normalizeArtwork = vi.fn(() => Buffer.from(JPEG));
        const { binding, controller } = setup({ fetchArtwork, normalizeArtwork });
        controller.update(state());
        await controller.setArtwork('local:1', { url: 'https://example.com/a.jpg', maxSize: 512 });
        expect(fetchArtwork).toHaveBeenCalledWith('https://example.com/a.jpg', expect.any(AbortSignal));
        expect(normalizeArtwork).toHaveBeenCalledWith(Buffer.from(OTHER_JPEG), 512);
        expect(binding.setMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ thumbnail: Buffer.from(JPEG) }));
    });

    it('drops a download that lands after a newer cover or another track', async () => {
        const download = deferred<Buffer | null>();
        const fetchArtwork = vi.fn(() => download.promise);
        const { binding, controller } = setup({ fetchArtwork });
        controller.update(state());
        const slow = controller.setArtwork('local:1', { url: 'https://example.com/old.jpg', maxSize: null });
        await controller.setArtwork('local:1', { bytes: JPEG, mimeType: 'image/jpeg' });
        download.resolve(Buffer.from(OTHER_JPEG));
        await slow;
        expect(binding.setMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ thumbnail: Buffer.from(JPEG) }));

        const late = deferred<Buffer | null>();
        fetchArtwork.mockImplementationOnce(() => late.promise);
        const pending = controller.setArtwork('local:1', { url: 'https://example.com/late.jpg', maxSize: null });
        controller.update(state({ trackKey: 'local:2' }));
        const writes = binding.setMetadata.mock.calls.length;
        late.resolve(Buffer.from(OTHER_JPEG));
        await pending;
        expect(binding.setMetadata).toHaveBeenCalledTimes(writes);
    });

    it('aborts a download a newer cover, another track, the page going away or dispose replaces', async () => {
        const signals: AbortSignal[] = [];
        const fetchArtwork = vi.fn((_url: string, signal: AbortSignal) => {
            signals.push(signal);
            return new Promise<Buffer | null>((resolve) => {
                signal.addEventListener('abort', () => resolve(null));
            });
        });
        const { controller } = setup({ fetchArtwork });
        controller.update(state());
        const first = controller.setArtwork('local:1', { url: 'https://example.com/1.jpg', maxSize: null });
        const second = controller.setArtwork('local:1', { url: 'https://example.com/2.jpg', maxSize: null });
        expect(signals[0].aborted).toBe(true);
        expect(signals[1].aborted).toBe(false);
        await controller.setArtwork('local:1', { bytes: JPEG, mimeType: 'image/jpeg' });
        expect(signals[1].aborted).toBe(true);
        await Promise.all([first, second]);

        const third = controller.setArtwork('local:1', { url: 'https://example.com/3.jpg', maxSize: null });
        controller.update(state({ trackKey: 'local:2' }));
        expect(signals[2].aborted).toBe(true);
        await third;
        const fourth = controller.setArtwork('local:2', { url: 'https://example.com/4.jpg', maxSize: null });
        controller.suspend();
        expect(signals[3].aborted).toBe(true);
        await fourth;
        controller.update(state({ trackKey: 'local:2' }));
        const fifth = controller.setArtwork('local:2', { url: 'https://example.com/5.jpg', maxSize: null });
        controller.dispose();
        expect(signals[4].aborted).toBe(true);
        await fifth;
    });

    it('neither downloads nor prepares a cover once it could not register', async () => {
        const fetchArtwork = vi.fn(async () => Buffer.from(JPEG));
        const normalizeArtwork = vi.fn(() => Buffer.from(JPEG));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { controller } = setup({
            fetchArtwork,
            normalizeArtwork,
            createBinding: () => {
                throw new Error('no SMTC');
            },
        });
        controller.update(state());
        await controller.setArtwork('local:1', { url: 'https://example.com/a.jpg', maxSize: 512 });
        await controller.setArtwork('local:1', { bytes: JPEG, mimeType: 'image/jpeg' });
        expect(fetchArtwork).not.toHaveBeenCalled();
        expect(normalizeArtwork).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it('takes the session down on dispose', () => {
        const { binding, controller } = setup();
        controller.update(state());
        controller.dispose();
        expect(binding.dispose).toHaveBeenCalled();
        expect(controller.currentTrackKey()).toBeNull();
    });
});

describe('registerSmtcIpc', () => {
    const register = (
        status: { supported: boolean; requested: boolean; active: boolean },
        createBinding: (onButton: (command: string) => void) => unknown = vi.fn(() => fakeBinding()),
    ) => {
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const ipcMain = { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) };
        const send = vi.fn();
        const window = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send } };
        const trusted = { sender: 'main' };
        const registered = ipc.registerSmtcIpc({
            ipcMain,
            isTrustedSender: (event: unknown) => event === trusted,
            getMainWindow: () => window,
            status,
            createBinding,
        });
        return { handlers, send, trusted, createBinding, registered };
    };

    it('answers the status to the main window only', () => {
        const { handlers, trusted } = register({ supported: true, requested: true, active: true });
        expect(handlers.get('smtc:get-status')!(trusted)).toEqual({ supported: true, requested: true, active: true, registered: null });
        expect(handlers.get('smtc:get-status')!({ sender: 'other' })).toBeNull();
        expect(() => handlers.get('smtc:state')!({ sender: 'other' }, state())).toThrow();
    });

    it('ignores pushes while it is not active this run', async () => {
        const { handlers, trusted, createBinding, registered } = register({ supported: true, requested: true, active: false });
        handlers.get('smtc:state')!(trusted, state());
        await handlers.get('smtc:artwork')!(trusted, 'local:1', { bytes: JPEG, mimeType: 'image/jpeg' });
        registered.suspend();
        expect(createBinding).not.toHaveBeenCalled();
    });

    it('relays the registration and the buttons to the main window, and suspends on request', () => {
        const binding = fakeBinding();
        const createBinding = vi.fn((onButton: (command: string) => void) => {
            (binding as unknown as { onButton: typeof onButton }).onButton = onButton;
            return binding;
        });
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const { handlers, send, trusted, registered } = register({ supported: true, requested: true, active: true }, createBinding);
        handlers.get('smtc:state')!(trusted, state());
        expect(send).toHaveBeenCalledWith('smtc:status', { registered: true });
        (binding as unknown as { onButton: (command: string) => void }).onButton('pause');
        expect(send).toHaveBeenCalledWith('smtc:command', 'pause');
        registered.suspend();
        expect(binding.setEnabled).toHaveBeenLastCalledWith(false);
        info.mockRestore();
    });
});
