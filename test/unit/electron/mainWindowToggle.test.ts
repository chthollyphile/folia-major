import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/electron/mainWindowToggle.test.ts
// What the 显示/隐藏主界面 command does in each state the main window can be in, when taskbar
// hiding leaves no entry back, how macOS defers hiding until native full screen exits, and how the
// window in use is told apart (including native-handle / syscall fallbacks).

type State = {
    wallpaperMode: boolean;
    visible: boolean;
    inFront: boolean;
    alwaysOnTop?: boolean;
    canRaise: boolean;
    hasTray: boolean;
    skipTaskbar?: boolean;
};

type FakeWindow = EventEmitter & {
    isDestroyed: () => boolean;
    isFullScreen: () => boolean;
    setFullScreen: ReturnType<typeof vi.fn>;
    isVisible: () => boolean;
    isMinimized: () => boolean;
};

const require = createRequire(import.meta.url);
const {
    createMacFullScreenHideDeferrer,
    isSkipTaskbarEffective,
    resolveMainWindowToggle,
} = require('../../../electron/mainWindowToggle.cjs') as {
    createMacFullScreenHideDeferrer: (options: {
        getWindow: () => FakeWindow | null;
        isWallpaperMode: () => boolean;
        performAction: (action: 'hide' | 'minimize', win: FakeWindow) => void;
        timeoutMs?: number;
        setTimeoutFn?: typeof setTimeout;
        clearTimeoutFn?: typeof clearTimeout;
    }) => { defer: (win: FakeWindow, action: 'hide' | 'minimize') => boolean; cancel: () => void; mustWait: (win: FakeWindow) => boolean };
    isSkipTaskbarEffective: (options?: { platform?: string; ozonePlatform?: string; env?: Record<string, string> }) => boolean;
    resolveMainWindowToggle: (state: State) => 'none' | 'show' | 'hide' | 'minimize';
};
const { isWindowInFront } = require('../../../electron/windowInFront.cjs') as {
    isWindowInFront: (
        win: { isFocused: () => boolean; getNativeWindowHandle: () => unknown },
        options: { platform: string; load?: () => (() => number | bigint | null | undefined) | null },
    ) => boolean;
};

const IN_USE: State = {
    wallpaperMode: false,
    visible: true,
    inFront: true,
    alwaysOnTop: false,
    canRaise: true,
    hasTray: true,
    skipTaskbar: false,
};

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('resolveMainWindowToggle', () => {
    it('hides the window in use, and shows a minimised or hidden one', () => {
        expect(resolveMainWindowToggle(IN_USE)).toBe('hide');
        expect(resolveMainWindowToggle({ ...IN_USE, visible: false, inFront: false })).toBe('show');
    });

    it('brings a window another program covers to the front instead of hiding it', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, inFront: false })).toBe('show');
    });

    it('hides an always-on-top window (including click-through desktop lyrics) on the first press', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, inFront: false, alwaysOnTop: true })).toBe('hide');
        expect(resolveMainWindowToggle({ ...IN_USE, inFront: false, alwaysOnTop: true, hasTray: false })).toBe('minimize');
        expect(resolveMainWindowToggle({ ...IN_USE, visible: false, inFront: false, alwaysOnTop: true })).toBe('show');
    });

    it('goes by being on screen alone where a window cannot raise itself (native Wayland)', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, inFront: false, canRaise: false })).toBe('hide');
        expect(resolveMainWindowToggle({ ...IN_USE, visible: false, inFront: false, canRaise: false })).toBe('show');
    });

    it('keeps the taskbar button when there is no tray icon to come back from', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false })).toBe('minimize');
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, visible: false, inFront: false })).toBe('show');
    });

    it('refuses to hide or minimise when neither tray nor taskbar entry is available', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, skipTaskbar: true })).toBe('none');
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, skipTaskbar: true, inFront: false, alwaysOnTop: true })).toBe('none');
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, skipTaskbar: true, inFront: false, canRaise: false })).toBe('none');
        // Still raises or shows a covered/hidden window, and hides normally when a tray exists.
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, skipTaskbar: true, inFront: false })).toBe('show');
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, skipTaskbar: true, visible: false, inFront: false })).toBe('show');
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: true, skipTaskbar: true })).toBe('hide');
    });

    it('leaves the wallpaper window alone whatever its state', () => {
        for (const visible of [true, false]) {
            expect(resolveMainWindowToggle({ ...IN_USE, visible, wallpaperMode: true })).toBe('none');
        }
    });
});

describe('isSkipTaskbarEffective', () => {
    it('is true on Windows and Linux X11, and false on macOS and native Wayland', () => {
        expect(isSkipTaskbarEffective({ platform: 'win32' })).toBe(true);
        expect(isSkipTaskbarEffective({ platform: 'darwin' })).toBe(false);
        expect(isSkipTaskbarEffective({ platform: 'linux', ozonePlatform: 'x11' })).toBe(true);
        expect(isSkipTaskbarEffective({ platform: 'linux', ozonePlatform: 'wayland' })).toBe(false);
    });
});

describe('createMacFullScreenHideDeferrer', () => {
    const createFakeWindow = () => {
        const win = new EventEmitter() as FakeWindow & {
            destroyed: boolean;
            fullScreen: boolean;
            visible: boolean;
            minimized: boolean;
        };
        win.destroyed = false;
        win.fullScreen = true;
        win.visible = true;
        win.minimized = false;
        win.isDestroyed = () => win.destroyed;
        win.isFullScreen = () => win.fullScreen;
        win.isVisible = () => win.visible;
        win.isMinimized = () => win.minimized;
        win.setFullScreen = vi.fn((enabled: boolean) => {
            win.fullScreen = enabled;
        });
        return win;
    };

    it('exits full screen first, runs the action on leave-full-screen, and cleans up listeners', () => {
        const win = createFakeWindow();
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => win,
            isWallpaperMode: () => false,
            performAction,
        });

        expect(deferrer.defer(win, 'hide')).toBe(true);
        expect(win.setFullScreen).toHaveBeenCalledWith(false);
        expect(performAction).not.toHaveBeenCalled();
        expect(win.listenerCount('leave-full-screen')).toBe(1);
        expect(win.listenerCount('closed')).toBe(1);

        win.emit('leave-full-screen');
        expect(performAction).toHaveBeenCalledTimes(1);
        expect(performAction).toHaveBeenCalledWith('hide', win);
        expect(win.listenerCount('leave-full-screen')).toBe(0);
        expect(win.listenerCount('closed')).toBe(0);
    });

    it('does not attach duplicate listeners on repeated presses and honours the latest action', () => {
        const win = createFakeWindow();
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => win,
            isWallpaperMode: () => false,
            performAction,
        });

        deferrer.defer(win, 'hide');
        deferrer.defer(win, 'minimize');
        expect(win.setFullScreen).toHaveBeenCalledTimes(1);
        expect(win.listenerCount('leave-full-screen')).toBe(1);
        expect(win.listenerCount('closed')).toBe(1);

        win.emit('leave-full-screen');
        expect(performAction).toHaveBeenCalledTimes(1);
        expect(performAction).toHaveBeenCalledWith('minimize', win);
    });

    it('keeps waiting for leave-full-screen after the full screen flag has already cleared', () => {
        const win = createFakeWindow();
        const other = createFakeWindow();
        other.fullScreen = false;
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => win,
            isWallpaperMode: () => false,
            performAction: vi.fn(),
        });

        expect(deferrer.mustWait(win)).toBe(true);
        deferrer.defer(win, 'hide');
        expect(win.fullScreen).toBe(false);
        expect(deferrer.mustWait(win)).toBe(true);
        expect(deferrer.mustWait(other)).toBe(false);

        win.emit('leave-full-screen');
        expect(deferrer.mustWait(win)).toBe(false);
    });

    it('cleans up and skips the action when the window closes or is destroyed while waiting', () => {
        const win = createFakeWindow();
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => win,
            isWallpaperMode: () => false,
            performAction,
        });

        deferrer.defer(win, 'hide');
        win.destroyed = true;
        win.emit('closed');
        expect(win.listenerCount('leave-full-screen')).toBe(0);
        expect(win.listenerCount('closed')).toBe(0);

        win.emit('leave-full-screen');
        expect(performAction).not.toHaveBeenCalled();
    });

    it('ignores a replaced window and removes its listeners when a new window defers', () => {
        const first = createFakeWindow();
        const second = createFakeWindow();
        let current: FakeWindow = first;
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => current,
            isWallpaperMode: () => false,
            performAction,
        });

        deferrer.defer(first, 'hide');
        current = second;
        first.emit('leave-full-screen');
        expect(performAction).not.toHaveBeenCalled();
        expect(first.listenerCount('leave-full-screen')).toBe(0);

        // Replacing before the old window emits cleans up the old window's listeners right away.
        current = first;
        deferrer.defer(first, 'hide');
        current = second;
        deferrer.defer(second, 'minimize');
        expect(first.listenerCount('leave-full-screen')).toBe(0);
        expect(first.listenerCount('closed')).toBe(0);
        second.emit('leave-full-screen');
        expect(performAction).toHaveBeenCalledTimes(1);
        expect(performAction).toHaveBeenCalledWith('minimize', second);
    });

    it('skips the action if wallpaper mode turns on before leave-full-screen fires', () => {
        const win = createFakeWindow();
        let wallpaperMode = false;
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => win,
            isWallpaperMode: () => wallpaperMode,
            performAction,
        });

        deferrer.defer(win, 'hide');
        wallpaperMode = true;
        win.emit('leave-full-screen');
        expect(performAction).not.toHaveBeenCalled();
        expect(win.listenerCount('leave-full-screen')).toBe(0);
    });

    it('drops pending listeners on cancel and on timeout so a stuck exit does not leak', () => {
        vi.useFakeTimers();
        const win = createFakeWindow();
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => win,
            isWallpaperMode: () => false,
            performAction,
            timeoutMs: 1000,
        });

        deferrer.defer(win, 'hide');
        deferrer.cancel();
        expect(win.listenerCount('leave-full-screen')).toBe(0);
        win.emit('leave-full-screen');
        expect(performAction).not.toHaveBeenCalled();

        win.fullScreen = true;
        deferrer.defer(win, 'hide');
        vi.advanceTimersByTime(1000);
        expect(win.listenerCount('leave-full-screen')).toBe(0);
        win.emit('leave-full-screen');
        expect(performAction).not.toHaveBeenCalled();
    });

    it('cleans up if setFullScreen throws or emits leave-full-screen synchronously', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const throwingWin = createFakeWindow();
        throwingWin.setFullScreen.mockImplementation(() => {
            throw new Error('boom');
        });
        const performAction = vi.fn();
        const deferrer = createMacFullScreenHideDeferrer({
            getWindow: () => throwingWin,
            isWallpaperMode: () => false,
            performAction,
        });

        expect(deferrer.defer(throwingWin, 'hide')).toBe(false);
        expect(throwingWin.listenerCount('leave-full-screen')).toBe(0);
        expect(throwingWin.listenerCount('closed')).toBe(0);

        const syncWin = createFakeWindow();
        syncWin.setFullScreen.mockImplementation(() => {
            syncWin.fullScreen = false;
            syncWin.emit('leave-full-screen');
        });
        const clearTimeoutSpy = vi.fn();
        const syncDeferrer = createMacFullScreenHideDeferrer({
            getWindow: () => syncWin,
            isWallpaperMode: () => false,
            performAction,
            clearTimeoutFn: clearTimeoutSpy as unknown as typeof clearTimeout,
        });

        expect(syncDeferrer.defer(syncWin, 'hide')).toBe(true);
        expect(performAction).toHaveBeenCalledWith('hide', syncWin);
        expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
        expect(syncWin.listenerCount('leave-full-screen')).toBe(0);
    });
});

describe('isWindowInFront', () => {
    const windowWithHandle = (handle: number, focused: boolean) => {
        const buffer = Buffer.alloc(8);
        buffer.writeUInt32LE(handle);
        return { isFocused: () => focused, getNativeWindowHandle: () => buffer };
    };

    it('goes by isFocused() off Windows', () => {
        expect(isWindowInFront(windowWithHandle(7, true), { platform: 'linux' })).toBe(true);
        expect(isWindowInFront(windowWithHandle(7, false), { platform: 'darwin' })).toBe(false);
    });

    it('believes the system over isFocused() on Windows', () => {
        let foreground: number | bigint = 9;
        const options = { platform: 'win32', load: () => () => foreground };
        expect(isWindowInFront(windowWithHandle(7, true), options)).toBe(false);
        foreground = 7n;
        expect(isWindowInFront(windowWithHandle(7, false), options)).toBe(true);
    });

    it('falls back to isFocused() when loading fails or throws, without cache interference', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(isWindowInFront(windowWithHandle(7, true), { platform: 'win32', load: () => null })).toBe(true);
        expect(isWindowInFront(windowWithHandle(7, false), { platform: 'win32', load: () => null })).toBe(false);
        expect(isWindowInFront(windowWithHandle(7, true), {
            platform: 'win32',
            load: () => { throw new Error('koffi unavailable'); },
        })).toBe(true);
    });

    it('falls back to isFocused() when reading the native handle or calling GetForegroundWindow fails', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const throwingCall = {
            platform: 'win32',
            load: () => () => { throw new Error('syscall failed'); },
        };
        expect(isWindowInFront(windowWithHandle(7, true), throwingCall)).toBe(true);
        expect(isWindowInFront(windowWithHandle(7, false), throwingCall)).toBe(false);

        const nullCall = { platform: 'win32', load: () => () => null };
        expect(isWindowInFront(windowWithHandle(7, true), nullCall)).toBe(true);

        const throwingHandleWin = {
            isFocused: () => true,
            getNativeWindowHandle: () => { throw new Error('window destroyed'); },
        };
        expect(isWindowInFront(throwingHandleWin, { platform: 'win32', load: () => () => 7 })).toBe(true);

        const shortHandleWin = {
            isFocused: () => false,
            getNativeWindowHandle: () => Buffer.alloc(2),
        };
        expect(isWindowInFront(shortHandleWin, { platform: 'win32', load: () => () => 0 })).toBe(false);
    });
});
