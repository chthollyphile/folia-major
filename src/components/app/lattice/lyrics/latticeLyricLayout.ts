import type { Line } from '../../../../types';
import { buildMonetDisplayTokens, splitMonetGraphemes, type MonetDisplayToken } from '../../../visualizer/monet/monetLyricsModel';
import { resolveThemeFontStack, resolveThemeTranslationFontStack, resolveThemeFontWeight } from '../../../../utils/fontStacks';
import type { LatticeLyricInput } from './types';
import { resolveMonetFillWidth } from '../../../visualizer/monet/monetLyricMotion';
import { resolveLyricTextDirection } from '../../../../utils/lyrics/textDirection';

// src/components/app/lattice/lyrics/latticeLyricLayout.ts
export type MeasureText = (text: string, font: string) => { width: number; height: number };
export const showsLatticeTranslation = (input: LatticeLyricInput) =>
    input.showSubtitleTranslation !== false && !input.hideTranslationSubtitle && input.subtitleContentMode !== 'none';

/** Fits a fixed lyric budget, never the current sentence, so line changes cannot pump the font size. */
export function resolveLatticeTypography(input: LatticeLyricInput, width: number, height: number, measure: MeasureText) {
    const family = resolveThemeFontStack(input.theme);
    const translationFamily = resolveThemeTranslationFontStack(input.subtitleTheme ?? input.theme);
    const weight = resolveThemeFontWeight(input.theme, 600);
    const translationWeight = resolveThemeFontWeight(input.subtitleTheme ?? input.theme, 500);
    const showTranslation = showsLatticeTranslation(input);
    const fits = (size: number) => {
        const main = measure('国Agyp', `${weight} ${size}px ${family}`);
        const sub = measure('国Agyp', `${translationWeight} ${size * 0.5}px ${translationFamily}`);
        const lineHeight = Math.max(size * 1.18, main.height + 2);
        const budget = lineHeight * (3 + 2 * 0.72) + size * 0.49 * 2 + size * 1.2
            + (showTranslation ? Math.max(size * 0.5 * 1.35, sub.height + 2) * 2 + size * 0.3 : 0);
        return budget <= height && main.width * 3 <= Math.max(0, width - size * 1.2);
    };
    // The largest of 24–64 that fits, by bisection: a bigger size only ever needs more room, and every probe
    // is two canvas measurements of a font the cache has not seen, which a 41-step walk paid up to 82 times
    // (on every mount, and again on every resize). Nothing fits: 24.
    let fontPx = 24;
    for (let low = 24, high = 64; low <= high;) {
        const size = (low + high) >> 1;
        if (fits(size)) { fontPx = size; low = size + 1; } else high = size - 1;
    }
    const font = `${weight} ${fontPx}px ${family}`;
    const translationPx = fontPx * 0.5;
    const translationFont = `${translationWeight} ${translationPx}px ${translationFamily}`;
    return { fontPx, font, translationPx, translationFont, showTranslation,
        lineHeight: Math.max(fontPx * 1.18, measure('国Agyp', font).height + 2),
        translationLineHeight: Math.max(translationPx * 1.35, measure('国Agyp', translationFont).height + 2),
        padding: Math.ceil(fontPx * 0.6) };
}
export type LatticeTypography = ReturnType<typeof resolveLatticeTypography>;
/** Subdivide a measured piece only for painting. Its row, original clock and sweep widths stay fixed. */
export function latticeColorPieces(piece: LyricPiece, colorAt: (offset: number) => string | undefined): LyricPiece[] {
    if (piece.translation || !piece.token.timed || piece.sourceOffset === undefined) return [piece];
    let cursor = piece.sourceOffset;
    const glyphs = splitMonetGraphemes(piece.text);
    const runs: LyricPiece[] = [];
    let first = 0;
    for (let i = 0; i < glyphs.length; i++) {
        const color = colorAt(cursor);
        cursor += glyphs[i].length;
        if (i + 1 < glyphs.length && colorAt(cursor) === color) continue;
        const origin = piece.glyphStart ?? 0;
        const start = piece.offsets[origin + first];
        const left = start - piece.tokenOffset;
        const end = i + 1 === glyphs.length ? piece.width : piece.offsets[origin + i + 1] - piece.tokenOffset;
        runs.push({ ...piece, text: glyphs.slice(first, i + 1).join(''), color, tokenOffset: start,
            x: piece.x + (piece.rtl ? piece.width - end : left), width: end - left });
        first = i + 1;
    }
    return runs;
}

export interface LyricPiece {
    text: string; x: number; y: number; width: number; row: number;
    glyphStart?: number; sourceOffset?: number; color?: string;
    token: MonetDisplayToken; offsets: number[]; tokenOffset: number; translation: boolean;
    /** Right-to-left text: the piece is placed from the right edge and its sweep runs leftward. */
    rtl: boolean;
}

/**
 * Wraps at token boundaries; oversized tokens split only at grapheme boundaries, preserving their clock offsets.
 * RTL text fills each row from the right edge, so its first token sits rightmost.
 */
export function wrapLatticeTokens(tokens: MonetDisplayToken[], width: number, font: string,
    lineHeight: number, measure: MeasureText, translation = false, rtl = false): LyricPiece[] {
    const pieces: LyricPiece[] = [];
    let x = 0, row = 0;
    for (const token of tokens) {
        const glyphs = splitMonetGraphemes(token.text);
        const offsets = [0];
        for (let i = 1; i <= glyphs.length; i++) offsets.push(measure(glyphs.slice(0, i).join(''), font).width);
        const sourceOffsets = [token.startOffset];
        for (const glyph of glyphs) sourceOffsets.push(sourceOffsets[sourceOffsets.length - 1] + glyph.length);
        const fullWidth = offsets.at(-1) ?? 0;
        if (!token.text.includes('\n') && x > 0 && x + fullWidth > width) { row++; x = 0; }
        let first = 0;
        while (first < glyphs.length) {
            if (glyphs[first] === '\n') { row++; x = 0; first++; continue; }
            let last = first + 1;
            while (last < glyphs.length && glyphs[last] !== '\n'
                && measure(glyphs.slice(first, last + 1).join(''), font).width + x <= width) last++;
            const text = glyphs.slice(first, last).join('');
            const pieceWidth = measure(text, font).width;
            pieces.push({ text, x: rtl ? width - x - pieceWidth : x, y: row * lineHeight, width: pieceWidth, row, token, offsets,
                tokenOffset: offsets[first], glyphStart: first, sourceOffset: sourceOffsets[first], translation, rtl });
            x += pieceWidth;
            first = last;
            if (first < glyphs.length && glyphs[first] !== '\n') { row++; x = 0; }
        }
    }
    return pieces;
}

export function layoutLatticeLine(line: Line, type: LatticeTypography, width: number, measure: MeasureText,
    romanization: boolean) {
    const tokens = buildMonetDisplayTokens(line);
    const rtl = resolveLyricTextDirection(line.fullText) === 'rtl';
    const pieces = wrapLatticeTokens(tokens, width, type.font, type.lineHeight, measure, false, rtl);
    const rows = (pieces.at(-1)?.row ?? 0) + 1;
    const translation = type.showTranslation ? (romanization ? line.romanization : line.translation) : '';
    const subToken: MonetDisplayToken = { text: translation ?? '', timed: false, startTime: null, endTime: null,
        key: 'translation', startOffset: 0, endOffset: translation?.length ?? 0, graphemeTimings: [] };
    const sub = translation ? wrapLatticeTokens([subToken], width, type.translationFont, type.translationLineHeight, measure, true,
        resolveLyricTextDirection(translation) === 'rtl')
        .filter(piece => piece.row < 2) : [];
    const textHeight = rows * type.lineHeight;
    for (const piece of sub) piece.y += textHeight + type.fontPx * 0.3;
    // A translation of the other direction keeps its own reading order but sits flush on the lyric's side.
    const rowStarts = new Map<number, number>(), rowEnds = new Map<number, number>();
    for (const piece of sub) {
        if (piece.rtl === rtl) continue;
        rowStarts.set(piece.row, Math.min(rowStarts.get(piece.row) ?? Infinity, piece.x));
        rowEnds.set(piece.row, Math.max(rowEnds.get(piece.row) ?? 0, piece.x + piece.width));
    }
    for (const piece of sub) {
        if (piece.rtl === rtl) continue;
        piece.x += rtl ? width - (rowEnds.get(piece.row) ?? width) : -(rowStarts.get(piece.row) ?? 0);
    }
    // `width`/`rtl` let the runtime scale an RTL line about its right edge, where its rows are flush.
    return { pieces: [...pieces, ...sub], rows, textHeight, width, rtl,
        height: textHeight + (sub.length ? type.fontPx * 0.3 + ((sub.at(-1)?.row ?? 0) + 1) * type.translationLineHeight : 0) };
}
export type LatticeLineLayout = ReturnType<typeof layoutLatticeLine>;

/** Follows the timed row in an oversized active block without changing font size or dropping text. */
export function resolveLatticeLongLineOffset(layout: LatticeLineLayout, time: number, available: number, lineHeight: number) {
    if (layout.height <= available) return 0;
    const timed = layout.pieces.filter(p => !p.translation && p.token.timed);
    let active = timed[0];
    for (const piece of timed) {
        const start = piece.token.startTime ?? Infinity, end = piece.token.endTime ?? Infinity;
        if (time < start) break;
        const front = resolveMonetFillWidth(time, start, end, piece.offsets, piece.token.graphemeTimings);
        if (front >= piece.tokenOffset) active = piece;
        if (time <= end && front < piece.tokenOffset + piece.width) break;
    }
    return Math.min(Math.max(0, layout.height - available), Math.max(0, (active?.y ?? 0) - available * 0.46 + lineHeight / 2));
}
