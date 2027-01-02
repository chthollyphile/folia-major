// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/theme/aiThemeDecorationsSettings.test.ts
// The two independent lyric-decoration switches: fresh defaults, the old combined value as a
// one-time default for both, and reloading after changing only one of them.

const loadStore = async () => {
    vi.resetModules();
    return import('@/stores/useThemeSettingsStore');
};

beforeEach(() => { localStorage.clear(); });
afterEach(() => { localStorage.clear(); vi.resetModules(); });

describe('theme lyric decoration switches', () => {
    it('defaults both switches to on for a fresh install', async () => {
        const { useThemeSettingsStore } = await loadStore();
        const state = useThemeSettingsStore.getState();
        expect(state.aiThemeWordColorsEnabled).toBe(true);
        expect(state.aiThemeLyricsIconsEnabled).toBe(true);
    }, 30000);

    it('uses the old combined switch as the initial value for both until they are set separately', async () => {
        localStorage.setItem('ai_theme_decorations_enabled', 'false');
        let { useThemeSettingsStore } = await loadStore();
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(false);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);

        useThemeSettingsStore.getState().handleToggleAiThemeWordColors(true);
        expect(localStorage.getItem('ai_theme_word_colors_enabled')).toBe('true');
        expect(localStorage.getItem('ai_theme_lyrics_icons_enabled')).toBeNull();
        ({ useThemeSettingsStore } = await loadStore());
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);

        useThemeSettingsStore.getState().handleToggleAiThemeLyricsIcons(true);
        ({ useThemeSettingsStore } = await loadStore());
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(true);
    }, 30000);

    it('keeps the two saved values independent', async () => {
        let { useThemeSettingsStore } = await loadStore();
        useThemeSettingsStore.getState().handleToggleAiThemeLyricsIcons(false);
        ({ useThemeSettingsStore } = await loadStore());
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);
    }, 30000);
});
