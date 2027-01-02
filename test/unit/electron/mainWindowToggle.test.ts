import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/mainWindowToggle.test.ts
// What the 显示/隐藏主界面 command does in each state the main window can be in, that a held
// key counts as one press, and how the window in use is told apart.

type State = { wallpaperMode: boolean; visible: boolean; inFront: boolean; canRaise: boolean; hasTray: boolean };

const require = createRequire(import.meta.url);
const { createHeldKeyGate, resolveMainWindowToggle } = require('../../../electron/mainWindowToggle.cjs') as {
    createHeldKeyGate: (options: { now: () => number }) => () => boolean;
    resolveMainWindowToggle: (state: State) => 'none' | 'show' | 'hide' | 'minimize';
};
const { isWindowInFront } = require('../../../electron/windowInFront.cjs') as {
    isWindowInFront: (
        win: { isFocused: () => boolean; getNativeWindowHandle: () => Buffer },
        options: { platform: string; load?: () => (() => number | bigint) | null },
    ) => boolean;
};

const IN_USE: State = { wallpaperMode: false, visible: true, inFront: true, canRaise: true, hasTray: true };

describe('resolveMainWindowToggle', () => {
    it('hides the window in use, and shows a minimised or hidden one', () => {
        expect(resolveMainWindowToggle(IN_USE)).toBe('hide');
        expect(resolveMainWindowToggle({ ...IN_USE, visible: false, inFront: false })).toBe('show');
    });

    it('brings a window another program covers to the front instead of hiding it', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, inFront: false })).toBe('show');
    });

    it('goes by being on screen alone where a window cannot raise itself (native Wayland)', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, inFront: false, canRaise: false })).toBe('hide');
        expect(resolveMainWindowToggle({ ...IN_USE, visible: false, inFront: false, canRaise: false })).toBe('show');
    });

    it('keeps the taskbar button when there is no tray icon to come back from', () => {
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false })).toBe('minimize');
        expect(resolveMainWindowToggle({ ...IN_USE, hasTray: false, visible: false, inFront: false })).toBe('show');
    });

    it('leaves the wallpaper window alone whatever its state', () => {
        for (const visible of [true, false]) {
            expect(resolveMainWindowToggle({ ...IN_USE, visible, wallpaperMode: true })).toBe('none');
        }
    });
});

describe('createHeldKeyGate', () => {
    it('lets a press through once however long the key is held, and the next press after it', () => {
        let time = 0;
        const isNewPress = createHeldKeyGate({ now: () => time });
        expect(isNewPress()).toBe(true);
        time = 500;
        expect(isNewPress()).toBe(false);
        for (let repeat = 0; repeat < 100; repeat += 1) {
            time += 33;
            expect(isNewPress()).toBe(false);
        }
        time += 600;
        expect(isNewPress()).toBe(true);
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
});
