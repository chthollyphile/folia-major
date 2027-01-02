import { measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';
import type { Line, Theme } from '../../../types';
import { splitLyricGraphemes } from '../../../utils/lyrics/graphemeTiming';
import { colorsOf } from '../lyricColors';
import type { FreezeTimeline } from './verseTiming';
import type { Word } from './verseLayout';
import type { WordGroup } from './wordGroups';

// One drawn cell per piece of debris. A piece is a grapheme, or the whole word in scripts whose
// letters join: cutting those apart would change how they are written.

const JOINED = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Mongolian}]/u;
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}]/u;
const STRONG = /[\p{L}\p{N}]/u;
const MAX_SIDE = 4096;
/** Room around the ink for swashes and for the blur that lights the edges, in em. */
export const PAD = 0.28;
const TALL = 1 + PAD * 2 + 0.24;

export interface Piece {
    /** Cell in the atlas: centre and half size in uv. */
    u: number; v: number; halfU: number; halfV: number;
    /** Half size of the cell in em. */
    halfW: number; halfH: number;
    start: number; length: number;
    color?: string;
}

export const makeGlyphAtlas = (
    line: Line, timeline: FreezeTimeline, groups: WordGroup[], font: (em: number) => string, theme: Theme,
) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    const colors = colorsOf(theme.wordColors);
    const offsets: number[] = [];
    timeline.reduce((offset, { char }) => { offsets.push(offset); return offset + char.length; }, 0);

    const em = timeline.length > 120 ? 80 : timeline.length > 48 ? 120 : timeline.length > 14 ? 176 : 240;
    const spec = font(em);
    const measure = (text: string) => measureNaturalWidth(prepareWithSegments(text, spec));
    const cells: { text: string; width: number; x: number; y: number }[] = [];
    const pieces: Piece[] = [];
    const words: Word[] = [];
    const rowHeight = Math.ceil(em * TALL);
    let x = 0;
    let y = 0;
    let widest = 1;
    for (const group of groups) {
        const text = timeline.slice(group.first, group.limit).map(glyph => glyph.char).join('').trimEnd();
        const joined = JOINED.test(text);
        const parts = joined ? [text] : splitLyricGraphemes(text);
        const advances: number[] = [];
        let prefix = '';
        let pen = 0;
        parts.forEach((part, i) => {
            prefix += part;
            const next = measure(prefix);
            const width = next - pen;
            pen = next;
            advances.push(width / em);
            const cell = Math.ceil(width + em * PAD * 2);
            if (x + cell > MAX_SIDE / 2 && x > 0) {
                x = 0;
                y += rowHeight;
            }
            cells.push({ text: part, width: cell, x, y });
            const index = group.first + i;
            const first = timeline[index];
            const last = timeline[joined ? group.limit - 1 : index];
            pieces.push({
                u: 0, v: 0, halfU: 0, halfV: 0, halfW: cell / em / 2, halfH: rowHeight / em / 2,
                start: first.start, length: Math.max(first.length, last.start + last.length - first.start),
                color: colors?.getColor(line, offsets[index]),
            });
            x += cell;
            widest = Math.max(widest, x);
        });
        words.push({
            advances,
            rightToLeft: STRONG.test(text) ? RIGHT_TO_LEFT.test(text) : undefined,
            spaced: /\s$/.test(timeline[group.limit - 1]?.char ?? '') || /^\s/.test(timeline[group.limit]?.char ?? ''),
        });
    }

    const resolution = Math.min(1, MAX_SIDE / widest, MAX_SIDE / (y + rowHeight));
    canvas.width = Math.ceil(widest * resolution);
    canvas.height = Math.ceil((y + rowHeight) * resolution);
    ctx.scale(resolution, resolution);
    ctx.font = spec;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    // Only coverage is kept: emoji bring their own colours, whatever is asked for.
    ctx.fillStyle = '#fff';
    cells.forEach((cell, i) => {
        const middle = cell.x + cell.width / 2;
        ctx.fillText(cell.text, middle, cell.y + rowHeight / 2);
        Object.assign(pieces[i], {
            u: middle * resolution / canvas.width, v: 1 - (cell.y + rowHeight / 2) * resolution / canvas.height,
            halfU: cell.width / 2 * resolution / canvas.width, halfV: rowHeight / 2 * resolution / canvas.height,
        });
    });
    return { canvas, em: em * resolution, pieces, words, rightToLeft: RIGHT_TO_LEFT.test(line.fullText.match(/\p{L}/u)?.[0] ?? '') };
};
