// Structural subset accepted by Folia. No application or Node dependencies at runtime.
export interface Theme {
    name: string;
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    backgroundColor: string;
    fontStyle: 'sans' | 'serif' | 'mono';
    animationIntensity: 'calm' | 'normal' | 'chaotic';
    provider: string;
    wordColors: { word: string; color: string }[];
    lyricsIcons: string[];
    description?: string;
}
export interface SongFields {
    lyrics?: string;
    title?: string;
    instrumental?: boolean;
}
export type Song = SongFields & (
    | { words?: readonly string[]; tokens?: never }
    | { tokens: readonly SourceToken[]; words?: never }
);
export interface Options extends ColorOptions {
    colors?: readonly string[];
    power?: number;
    calibrated?: boolean;
    /** Unsigned 32-bit integer. Omit or use 0 for the original prediction. */
    seed?: number;
    /** Range [0, 1]. Defaults to 0.6 for nonzero seeds. Zero disables variation. */
    diversity?: number;
}
export interface Result {
    theme: { light: Theme; dark: Theme };
    source: 'lyrics' | 'title' | 'builtin';
    named: boolean;
    evidence: 'ok' | 'weak' | 'empty' | 'oov' | 'none';
    guide: null | { light: string; dark: string; power: number; kind: 'safe'; role: 'background' };
}
export declare const defaultPower: number;
export declare function generate(input?: Song & Options): Result;

export declare function extractThemeColorsFromPixels(rgba: Uint8ClampedArray, count: number): string[];
export declare function segmentWords(text: string): string[];

// SDK 1.2 extension. Positions are UTF-16 half-open offsets in the caller's untrimmed source.
export interface SourceToken { readonly word:string; readonly start:number; readonly end:number; }
export interface ColorOptions {
    /** Generation chroma in [0,1]. Default 0.5. Zero reproduces the unmodified model. */
    chroma?: number;
}
export interface LyricsOptions extends ColorOptions {
    /** Default 0. The limit counts distinct selected terms. Zero is unlimited. */
    limit?: number;
    /** Inclusive. Default 0. */
    threshold?: number;
    /** Use neighboring words for occurrence colors. Default true. */
    contextual?: boolean;
    lightBackground?: string;
    darkBackground?: string;
    /** Default 3.2, range [1, 4.5]. Omitted backgrounds skip correction on that side. */
    minContrast?: number;
}
export interface LyricSpan {
    start: number;
    end: number;
    paletteIndex: number;
    /** A ranking signal in [0, 1], not a calibrated confidence. */
    importance: number;
    kind: 'word' | 'phrase';
}
export interface LyricColors {
    schemaVersion: 1;
    spans: LyricSpan[];
    palette: { light: string[]; dark: string[] };
}
export interface ExistingThemeSide {
    backgroundColor: string;
    primaryColor: string;
    wordColors?: readonly { word: string; color: string; manual?: boolean }[];
}
export interface FillOptions extends ColorOptions {
    /** Fraction of distinct unprotected units to fill. Defaults to 1. */
    highlight?: number;
    minContrast?: number;
    contextual?: boolean;
}
export type LyricColorSource = 'manual' | 'theme' | 'melanin' | 'primary';
export interface FilledLyricColors extends LyricColors {
    spans: (LyricSpan & { lightSource: LyricColorSource; darkSource: LyricColorSource })[];
}
export interface PreparedLyrics {
    rank(): { word: string; score: number }[];
    paintLyrics(options?: LyricsOptions): LyricColors;
    fillLyrics(theme: { light: ExistingThemeSide; dark: ExistingThemeSide }, options?: FillOptions): FilledLyricColors;
}
export interface Prepared extends PreparedLyrics {
    (options?: Options): Result;
}
export declare function prepare(input?: Song): Prepared;
export declare function prepareLyrics(input?: Song): PreparedLyrics;
