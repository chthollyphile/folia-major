import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/closeToTray.test.ts
// Which closes of the main window hide it to the tray, and which must still end the app.
const require = createRequire(import.meta.url);
const { shouldHideToTrayOnClose } = require('../../../electron/closeToTray.cjs');

const usable = {
    isAppQuitting: false,
    sessionEnding: false,
    pageUnusable: false,
    wallpaperMode: false,
    closeToTray: true,
    hasTray: true,
};
const windowsTaskbar = { ...usable, platform: 'win32', nativeTrafficLights: false };
const macRedLight = { ...usable, platform: 'darwin', nativeTrafficLights: true };

describe.each([
    ['the Windows taskbar', windowsTaskbar],
    ['the macOS red light', macRedLight],
])('close to tray from %s', (_source, close) => {
    it('hides the window instead of closing it', () => {
        expect(shouldHideToTrayOnClose(close)).toBe(true);
    });

    it.each([
        ['close-to-tray is off', { closeToTray: false }],
        ['there is no tray to come back from', { hasTray: false }],
        ['the app is quitting', { isAppQuitting: true }],
        ['the system session is ending', { sessionEnding: true }],
        ['the page is stuck or has crashed', { pageUnusable: true }],
        ['the window is a wallpaper', { wallpaperMode: true }],
    ])('lets the close through when %s', (_label, change) => {
        expect(shouldHideToTrayOnClose({ ...close, ...change })).toBe(false);
    });
});

describe('close to tray without a system close button that stands for it', () => {
    it.each([
        ['Linux, where a created tray may not be shown', 'linux'],
        ['a macOS window that draws its own buttons', 'darwin'],
    ])('lets the close through on %s', (_label, platform) => {
        expect(shouldHideToTrayOnClose({ ...usable, platform, nativeTrafficLights: false })).toBe(false);
    });
});
