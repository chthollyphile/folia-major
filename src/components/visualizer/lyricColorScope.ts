import { lyricPaintSettings, restoreLyricPaint } from '../../utils/aiThemeDecorations';
import type { Theme } from '../../types';
import type { LyricColors } from './lyricColors';

// A renderer-local array carries the index through existing theme spreads without serializing any positions.
const scopes = new WeakMap<NonNullable<Theme['wordColors']>, LyricColors>();
export const colorsOf = (entries: Theme['wordColors']) => entries && scopes.get(entries);

export function bindLyricColors(theme: Theme, colors?: LyricColors): Theme {
    if (!colors) return theme;
    const settings = lyricPaintSettings(theme);
    const wordColors = (settings && restoreLyricPaint(theme, settings).wordColors) || [...(theme.wordColors ?? [])];
    scopes.set(wordColors, colors);
    return { ...theme, wordColors };
}

let nextRevision = 0;
const revisions = new WeakMap<LyricColors, number>();

/** Styles caching painted surfaces by a string signature need to notice a new palette even with identical core keywords. */
export function lyricColorRevision(theme: Theme): number {
    const index = colorsOf(theme.wordColors);
    if (!index) return 0;
    if (!revisions.has(index)) revisions.set(index, ++nextRevision);
    return revisions.get(index) ?? 0;
}
