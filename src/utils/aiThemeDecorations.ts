import type { Theme } from '../types';

// src/utils/aiThemeDecorations.ts
// The theme decorations master switch (under the AI settings): off removes keyword colours and
// lyric icons, not the theme's colours or name.

export const applyAiThemeDecorationPreference = (theme: Theme, enabled: boolean): Theme => (
    enabled || (!theme.wordColors?.length && !theme.lyricsIcons?.length)
        ? theme
        : { ...theme, wordColors: [], lyricsIcons: [] }
);
