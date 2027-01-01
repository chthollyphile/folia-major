import type { DualTheme, LyricPaintSettings, Theme } from '../types';
import { MELANIN_PROVIDER, showMelaninPalette } from './melaninChroma';

// src/utils/aiThemeDecorations.ts
// The two lyric decoration switches (under the AI settings) hide keyword colours and lyric icons
// independently, without changing the theme's own colours or name.

export { MELANIN_PROVIDER };

// Only callers editing or displaying the song's AI slot may opt into filling its uncoloured lyrics.
export const canFillAiLyrics = ({ provider }: Theme) => Boolean(typeof provider === 'string' && provider && !provider.startsWith('mod:') && ![MELANIN_PROVIDER, 'Built-in', 'Custom'].includes(provider));

export const DEFAULT_MELANIN_HIGHLIGHT = 25;

// Only the visible array owns this metadata. A theme export or a structured clone cannot carry it.
const paintSettings = new WeakMap<NonNullable<Theme['wordColors']>, LyricPaintSettings>();
export const lyricPaintSettings = (theme: Theme) => theme.wordColors && paintSettings.get(theme.wordColors);

export const keepsWholePhrases = (entries: Theme['wordColors']) => {
    const settings = entries && paintSettings.get(entries);
    return !!(settings?.selection || settings?.fill);
};

// The desktop OBS source gets an already decorated core palette via JSON. Restore its scope exactly once.
export const restoreLyricPaint = (theme: Theme, settings?: LyricPaintSettings): Theme => {
    if (!settings || (settings.fill ? !canFillAiLyrics(theme) : theme.provider !== MELANIN_PROVIDER)) return theme;
    const core = Array.isArray(theme.wordColors) ? [...theme.wordColors] : [];
    paintSettings.set(core, settings);
    return { ...theme, wordColors: core };
};

export const normalizeMelaninHighlightPercent = (value: unknown) => (
    typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : DEFAULT_MELANIN_HIGHLIGHT
);

// The SDK lists words in descending relevance. Limit the visible copy so a slider change never rewrites a theme.
export const applyAiThemeDecorationPreference = (theme: Theme, wordColors: boolean, lyricsIcons: boolean, percent = 100, chroma = 0, pair?: DualTheme, side?: 'light' | 'dark', aiSlot = false): Theme => {
    const model = pair?.extensions?.melanin;
    const selection = side && model?.selection?.[side];
    if (theme.provider === MELANIN_PROVIDER && side) theme = showMelaninPalette(theme, model, side, chroma);
    const colors = Array.isArray(theme.wordColors) ? theme.wordColors : [];
    const total = colors.length;
    const melanin = theme.provider === MELANIN_PROVIDER;
    const full = melanin && selection !== 'words' && pair && side;
    const density = full ? Math.min(1, percent / DEFAULT_MELANIN_HIGHLIGHT) : percent / 100;
    const limit = !wordColors ? 0 : melanin ? Math.ceil(total * density) : total;
    const keepWordColors = (theme.wordColors == null || colors === theme.wordColors) && limit >= total;
    const keepLyricsIcons = lyricsIcons || !theme.lyricsIcons?.length;
    const visible = keepWordColors && keepLyricsIcons ? theme : {
        ...theme,
        ...(keepWordColors ? {} : { wordColors: wordColors ? colors.filter((entry: { manual?: true } | null, i) => i < limit || entry?.manual) : [] }),
        ...(keepLyricsIcons ? {} : { lyricsIcons: [] }),
    };
    if (!melanin) {
        if (!wordColors || !aiSlot || !pair || !side || !canFillAiLyrics(theme)) return visible;
        const source = ({ primaryColor, backgroundColor, wordColors }: Theme) => ({ primaryColor, backgroundColor, wordColors });
        return restoreLyricPaint(visible, {
            light: pair.light.backgroundColor, dark: pair.dark.backgroundColor, side, percent, chroma,
            fill: { light: source(pair.light), dark: source(pair.dark) },
        });
    }
    if (!pair || !side || !wordColors) return visible;
    return restoreLyricPaint(visible, {
        ...(selection ? { selection } : {}),
        light: pair.light.backgroundColor, dark: pair.dark.backgroundColor, side, percent, chroma,
    });
};
