import { afterEach, describe, expect, it, vi } from 'vitest';
import type { useLyricFallbackSettingsStore as StoreHook } from '@/stores/useLyricFallbackSettingsStore';

// test/unit/stores/lyricFallbackSettingsStore.test.ts
// 匿名保底的总开关：默认开、按已发布的键存取、坏值读成关（与旧的读法一致）、经 fallbackSwitch.ts 让保底的路由听到改动，
// 以及它在全部设置文件里的去向（bundle，歌词一组，布尔值）和读写；用户自己拨的（设置里的开关、命令面板）要有提示。store 在 import 时读存储，所以每个用例重新 import 一份。

const KEY = 'lyric_fallback_enabled';

let storage: Map<string, string>;

/** 按给定的存储内容「重启」一次：重新 import store。 */
const loadStore = async (initial: Record<string, string> = {}): Promise<typeof StoreHook> => {
    vi.resetModules();
    storage = new Map(Object.entries(initial));
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
    });
    return (await import('@/stores/useLyricFallbackSettingsStore')).useLyricFallbackSettingsStore;
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('useLyricFallbackSettingsStore', () => {
    it('is on where nothing is stored, and stores nothing until it is changed', async () => {
        const store = await loadStore();
        expect(store.getState().enabled).toBe(true);
        expect(storage.has(KEY)).toBe(false);
    });

    it('reads what was stored under its published key', async () => {
        expect((await loadStore({ [KEY]: 'false' })).getState().enabled).toBe(false);
        expect((await loadStore({ [KEY]: 'true' })).getState().enabled).toBe(true);
        expect((await loadStore({ [KEY]: '["qq"]' })).getState().enabled).toBe(false);
    });

    it('stores a change, and reads it back after a restart', async () => {
        const store = await loadStore();
        store.getState().toggleEnabled();
        expect(store.getState().enabled).toBe(false);
        expect(storage.get(KEY)).toBe('false');
        const restarted = await loadStore(Object.fromEntries(storage));
        expect(restarted.getState().enabled).toBe(false);
        restarted.getState().setEnabled(true);
        expect(storage.get(KEY)).toBe('true');
    });

    it('is what the fallback\'s switch reads, and tells its listeners of a change only', async () => {
        const store = await loadStore();
        const { isLyricFallbackSwitchOn, setLyricFallbackSwitch, subscribeLyricFallbackSwitch } = await import('@/services/lyricFallback/fallbackSwitch');
        const heard = vi.fn();
        const stop = subscribeLyricFallbackSwitch(heard);
        store.getState().setEnabled(false);
        expect(isLyricFallbackSwitchOn()).toBe(false);
        store.getState().setEnabled(false);
        expect(heard).toHaveBeenCalledTimes(1);
        setLyricFallbackSwitch(true);
        expect(store.getState().enabled).toBe(true);
        expect(heard).toHaveBeenCalledTimes(2);
        stop();
        store.getState().toggleEnabled();
        expect(heard).toHaveBeenCalledTimes(2);
    });
});

describe('lyric_fallback_enabled in the settings bundle', () => {
    it('goes in the bundle, under the lyrics group, as a boolean', async () => {
        await loadStore();
        const { SETTING_DESTINATIONS } = await import('@/services/settingsTransfer/settingDestinations');
        expect(SETTING_DESTINATIONS[KEY]).toMatchObject({ to: 'bundle', group: 'lyrics', type: 'boolean' });
    });

    it('is read out of storage and written back as the store reads it', async () => {
        await loadStore({ [KEY]: 'false' });
        const { readStoredSetting, encodeStoredSetting } = await import('@/services/settingsTransfer/settingsBundle');
        expect(readStoredSetting(KEY, 'boolean')).toBe(false);
        expect(encodeStoredSetting(KEY, true)).toBe('true');
        expect(encodeStoredSetting(KEY, 'yes')).toBeNull();
    });

    it('says so when the listener turns it on or off (the settings toggle, the command palette), and not when set quietly', async () => {
        const store = await loadStore();
        const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');
        const i18n = (await import('@/i18n/config')).default;
        const said = () => useStatusMessageStore.getState().message;

        store.getState().setEnabled(false);
        expect(said()).toBeNull();

        store.getState().toggleEnabled();
        expect(store.getState().enabled).toBe(true);
        expect(said()).toMatchObject({ type: 'info', text: i18n.t('notifications.lyricFallbackOn') });

        store.getState().handleToggleEnabled(false);
        expect(storage.get(KEY)).toBe('false');
        expect(said()).toMatchObject({ type: 'info', text: i18n.t('notifications.lyricFallbackOff') });
        expect(i18n.t('notifications.lyricFallbackOff')).not.toBe('notifications.lyricFallbackOff');
    });
});
