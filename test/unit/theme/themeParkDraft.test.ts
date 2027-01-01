import { describe, expect, it } from 'vitest';
import {
    editThemeWordColors,
    isDualThemeNameValid,
    isThemeNameValid,
    getTargetProvider,
    normalizeThemeParkDualTheme,
    patchDualThemeMode,
    patchDualThemeShared,
    THEME_NAME_MAX_LENGTH,
} from '@/components/modal/theme-park/themeParkDraft';
import type { DualTheme } from '@/types';

// test/unit/theme/themeParkDraft.test.ts

const buildDualTheme = (overrides: Partial<DualTheme> = {}): DualTheme => ({
    light: {
        name: 'Light',
        backgroundColor: '#fff8e7',
        primaryColor: '#1c1917',
        accentColor: '#ea580c',
        secondaryColor: '#44403c',
        fontStyle: 'sans',
        animationIntensity: 'normal',
    },
    dark: {
        name: 'Dark',
        backgroundColor: '#09090b',
        primaryColor: '#f4f4f5',
        accentColor: '#f97316',
        secondaryColor: '#71717a',
        fontStyle: 'sans',
        animationIntensity: 'normal',
    },
    ...overrides,
});

describe('themeParkDraft', () => {
    it('pins the displayed colour of each side separately when a word is renamed', () => {
        const create = (color: string) => [{ word: 'summer', color }];
        const base = buildDualTheme();
        const draft = {
            light: { ...base.light, provider: 'Melanin', wordColors: create('#224466') },
            dark: { ...base.dark, provider: 'Melanin', wordColors: create('#aaccee') },
        };
        const visible = {
            light: { ...draft.light, wordColors: create('#116699') },
            dark: { ...draft.dark, wordColors: create('#77ccff') },
        };
        const renamed = editThemeWordColors(draft, 'dark', { kind: 'update', index: 0, patch: { word: 'ocean' } }, visible);
        expect(renamed.light.wordColors).toEqual([{ word: 'ocean', color: '#116699', manual: true }]);
        expect(renamed.dark.wordColors).toEqual([{ word: 'ocean', color: '#77ccff', manual: true }]);
    });

    it('keeps separate local palettes through a word edit, removal and a save', () => {
        const theme = buildDualTheme();
        theme.light.wordColors = [{ word: 'late summer', color: '#224466' }, { word: '海', color: '#006699' }];
        theme.dark.wordColors = [{ word: 'late summer', color: '#aaccee' }, { word: '海', color: '#99ccff' }];
        const recolored = editThemeWordColors(theme, 'light', { kind: 'update', index: 0, patch: { color: '#113355' } });
        const renamed = editThemeWordColors(recolored, 'dark', { kind: 'update', index: 0, patch: { word: '寒露' } });
        const result = normalizeThemeParkDualTheme(editThemeWordColors(renamed, 'dark', { kind: 'remove', index: 1 }), 'ai');
        expect(result.light.wordColors).toEqual([{ word: '寒露', color: '#113355' }]);
        expect(result.dark.wordColors).toEqual([{ word: '寒露', color: '#aaccee' }]);
    });

    it('still edits a shared palette together without overwriting unrelated imported entries', () => {
        const added = editThemeWordColors(buildDualTheme(), 'dark', { kind: 'add', color: '#336699' });
        const both = editThemeWordColors(added, 'light', { kind: 'update', index: 0, patch: { word: '海', color: '#6699aa' } });
        expect(both.light.wordColors).toEqual(both.dark.wordColors);
        both.light.wordColors = [{ word: '海岸', color: '#114477' }];
        expect(editThemeWordColors(both, 'dark', { kind: 'remove', index: 0 }).light).toEqual(both.light);
    });

    it('stamps the provider of the edit target', () => {
        expect(getTargetProvider('custom')).toBe('Custom');
        expect(getTargetProvider('ai')).toBe('AI');

        const custom = normalizeThemeParkDualTheme(buildDualTheme(), 'custom');
        expect(custom.light.provider).toBe('Custom');
        expect(custom.dark.provider).toBe('Custom');

        const ai = normalizeThemeParkDualTheme(buildDualTheme(), 'ai');
        expect(ai.light.provider).toBe('AI');
    });

    it('keeps an existing provider rather than overwriting it', () => {
        const seeded = buildDualTheme();
        seeded.light.provider = 'Google Gemini';
        seeded.dark.provider = 'Google Gemini';

        expect(normalizeThemeParkDualTheme(seeded, 'custom').light.provider).toBe('Google Gemini');
    });

    it('fills the metadata a half-typed draft is missing', () => {
        const draft = buildDualTheme();
        draft.light.name = '   ';

        const normalized = normalizeThemeParkDualTheme(draft, 'custom');
        expect(normalized.light.name).toBe('Theme Park Light');
        expect(normalized.light.wordColors).toEqual([]);
        expect(normalized.light.lyricsIcons).toEqual([]);
        expect(normalized.light.description).toBe('');
    });

    it('falls back to the session baseline for an invalid hex value', () => {
        const baseline = buildDualTheme();
        const draft = buildDualTheme();
        draft.dark.accentColor = '#f9';

        const normalized = normalizeThemeParkDualTheme(draft, 'ai', baseline);
        expect(normalized.dark.accentColor).toBe(baseline.dark.accentColor);
    });

    it('validates theme names on both sides', () => {
        expect(isThemeNameValid('Sunset')).toBe(true);
        expect(isThemeNameValid('   ')).toBe(false);
        expect(isThemeNameValid('x'.repeat(THEME_NAME_MAX_LENGTH + 1))).toBe(false);

        expect(isDualThemeNameValid(buildDualTheme())).toBe(true);
        expect(isDualThemeNameValid(buildDualTheme({ dark: { ...buildDualTheme().dark, name: '' } }))).toBe(false);
    });

    it('patches one mode without touching the other', () => {
        const patched = patchDualThemeMode(buildDualTheme(), 'dark', { accentColor: '#123456' });

        expect(patched.dark.accentColor).toBe('#123456');
        expect(patched.light.accentColor).toBe('#ea580c');
    });

    it('patches song-level fields on both modes at once', () => {
        const patched = patchDualThemeShared(buildDualTheme(), {
            wordColors: [{ word: 'summer', color: '#ea580c' }],
            lyricsIcons: ['Sun'],
        });

        expect(patched.light.wordColors).toEqual(patched.dark.wordColors);
        expect(patched.light.lyricsIcons).toEqual(['Sun']);
        expect(patched.dark.lyricsIcons).toEqual(['Sun']);
    });
});
