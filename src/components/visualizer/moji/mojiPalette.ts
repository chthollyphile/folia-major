import type { MojiTokenKind } from './mojiCode';

// src/components/visualizer/moji/mojiPalette.ts
// The editor's colours: One Dark Pro's flat syntax palette, and the few surface colours the
// components read themselves (the window's own surfaces live in Moji.css, where they are used).
// They are the style's own, never the song's theme: an editor keeps one palette whatever plays.

export const MOJI_SYNTAX: Record<MojiTokenKind, string> = {
    keyword: '#C678DD',
    function: '#61AFEF',
    object: '#E06C75',
    property: '#56B6C2',
    string: '#E5C07B',
    value: '#98C379',
    number: '#D19A66',
    punctuation: '#8B949E',
    plain: '#E6EDF3',
};

export const MOJI_SURFACE = {
    /** The panel's power light. */
    led: '#A78BFA',
    /** The log text in the terminal, a step quieter than the code. */
    textDim: '#9CA3AF',
    /** The terminal's prompt and its check marks. */
    ok: '#98C379',
    warn: '#E5C07B',
    info: '#61AFEF',
    danger: '#FF5370',
    /** The band the minimap draws over the rows the editor has on screen. */
    minimapView: 'rgba(167, 139, 250, 0.10)',
} as const;

/** The monospace face of the editor: the reference's first, then the system's. */
export const MOJI_MONO_STACK = '"Cascadia Code", "JetBrains Mono", ui-monospace, "SFMono-Regular", Consolas, "Fira Code", "DejaVu Sans Mono", monospace';
