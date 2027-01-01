import type { FilledLyricColors } from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';

// Compact UTF-16 spans for transport across the worker boundary. No lyric text or embedding leaves the worker.
export type LyricPaint = {
    schemaVersion: number;
    spans: readonly { start: number; end: number; paletteIndex: number; importance: number; kind: 'word' | 'phrase' }[];
    palette: { light: readonly string[]; dark: readonly string[] };
};

export const MAX_LYRIC_UNITS = 128 * 1024;

export type LyricPalette = {
    starts: Uint32Array;
    ends: Uint32Array;
    indices: Uint32Array;
    ranks: Uint32Array;
    // One bit per side. A protected subphrase is always visible and keeps the exact saved colour.
    locked?: Uint8Array;
    count: number;
    light: readonly string[];
    dark: readonly string[];
};

const hex = /^#[0-9a-f]{6}$/i;

/** Keep occurrences distinct for context, but select all repeats of a semantic unit at the same slider position. */
export function packLyricPalette(text: string, paint: LyricPaint, filled?: FilledLyricColors): LyricPalette {
    const { spans, palette: { light, dark } } = filled ?? paint;
    const locked = filled && new Uint8Array(spans.length);
    let parent = 0;
    if (paint.schemaVersion !== 1 || light.length !== dark.length || spans.length > text.length
        || light.length > MAX_LYRIC_UNITS || !light.every(c => hex.test(c)) || !dark.every(c => hex.test(c))) {
        throw new Error('Invalid lyric palette');
    }
    const starts = new Uint32Array(spans.length);
    const ends = new Uint32Array(spans.length);
    const indices = new Uint32Array(spans.length);
    const ranks = new Uint32Array(spans.length);
    const units = new Map<string, { score: number; rank: number }>();
    const occurrences = spans.map(({ start, end, paletteIndex, importance }, i) => {
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < (ends[i - 1] ?? 0) || start >= end
            || end > text.length || !Number.isInteger(paletteIndex) || paletteIndex < 0 || paletteIndex >= light.length
            || !Number.isFinite(importance)) throw new Error('Invalid lyric span');
        // The SDK splits a semantic unit where a saved colour starts or ends. Rank the whole unit once.
        let unitStart = start;
        let unitEnd = end;
        if (filled && locked) {
            while (parent < paint.spans.length && paint.spans[parent].end <= start) parent++;
            const source = paint.spans[parent];
            if (parent >= paint.spans.length || start < source.start || end > source.end) throw new Error('Unaligned lyric fill');
            unitStart = source.start;
            unitEnd = source.end;
            const part = filled.spans[i];
            locked[i] = (part.lightSource === 'melanin' ? 0 : 1) | (part.darkSource === 'melanin' ? 0 : 2);
        }
        const key = text.slice(unitStart, unitEnd).normalize('NFC').toLowerCase().replace(/\s+/gu, ' ');
        if (/[\r\n]/u.test(text.slice(start, end))) throw new Error('Cross-line lyric span');
        const unit = units.get(key) ?? { score: importance, rank: 0 };
        unit.score = Math.max(unit.score, importance);
        if (locked?.[i] !== 3) units.set(key, unit);
        starts[i] = start;
        ends[i] = end;
        indices[i] = paletteIndex;
        return unit;
    });
    [...units.values()].sort((a, b) => b.score - a.score).forEach((unit, i) => { unit.rank = i; });
    occurrences.forEach((unit, i) => { ranks[i] = unit.rank; });
    return { starts, ends, indices, ranks, locked, count: units.size, light, dark };
}
