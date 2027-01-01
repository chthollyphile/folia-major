import type { Line, Theme, Word } from '../../types';
import { keepsWholePhrases } from '../../utils/aiThemeDecorations';
import { splitLyricGraphemes } from '../../utils/lyrics/graphemeTiming';
import { MAX_LYRIC_UNITS, type LyricPalette } from '../../services/localTheme/lyricPalette';
import { buildWordColorRangesFromMatchers, prepareWordColorMatchers, type WordColorRange } from './wordColoring';

// One shared UTF-16 lookup for all animation styles. Never attach the lyric positions to a saved theme.
export type LineKey = number | Line;
export interface LyricColors {
    hasLine?(line: Line): boolean;
    getColor(line: LineKey, offset: number): string | undefined;
    getRanges(line: LineKey): WordColorRange[];
}

export { colorsOf, bindLyricColors } from './lyricColorScope';

// The selected phrases stay intact; the two themes use the same occurrence numbers.
export function mapLyricOffsets(lines: readonly Line[], paint?: LyricPalette) {
    const rows = new Map<Line, number>();
    const starts = new Uint32Array(lines.length);
    let size = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        rows.set(line, i);
        starts[i] = size;
        size += line.fullText.length + 1;
        if (size > MAX_LYRIC_UNITS + 1) return;
    }
    const positions = new Uint32Array(size);
    if (paint) {
        for (let i = 0; i < paint.starts.length; i++) positions.fill(i + 1, paint.starts[i], paint.ends[i]);
    }
    return { lines, rows, starts, positions, paint };
}

type Offsets = NonNullable<ReturnType<typeof mapLyricOffsets>>;

// These are already contrast-corrected SDK colours, including original protected spans.
export const lyricSwatches = (paint: LyricPalette, side: 'light' | 'dark') =>
    Array.from(paint.indices, index => paint[side][index]);

const isLocked = (paint: LyricPalette, index: number, side: 'light' | 'dark') =>
    Boolean(paint.locked && (paint.locked[index] & (side === 'light' ? 1 : 2)));

const EMPTY: WordColorRange[] = [];

/** Reuse the source positions across slider moves. Keywords supply the fallback until the worker replies. */
export function buildLyricColors(
    offsets: Offsets, entries: Theme['wordColors'], swatches?: string[], percent = 100,
    side: 'light' | 'dark' = 'dark', preserveKeywords = keepsWholePhrases(entries),
): LyricColors {
    const { rows, positions, lines, starts, paint } = offsets;
    const limit = Math.ceil((paint?.count ?? 0) * percent / 100);
    // Resolve conflicts within each layer first. A manual subphrase overrides just those offsets.
    const valid = entries?.filter(Boolean) ?? [];
    const automatic = prepareWordColorMatchers(valid.filter(entry => !entry.manual && (!paint || preserveKeywords)), true, preserveKeywords);
    const manual = prepareWordColorMatchers(valid.filter(entry => entry.manual));
    const overrides = automatic.length || manual.length ? new Map<number, string>() : undefined;
    if (overrides) for (const matchers of [automatic, manual]) {
        if (!matchers.length) continue;
        lines.forEach((line, i) => {
            for (const range of buildWordColorRangesFromMatchers(line.fullText, matchers)) {
                for (let offset = range.startOffset; offset < range.endOffset; offset++) overrides.set(starts[i] + offset, range.color);
            }
        });
    }
    const rowOf = (line: LineKey) => typeof line === 'number' ? line : rows.get(line) ?? -1;
    const lookup = (at: number) => {
        const index = positions[at] - 1;
        if (paint?.locked && index >= 0) {
            return isLocked(paint, index, side) || paint.ranks[index] < limit ? swatches?.[index] : undefined;
        }
        return overrides?.get(at) ?? (paint && index >= 0 && paint.ranks[index] < limit ? swatches?.[index] : undefined);
    };
    const cache: WordColorRange[][] = [];
    const result: LyricColors = {
        hasLine: line => rows.has(line),
        getColor(line, offset) {
            const row = rowOf(line);
            return offset >= 0 && offset < lines[row]?.fullText.length ? lookup(starts[row] + offset) : undefined;
        },
        getRanges(line) {
            const row = rowOf(line);
            if (!lines[row]) return EMPTY;
            if (cache[row]) return cache[row];
            const ranges: WordColorRange[] = [];
            const start = starts[row];
            let i = 0;
            while (i < lines[row].fullText.length) {
                const color = lookup(start + i);
                const from = i++;
                if (!color) continue;
                while (i < lines[row].fullText.length && lookup(start + i) === color) i++;
                ranges.push({ startOffset: from, endOffset: i, color, priority: i - from });
            }
            cache[row] = ranges;
            return ranges;
        },
    };
    for (let i = 0; i < lines.length; i++) result.getRanges(i);
    return result;
}

/** One timed word can contain several semantic colours. Preserve its timing and geometry. */
export function wordPaint(colors: LyricColors, line: Line, words: readonly Word[]) {
    const glyphs = words.map(word => splitLyricGraphemes(word.text));
    const mapped = fragmentColors(colors, line, glyphs.flat());
    let cursor = 0;
    return glyphs.map(chars => {
        const values = mapped.slice(cursor, cursor + chars.length);
        cursor += chars.length;
        const color = values.find(Boolean);
        return { color, glyphs: color && values.some((value, i) => value !== color && chars[i].trim()) ? values : undefined };
    });
}

/** Align display fragments to the original stream once, consuming repeated text in order and skipping omitted spaces. */
export function fragmentColors(colors: LyricColors, line: Line, parts: readonly string[]) {
    const content = (text: string) => text.replace(/[\s\p{P}]/gu, '');
    // If letters are missing, a repeated syllable cannot be assigned safely to either occurrence.
    if (content(parts.join('')) !== content(line.fullText)) return parts.map(() => undefined);
    let cursor = 0;
    return parts.map(text => {
        let color: string | undefined;
        for (const char of text) {
            if (/[\s\p{P}]/u.test(char)) continue;
            while (cursor < line.fullText.length && /[\s\p{P}]/u.test(line.fullText[cursor])) cursor++;
            if (!line.fullText.startsWith(char, cursor)) continue;
            color ??= colors.getColor(line, cursor);
            cursor += char.length;
        }
        return color;
    });
}
