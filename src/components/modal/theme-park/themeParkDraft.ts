import type { DualTheme, Theme } from '../../../types';
import { canFillAiLyrics, MELANIN_PROVIDER } from '../../../utils/aiThemeDecorations';
import { sanitizeDualTheme } from '../../../services/themeSanitizer';

// src/components/modal/theme-park/themeParkDraft.ts
// Pure model for the Theme Park editor: the editable field map, the metadata normalizer that keeps
// a half-typed draft renderable, and the validators the save button gates on.

export type ThemeEditTarget = 'ai' | 'custom';
export type EditableMode = 'light' | 'dark';
export type EditableColorKey = 'backgroundColor' | 'primaryColor' | 'accentColor' | 'secondaryColor';
export type ThemeParkTab = 'colors' | 'details' | 'content' | 'ai';

export type WordColorEntry = { word: string; color: string; };

export const THEME_NAME_MAX_LENGTH = 32;
export const THEME_DESCRIPTION_MAX_LENGTH = 120;
// Mirrors the sanitizer's own cap so the editor cannot build a theme it would then truncate.
export const LYRICS_ICON_LIMIT = 12;
export const WORD_COLOR_LIMIT = 40;

export const COLOR_FIELDS: Array<{ key: EditableColorKey; labelKey: string; descKey: string; }> = [
    { key: 'backgroundColor', labelKey: 'theme.bgColor', descKey: 'theme.bgColorDesc' },
    { key: 'primaryColor', labelKey: 'theme.primaryColor', descKey: 'theme.primaryColorDesc' },
    { key: 'accentColor', labelKey: 'theme.accentColor', descKey: 'theme.accentColorDesc' },
    { key: 'secondaryColor', labelKey: 'theme.secondaryColor', descKey: 'theme.secondaryColorDesc' },
];

const normalizeThemeMetadata = (theme: Theme, fallbackName: string, provider: string): Theme => ({
    ...theme,
    name: theme.name?.trim() || fallbackName,
    provider: theme.provider || provider,
    wordColors: theme.wordColors || [],
    lyricsIcons: theme.lyricsIcons || [],
    description: theme.description || '',
});

const normalizeDualThemeMetadata = (dualTheme: DualTheme, provider: string): DualTheme => ({
    ...dualTheme,
    light: normalizeThemeMetadata(dualTheme.light, 'Theme Park Light', provider),
    dark: normalizeThemeMetadata(dualTheme.dark, 'Theme Park Dark', provider),
});

export const getTargetProvider = (target: ThemeEditTarget) => (target === 'custom' ? 'Custom' : 'AI');

// Keeps an in-progress draft (empty name, missing wordColors, invalid hex) renderable without
// discarding what the user typed; the same normalizer runs again on save.
export const normalizeThemeParkDualTheme = (
    dualTheme: DualTheme,
    target: ThemeEditTarget,
    fallbackTheme?: DualTheme,
): DualTheme => {
    const provider = getTargetProvider(target);
    const normalized = normalizeDualThemeMetadata(dualTheme, provider);

    return sanitizeDualTheme(
        normalized,
        fallbackTheme ? normalizeDualThemeMetadata(fallbackTheme, provider) : normalized,
    );
};

export const isThemeNameValid = (name: string) => {
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed.length <= THEME_NAME_MAX_LENGTH;
};

export const isDualThemeNameValid = (dualTheme: DualTheme) => (
    isThemeNameValid(dualTheme.light.name ?? '') && isThemeNameValid(dualTheme.dark.name ?? '')
);

export const patchDualThemeMode = (
    dualTheme: DualTheme,
    mode: EditableMode,
    patch: Partial<Theme>,
): DualTheme => ({
    ...dualTheme,
    [mode]: { ...dualTheme[mode], ...patch },
});

// Shared edits still apply to both sides of legacy themes.
export const patchDualThemeShared = (dualTheme: DualTheme, patch: Partial<Theme>): DualTheme => ({
    ...dualTheme,
    light: { ...dualTheme.light, ...patch },
    dark: { ...dualTheme.dark, ...patch },
});

export type WordColorEdit =
    | { kind: 'add'; color: string }
    | { kind: 'remove'; index: number }
    | { kind: 'update'; index: number; patch: Partial<WordColorEntry> };

/** Keep paired words aligned without replacing one side's contrast-corrected palette with the other. */
export const editThemeWordColors = (draft: DualTheme, mode: EditableMode, edit: WordColorEdit, visible: DualTheme = draft): DualTheme => {
    const light = draft.light.wordColors ?? [];
    const dark = draft.dark.wordColors ?? [];
    const paired = light.length === dark.length && light.every(({ word }, index) => word === dark[index].word);
    const shared = paired && light.every(({ color }, index) => color === dark[index].color);

    const apply = (side: EditableMode) => {
        const theme = draft[side];
        if (side !== mode && (!paired || (edit.kind === 'update' && edit.patch.color && !shared))) return theme;
        const entries = theme.wordColors ?? [];
        const manual = theme.provider === MELANIN_PROVIDER || canFillAiLyrics(theme) ? { manual: true as const } : {};
        if (edit.kind === 'add') return { ...theme, wordColors: [...entries, { word: '', color: edit.color, ...manual }] };
        const wordColors = edit.kind === 'remove'
            ? entries.filter((_, i) => i !== edit.index)
            : entries.map((entry, i) => {
                if (i !== edit.index) return entry;
                const color = visible[side].wordColors?.[i]?.color ?? entry.color;
                return { ...entry, color, ...edit.patch, ...manual };
            });
        return { ...theme, wordColors };
    };
    return { ...draft, light: apply('light'), dark: apply('dark') };
};
