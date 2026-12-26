import type { Theme } from '../types';

// src/utils/aiThemeDecorations.ts
// The two lyric decoration switches (under the AI settings) hide keyword colours and lyric icons
// independently, without changing the theme's own colours or name.

export const applyAiThemeDecorationPreference = (theme: Theme, wordColors: boolean, lyricsIcons: boolean): Theme => {
    const keepWordColors = wordColors || !theme.wordColors?.length;
    const keepLyricsIcons = lyricsIcons || !theme.lyricsIcons?.length;
    if (keepWordColors && keepLyricsIcons) return theme;
    return {
        ...theme,
        ...(keepWordColors ? {} : { wordColors: [] }),
        ...(keepLyricsIcons ? {} : { lyricsIcons: [] }),
    };
};
