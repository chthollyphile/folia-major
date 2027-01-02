import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/nativeTrafficLights.test.ts
// Wallpaper mode needs a window without the macOS traffic lights. These rules only run on macOS, so they are pinned here.
const require = createRequire(import.meta.url);
const {
    shouldRebuildBeforeMacWallpaper,
    shouldRebuildAfterMacWallpaper,
} = require('../../../electron/nativeTrafficLights.cjs');

describe('native traffic lights: wallpaper mode', () => {
    it('rebuilds a window with traffic lights before it becomes a wallpaper', () => {
        expect(shouldRebuildBeforeMacWallpaper({ nativeTrafficLights: true, canEnterWallpaper: true, fullscreen: false })).toBe(true);
    });

    it.each([
        ['the entry will be refused', { canEnterWallpaper: false }],
        ['the window is in native full screen', { fullscreen: true }],
        ['the window has no traffic lights', { nativeTrafficLights: false }],
    ])('leaves the window alone when %s', (_label, change) => {
        expect(shouldRebuildBeforeMacWallpaper({ nativeTrafficLights: true, canEnterWallpaper: true, fullscreen: false, ...change })).toBe(false);
    });

    it('rebuilds on the way out only when the setting is on and the window lacks the lights', () => {
        expect(shouldRebuildAfterMacWallpaper({ settingEnabled: true, nativeTrafficLights: false })).toBe(true);
        expect(shouldRebuildAfterMacWallpaper({ settingEnabled: true, nativeTrafficLights: true })).toBe(false);
        expect(shouldRebuildAfterMacWallpaper({ settingEnabled: false, nativeTrafficLights: false })).toBe(false);
    });
});
