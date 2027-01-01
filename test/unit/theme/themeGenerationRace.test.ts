// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThemeController, type GenerateAIThemeResult } from '@/hooks/useThemeController';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { setStatusMessage, useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { FALLBACK_AI_DUAL_THEME } from '@/services/themeSanitizer';
import { asMelaninTheme } from '@/services/localTheme/melaninTheme';
import { createCoverReader } from '@/services/localTheme/songTheme';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import type { DualTheme, LyricData, SongResult } from '@/types';

// Drive the real hook and stores with deferred AI, artwork and cache IO.
const io = vi.hoisted(() => ({
    generate: vi.fn(), save: vi.fn(), cached: vi.fn(), lastDual: vi.fn(),
    lastLegacy: vi.fn(), sync: vi.fn(), colors: vi.fn(), fusion: vi.fn(),
}));
vi.mock('@/services/localTheme/modelClient', () => ({ generateLocalTheme: io.fusion }));
vi.mock('@/services/aiText', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/services/aiText')>(),
    generateThemeFromLyrics: io.generate,
}));
vi.mock('@/services/db', () => ({ saveToCache: io.save }));
vi.mock('@/services/themeCache', () => ({
    getCachedThemeState: io.cached,
    getCachedThemeStateForSong: io.cached,
    getLastDualTheme: io.lastDual,
    getLastLegacyTheme: io.lastLegacy,
}));
vi.mock('@/services/sync/syncRepository', () => ({ saveSyncedThemeForSong: io.sync }));
vi.mock('@/utils/colorExtractor', () => ({ extractColors: io.colors }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = (id: number): SongResult => ({
    id, name: `Song ${id}`, artists: [], album: { id, name: 'Album' }, durationMs: 60_000,
});
const SONG_A = song(1), SONG_B = song(2);
const theme = (name: string): DualTheme => ({
    light: { ...FALLBACK_AI_DUAL_THEME.light, name: `${name} light` },
    dark: { ...FALLBACK_AI_DUAL_THEME.dark, name: `${name} dark` },
});
const THEME_A = theme('A'), THEME_B = theme('B');
const lyrics: LyricData = {
    lines: [{ fullText: 'A lyric to color', startTime: 0, endTime: 1, words: [] }],
};
const cacheKey = (value: SongResult) => `dual_theme_${getPlaybackSongKey(value)}`;
const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

let root: Root;
let container: HTMLDivElement;
let controller: ReturnType<typeof useThemeController>;
let cache: Map<string, DualTheme>;
const Probe = () => {
    controller = useThemeController({
        defaultTheme: FALLBACK_AI_DUAL_THEME.dark, daylightTheme: FALLBACK_AI_DUAL_THEME.light,
        isDaylight: false, setDaylightPreference() {}, coverUrl: 'cover-a.png', t: key => key,
    });
    return null;
};
const mount = (source: 'ai' | 'cover' | 'fusion' = 'ai') => {
    localStorage.setItem('theme_fusion_prompt_seen', 'true');
    localStorage.setItem('theme_generation_source', source);
    act(() => root.render(createElement(Probe)));
};
const start = (value: SongResult | null = SONG_A, options = {}) => {
    let request!: Promise<GenerateAIThemeResult>;
    act(() => { request = controller.generateAITheme(lyrics, value, options); });
    return request;
};
const finish = async (request: Promise<GenerateAIThemeResult>, release: () => void) => {
    let result!: GenerateAIThemeResult;
    await act(async () => { release(); result = await request; });
    return result;
};
const visibleState = () => ({
    theme: controller.theme, source: controller.bgMode,
    hasLocalTheme: controller.themeSourceModel.hasLocalAiTheme,
    message: useStatusMessageStore.getState().message,
    lastTheme: cache.get('last_dual_theme'),
});
const restoreB = async () => {
    usePlaybackStore.setState({ currentSong: SONG_B });
    cache.set(cacheKey(SONG_B), THEME_B);
    await act(async () => { await controller.restoreCachedThemeForSong(SONG_B); });
    setStatusMessage({ type: 'info', text: 'Song B is current' });
};

beforeEach(() => {
    Object.values(io).forEach(mock => mock.mockReset());
    localStorage.clear();
    cache = new Map();
    io.save.mockImplementation(async (key: string, value: DualTheme) => { cache.set(key, value); });
    io.cached.mockImplementation(async (value: SongResult) => {
        const cached = cache.get(cacheKey(value));
        return cached ? { kind: 'dual', theme: cached } : { kind: 'none' };
    });
    io.lastDual.mockResolvedValue(null);
    io.lastLegacy.mockResolvedValue(null);
    io.sync.mockResolvedValue(undefined);
    io.colors.mockResolvedValue(['#2288cc']);
    usePlaybackStore.setState({ currentSong: SONG_A });
    useStatusMessageStore.setState({ message: null });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    usePlaybackStore.setState({ currentSong: null });
    vi.restoreAllMocks();
});

describe('theme generation request ownership', () => {
    it('reuses a successful palette, retries empty reads and keeps the next cover separate', async () => {
        const first = createCoverReader('first.png');
        io.colors.mockResolvedValueOnce([]).mockResolvedValueOnce(['#abcdef']).mockResolvedValueOnce(['#123456']);
        expect(await first()).toEqual([]);
        expect(await first()).toEqual(['#abcdef']);
        expect(await first()).toEqual(['#abcdef']);
        expect(await createCoverReader('second.png')()).toEqual(['#123456']);
        expect(io.colors).toHaveBeenCalledTimes(3);
    });

    it('retains generation history after a stage detour restores only the playback snapshot', async () => {
        mount('fusion');
        io.fusion.mockResolvedValue({ theme: THEME_A });
        await finish(start(), () => {});
        act(() => usePlaybackStore.setState({ currentSong: SONG_B }));
        expect(controller.themeSourceModel.canVary).toBe(false);
        await finish(start(SONG_B), () => {});
        act(() => usePlaybackStore.setState({ currentSong: SONG_A }));
        expect(controller.themeSourceModel.canVary).toBe(true);
    });

    it('offers variations by song even when the displayed theme is pinned to the previous song', async () => {
        localStorage.setItem('theme_auto_switch_enabled', 'false');
        mount('fusion');
        io.fusion.mockResolvedValue({ theme: THEME_A });
        await finish(start(), () => {});
        expect(controller.themeSourceModel.canVary).toBe(true);
        await act(async () => {
            usePlaybackStore.setState({ currentSong: SONG_B });
            await controller.restoreCachedThemeForSong(SONG_B);
        });
        expect(controller.themeSourceModel.canVary).toBe(false);
        expect(controller.theme.name).toBe('A dark');
        await act(async () => {
            usePlaybackStore.setState({ currentSong: SONG_A });
            await controller.restoreCachedThemeForSong(SONG_A);
        });
        expect(controller.themeSourceModel.canVary).toBe(true);
    });

    it('applying only Malvi colors to an existing palette does not consume the original Melanin prediction', async () => {
        mount('fusion');
        const edited = asMelaninTheme(THEME_A, { light: [], dark: [] });
        await act(async () => { controller.saveEditedAiDualTheme(edited, SONG_A); });
        expect(controller.themeSourceModel.canVary).toBe(false);
        io.fusion.mockResolvedValue({ theme: THEME_A });
        await finish(start(), () => {});
        expect(io.fusion.mock.calls[0][0].seed).toBeUndefined();
        expect(controller.themeSourceModel.canVary).toBe(true);
    });

    it('does not copy the pinned song’s generation history into a different song via a Malvi edit', async () => {
        localStorage.setItem('theme_auto_switch_enabled', 'false');
        mount('fusion');
        // Keep the worker boundary intact. In jsdom the SDK would fetch weights from a development server.
        const palette = (accent: string) => ({ keys: [], saved: [accent], raw: [accent], normal: [accent], vivid: [accent] });
        const palettes = { light: palette(THEME_A.light.accentColor), dark: palette(THEME_A.dark.accentColor) };
        io.fusion.mockResolvedValue({
            theme: THEME_A, melanin: { generated: true, seed: 0, level: 50, titleOnly: false, palettes },
        });
        await finish(start(), () => {});
        expect(controller.aiTheme?.extensions?.melanin).toMatchObject({ generated: true, seed: 0, palettes });
        await act(async () => {
            usePlaybackStore.setState({ currentSong: SONG_B });
            await controller.restoreCachedThemeForSong(SONG_B);
        });
        const edited = asMelaninTheme(controller.aiTheme!, { light: [], dark: [] });
        await act(async () => { controller.saveEditedAiDualTheme(edited, SONG_B); });
        expect(controller.themeSourceModel.canVary).toBe(false);
        await finish(start(SONG_B), () => {});
        expect(io.fusion.mock.calls[1][0].seed).toBeUndefined();
    });

    it('uses the original once per song and a fresh nonzero seed only for a manual reroll', async () => {
        mount('fusion');
        io.fusion.mockResolvedValue({ theme: THEME_A });
        const run = async (song: SongResult) => finish(start(song), () => {});
        await run(SONG_A);
        expect(controller.themeSourceModel.canVary).toBe(true);
        await run(SONG_A);
        await run(SONG_A);
        usePlaybackStore.setState({ currentSong: SONG_B });
        await run(SONG_B);
        const seeds = io.fusion.mock.calls.map(([request]) => request.seed);
        expect(seeds[0]).toBeUndefined();
        expect(seeds[3]).toBeUndefined();
        expect(io.colors).toHaveBeenCalledTimes(1);
        for (const seed of seeds.slice(1, 3)) {
            expect(Number.isInteger(seed)).toBe(true);
            expect(seed).toBeGreaterThan(0);
            expect(seed).toBeLessThanOrEqual(0xffffffff);
        }
        expect(io.generate).not.toHaveBeenCalled();
    });

    it('drops a theme whose cache lookup finished after a different song was restored', async () => {
        mount('fusion');
        const task = deferred<{ kind: 'dual'; theme: DualTheme }>();
        io.cached.mockReturnValueOnce(task.promise);
        const late = controller.restoreCachedThemeForSong(SONG_A);
        await restoreB();
        const before = visibleState();
        await act(async () => {
            task.resolve({ kind: 'dual', theme: asMelaninTheme(THEME_A) });
            await late;
        });
        expect(visibleState()).toEqual(before);
    });

    it('settles a missing-key fallback even when IndexedDB cannot store it', async () => {
        mount();
        io.generate.mockRejectedValueOnce(new Error('OpenAI API key not configured'));
        io.save.mockRejectedValueOnce(new Error('Quota exceeded'));
        expect(await finish(start(), () => {})).toEqual({ status: 'failed' });
        expect(controller.isGeneratingTheme).toBe(false);
        expect(useStatusMessageStore.getState().message?.text).toBe('status.themeSaveFailed');
        expect(io.sync).not.toHaveBeenCalled();
    });

    it('uses just the primary cover color and keeps a late local result in its own cache', async () => {
        const task = deferred<{ theme: DualTheme }>();
        io.fusion.mockReturnValueOnce(task.promise);
        io.colors.mockResolvedValueOnce(['#2288cc', '#448822']);
        mount('fusion');
        const request = start();
        await restoreB();
        const before = visibleState();
        expect(await finish(request, () => task.resolve({ theme: THEME_A }))).toEqual({ status: 'generated', applied: false });
        expect(io.fusion).toHaveBeenCalledWith({
            song: { lyrics: 'A lyric to color', title: SONG_A.name, instrumental: false }, primary: '#2288cc', chroma: 50, capture: true,
        });
        expect(cache.get(cacheKey(SONG_A))).toEqual(asMelaninTheme(THEME_A));
        expect(visibleState()).toEqual(before);
        expect(io.sync).toHaveBeenCalledExactlyOnceWith(SONG_A, asMelaninTheme(THEME_A), 'manual');
        expect(io.generate).not.toHaveBeenCalled();
    });

    it('can generate from a title despite unreadable artwork, respecting custom preference and animation', async () => {
        io.fusion.mockResolvedValueOnce({ theme: THEME_A });
        io.colors.mockRejectedValueOnce(new Error('unavailable cover'));
        localStorage.setItem('custom_theme_preferred', 'true');
        localStorage.setItem('theme_animation_intensity', 'calm');
        mount('fusion');
        await act(async () => { await controller.generateAITheme(null, { ...SONG_A, isPureMusic: true }); });
        expect(io.fusion).toHaveBeenCalledWith({
            song: { lyrics: '', title: SONG_A.name, instrumental: true }, primary: undefined, chroma: 50, capture: true,
        });
        expect(controller.bgMode).toBe('custom');
        expect(controller.aiTheme?.dark.animationIntensity).toBe('calm');
        expect(io.generate).not.toHaveBeenCalled();
    });

    it('falls back locally on worker failure, without fetching a second palette or calling AI', async () => {
        io.fusion.mockRejectedValueOnce(new Error('missing weights'));
        mount('fusion');
        expect(await finish(start(), () => {})).toEqual({ status: 'failed' });
        expect(controller.theme.provider).toBe('Built-in');
        expect(cache.size).toBe(0);
        expect(controller.themeGenerationSource).toBe('fusion');
        expect(useStatusMessageStore.getState().message?.text).toBe('status.fusionFallback');
        expect(io.colors).toHaveBeenCalledTimes(1);
        expect(io.sync).not.toHaveBeenCalled();
        expect(io.generate).not.toHaveBeenCalled();
    });

    it('a manual edit retires an in-flight result for that song before it can overwrite either cache', async () => {
        const task = deferred<{ theme: DualTheme }>();
        io.fusion.mockReturnValueOnce(task.promise);
        mount('fusion');
        const request = start(SONG_A, { source: 'auto' });
        await act(async () => { controller.saveEditedAiDualTheme(asMelaninTheme(THEME_B), SONG_A); });
        const before = visibleState();
        expect(await finish(request, () => task.resolve({ theme: THEME_A }))).toEqual({ status: 'generated', applied: false });
        expect(visibleState()).toEqual(before);
        expect(cache.get(cacheKey(SONG_A))?.dark.name).toBe('B dark');
        expect(io.sync).toHaveBeenCalledExactlyOnceWith(SONG_A, cache.get(cacheKey(SONG_A)), 'edited');
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('retains the edited theme, its cache and the last theme after a failed local retry', async () => {
        mount('fusion');
        await act(async () => { controller.saveEditedAiDualTheme(asMelaninTheme(THEME_A), SONG_A); });
        const before = new Map(cache);
        io.fusion.mockRejectedValueOnce(new Error('offline'));
        expect(await finish(start(), () => {})).toEqual({ status: 'failed' });
        expect(controller.theme.name).toBe('A dark');
        expect(cache).toEqual(before);
        expect(cache.get(cacheKey(SONG_A))?.dark.provider).toBe('Melanin');
        expect(cache.get('last_dual_theme')?.light.provider).toBe('Melanin');
        expect(io.sync).toHaveBeenCalledExactlyOnceWith(SONG_A, cache.get(cacheKey(SONG_A)), 'edited');
    });

    it('caches a late manual result for A without overwriting B’s restored theme or status', async () => {
        const generated = deferred<DualTheme>();
        io.generate.mockReturnValueOnce(generated.promise);
        mount();
        const request = start();
        expect(controller.isGeneratingTheme).toBe(true);
        await restoreB();
        const before = visibleState();

        expect(await finish(request, () => generated.resolve(THEME_A))).toEqual({ status: 'generated', applied: false });
        expect(visibleState()).toEqual(before);
        expect(cache.get(cacheKey(SONG_A))?.dark.name).toBe('A dark');
        expect(io.sync).toHaveBeenCalledWith(SONG_A, expect.anything(), 'manual');
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it.each(['ai', 'cover', 'fusion'] as const)('respects shouldApply=false for %s, including the current-song cache indicator', async source => {
        const generated = deferred<DualTheme>(), colors = deferred<string[]>();
        io.generate.mockReturnValueOnce(generated.promise);
        io.fusion.mockResolvedValueOnce({ theme: THEME_A });
        io.colors.mockReturnValueOnce(colors.promise);
        mount(source);
        const request = start(SONG_A, { source: 'auto', shouldApply: () => false });
        setStatusMessage({ type: 'info', text: 'Keep current state' });
        const before = visibleState();

        const result = await finish(request, () => {
            if (source === 'ai') generated.resolve(THEME_A);
            else colors.resolve(['#2288cc']);
        });
        expect(result).toEqual({ status: 'generated', applied: false });
        expect(visibleState()).toEqual(before);
        expect(cache.has(cacheKey(SONG_A))).toBe(true);
        if (source === 'fusion') expect(io.sync).toHaveBeenCalledExactlyOnceWith(SONG_A, asMelaninTheme(THEME_A), 'auto');
        expect(controller.themeSourceModel.canVary).toBe(source === 'fusion');
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('does not apply an old missing-key cover fallback after B is restored', async () => {
        const colors = deferred<string[]>();
        io.generate.mockRejectedValueOnce(new Error('OpenAI API key not configured'));
        io.colors.mockReturnValueOnce(colors.promise);
        mount();
        const request = start();
        await act(async () => { await Promise.resolve(); });
        expect(io.colors).toHaveBeenCalledWith('cover-a.png', 5);
        await restoreB();
        const before = visibleState();

        expect(await finish(request, () => colors.resolve(['#2288cc']))).toEqual({ status: 'generated', applied: false });
        expect(visibleState()).toEqual(before);
        expect(cache.get(cacheKey(SONG_A))?.dark.provider).toBe('Built-in');
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('ignores an old failure when playback changes before the hook renders again', async () => {
        const generated = deferred<DualTheme>();
        io.generate.mockReturnValueOnce(generated.promise);
        mount();
        const request = start();
        setStatusMessage({ type: 'info', text: 'Song B is current' });
        const before = visibleState();

        const result = await finish(request, () => {
            usePlaybackStore.setState({ currentSong: SONG_B });
            generated.reject(new Error('Network unavailable'));
        });
        expect(result).toEqual({ status: 'failed' });
        expect(visibleState()).toEqual(before);
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('checks the song again after saving the generated theme finishes', async () => {
        const saved = deferred<void>();
        io.generate.mockResolvedValueOnce(THEME_A);
        io.save.mockImplementationOnce(async (key: string, value: DualTheme) => {
            await saved.promise;
            cache.set(key, value);
        });
        mount();
        const request = start();
        await act(async () => { await Promise.resolve(); });
        expect(io.save).toHaveBeenCalledWith(cacheKey(SONG_A), expect.anything(), { requireSuccess: true });
        usePlaybackStore.setState({ currentSong: SONG_B });
        setStatusMessage({ type: 'info', text: 'Song B is current' });
        const before = visibleState();

        expect(await finish(request, () => saved.resolve())).toEqual({ status: 'generated', applied: false });
        expect(visibleState()).toEqual(before);
        expect(cache.get(cacheKey(SONG_A))?.dark.name).toBe('A dark');
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('can apply the pending A result after switching A → B → A', async () => {
        const generated = deferred<DualTheme>();
        io.generate.mockReturnValueOnce(generated.promise);
        mount();
        const request = start();
        usePlaybackStore.setState({ currentSong: SONG_B });
        usePlaybackStore.setState({ currentSong: { ...SONG_A } });

        expect(await finish(request, () => generated.resolve(THEME_A))).toEqual({ status: 'generated', applied: true });
        expect(controller.theme.name).toBe('A dark');
        expect(controller.themeSourceModel.hasLocalAiTheme).toBe(true);
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('does not confuse equal song ids from different providers', async () => {
        const generated = deferred<DualTheme>();
        const otherProvider: SongResult = {
            ...SONG_A, sourceRef: { kind: 'online', providerId: 'qq', mediaId: String(SONG_A.id) },
        };
        io.generate.mockReturnValueOnce(generated.promise);
        mount();
        const request = start();
        usePlaybackStore.setState({ currentSong: otherProvider });
        setStatusMessage({ type: 'info', text: 'QQ song is current' });
        const before = visibleState();

        expect(await finish(request, () => generated.resolve(THEME_A))).toEqual({ status: 'generated', applied: false });
        expect(visibleState()).toEqual(before);
        expect(cache.has(cacheKey(SONG_A))).toBe(true);
        expect(cache.has(cacheKey(otherProvider))).toBe(false);
        expect(controller.isGeneratingTheme).toBe(false);
    });

    it('applies a current-song result, skips a duplicate in flight, and allows another request after completion', async () => {
        const generated = deferred<DualTheme>();
        io.generate.mockReturnValueOnce(generated.promise).mockResolvedValueOnce(THEME_A);
        mount();
        const request = start();
        let duplicate!: GenerateAIThemeResult;
        await act(async () => { duplicate = await controller.generateAITheme(lyrics, SONG_A); });
        expect(duplicate).toEqual({ status: 'skipped', reason: 'in-flight' });
        expect(io.generate).toHaveBeenCalledTimes(1);

        expect(await finish(request, () => generated.resolve(THEME_A))).toEqual({ status: 'generated', applied: true });
        expect(controller.theme.name).toBe('A dark');
        expect(controller.themeSourceModel.hasLocalAiTheme).toBe(true);
        expect(cache.get('last_dual_theme')?.dark.name).toBe('A dark');
        expect(useStatusMessageStore.getState().message).toMatchObject({ type: 'success', text: 'status.themeApplied' });
        expect(controller.isGeneratingTheme).toBe(false);
        await act(async () => { await controller.generateAITheme(lyrics, SONG_A); });
        expect(io.generate).toHaveBeenCalledTimes(2);
    });

    it('keeps loading until both songs settle and reports a failure only for the current song', async () => {
        const a = deferred<DualTheme>(), b = deferred<DualTheme>();
        io.generate.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
        mount();
        const first = start();
        usePlaybackStore.setState({ currentSong: SONG_B });
        const second = start(SONG_B);

        expect(await finish(first, () => a.resolve(THEME_A))).toEqual({ status: 'generated', applied: false });
        expect(controller.isGeneratingTheme).toBe(true);
        expect(controller.themeSourceModel.hasLocalAiTheme).toBe(false);
        expect(await finish(second, () => b.reject(new Error('Network unavailable')))).toEqual({ status: 'failed' });
        expect(controller.isGeneratingTheme).toBe(false);
        expect(useStatusMessageStore.getState().message).toMatchObject({ type: 'error', text: 'status.themeGenerationFailed' });
    });

    it('can still generate from lyrics when there is no current song', async () => {
        io.generate.mockResolvedValueOnce(THEME_A);
        usePlaybackStore.setState({ currentSong: null });
        mount();
        let result!: GenerateAIThemeResult;
        await act(async () => { result = await controller.generateAITheme(lyrics, null); });
        expect(result).toEqual({ status: 'generated', applied: true });
        expect(controller.theme.name).toBe('A dark');
        expect(controller.themeSourceModel.hasLocalAiTheme).toBe(false);
        expect(controller.isGeneratingTheme).toBe(false);
    });
});
