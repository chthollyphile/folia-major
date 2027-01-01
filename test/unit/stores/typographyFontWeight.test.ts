import { afterEach, describe, expect, it, vi } from 'vitest';
import type { useTypographySettingsStore as StoreHook } from '@/stores/useTypographySettingsStore';

// test/unit/stores/typographyFontWeight.test.ts
// 歌词与字幕字体粗细的持久化：存下的空值表示「用模式默认值」（对应内存里的 null），不是一个具体的
// 字重。store 在 import 时读一次存储，所以每个用例重新 import 一份。

const LYRICS_KEY = 'lyrics_font_weight';
const SUBTITLE_KEY = 'subtitle_font_weight';

let storage: Map<string, string>;

/** 按给定的存储内容「重启」一次：重新 import store。 */
const loadStore = async (initial: Record<string, string> = {}): Promise<typeof StoreHook> => {
    vi.resetModules();
    storage = new Map(Object.entries(initial));
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
        removeItem: (key: string) => { storage.delete(key); },
    });
    return (await import('@/stores/useTypographySettingsStore')).useTypographySettingsStore;
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('readStoredFontWeight', () => {
    it('treats an empty stored weight as the mode default (null)', async () => {
        const store = await loadStore({ [LYRICS_KEY]: '', [SUBTITLE_KEY]: '' });
        expect(store.getState().lyricsFontWeight).toBeNull();
        expect(store.getState().subtitleFontWeight).toBeNull();
    });

    it('treats a whitespace-only stored weight as the mode default (null)', async () => {
        const store = await loadStore({ [LYRICS_KEY]: '   ', [SUBTITLE_KEY]: '  ' });
        expect(store.getState().lyricsFontWeight).toBeNull();
        expect(store.getState().subtitleFontWeight).toBeNull();
    });

    it('treats an absent key as the mode default (null)', async () => {
        const store = await loadStore({});
        expect(store.getState().lyricsFontWeight).toBeNull();
        expect(store.getState().subtitleFontWeight).toBeNull();
    });

    it('reads a valid weight unchanged', async () => {
        const store = await loadStore({ [LYRICS_KEY]: '450', [SUBTITLE_KEY]: '700' });
        expect(store.getState().lyricsFontWeight).toBe(450);
        expect(store.getState().subtitleFontWeight).toBe(700);
    });

    it('still clamps out-of-range and non-numeric values as before', async () => {
        const store = await loadStore({ [LYRICS_KEY]: '5000', [SUBTITLE_KEY]: 'abc' });
        expect(store.getState().lyricsFontWeight).toBe(900);
        expect(store.getState().subtitleFontWeight).toBeNull();
    });

    it('the setter removes the key when cleared, keeping the blank-absent agreement', async () => {
        const store = await loadStore({ [LYRICS_KEY]: '450' });
        store.getState().handleSetLyricsFontWeight(null);
        expect(storage.get(LYRICS_KEY)).toBeUndefined();
        store.getState().handleSetSubtitleFontWeight(null);
        expect(storage.get(SUBTITLE_KEY)).toBeUndefined();
        // A fresh boot from that state must still read null, not 100.
        const rebooted = await loadStore({ ...Object.fromEntries(storage) });
        expect(rebooted.getState().lyricsFontWeight).toBeNull();
        expect(rebooted.getState().subtitleFontWeight).toBeNull();
    });
});
