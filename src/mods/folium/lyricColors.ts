import { fragmentColors, wordPaint, type LyricColors } from '@/components/visualizer/lyricColors';
import type { Line } from '@/types';
import type { FoliumLyricColorRange, FoliumLyricColors, FoliumLyricWordPaint } from './contract';

// Keep the stage service live while limiting frozen projections to the current paint map.
const EMPTY: readonly never[] = Object.freeze([]);

export function createFoliumLyricColors(lines: readonly Line[], read: () => LyricColors | undefined): FoliumLyricColors {
    const ranges = new Map<number, readonly FoliumLyricColorRange[]>();
    const words = new Map<number, readonly FoliumLyricWordPaint[]>();
    let current: LyricColors | undefined;
    const lookup = (index: number) => {
        if (!Number.isInteger(index) || index < 0 || index >= lines.length) return;
        const colors = read();
        if (current !== colors) {
            current = colors;
            ranges.clear();
            words.clear();
        }
        return colors;
    };

    return Object.freeze<FoliumLyricColors>({
        getColor(index, offset) {
            return Number.isInteger(offset) ? lookup(index)?.getColor(lines[index], offset) : undefined;
        },
        getRanges(index) {
            const colors = lookup(index);
            if (!colors) return EMPTY;
            const cached = ranges.get(index);
            if (cached) return cached;
            const result = Object.freeze(colors.getRanges(lines[index]).map(({ startOffset, endOffset, color }) =>
                Object.freeze({ startOffset, endOffset, color })));
            ranges.set(index, result);
            return result;
        },
        getWordPaint(index) {
            const colors = lookup(index);
            if (!colors) return EMPTY;
            const cached = words.get(index);
            if (cached) return cached;
            const line = lines[index];
            const result = Object.freeze(wordPaint(colors, line, line.words).map(({ color, glyphs }) =>
                Object.freeze({ color, glyphs: glyphs && Object.freeze(glyphs) })));
            words.set(index, result);
            return result;
        },
        getFragmentColors(index, fragments) {
            const colors = lookup(index);
            return Object.freeze(colors ? fragmentColors(colors, lines[index], fragments) : fragments.map(() => undefined));
        },
    });
}
