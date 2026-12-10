import { describe, expect, it } from 'vitest';
import type { Line } from '@/types';
import {
    activeRowAt,
    buildMojiProgram,
    MOJI_INDENT_SIZE,
    MOJI_MAX_COLUMNS,
    mojiFileName,
    mojiFnName,
    mojiGuideLevels,
    mojiRowText,
    typedCountAt,
} from '@/components/visualizer/moji/mojiCode';

// test/unit/visualizer/moji/mojiCode.test.ts
// Moji's pure half: the lyric written as code, the editor's column limit, and how far the typing and
// the editor's scroll have come at a moment of the lyric clock.

const words = (text: string, startTime: number, endTime: number) => {
    const parts = text.split(' ');
    const step = (endTime - startTime) / Math.max(parts.length, 1);
    return parts.map((part, index) => ({
        text: part,
        startTime: startTime + step * index,
        endTime: startTime + step * (index + 1),
    }));
};

const lyric = (text: string, startTime: number, endTime: number): Line => ({
    fullText: text,
    startTime,
    endTime,
    words: words(text, startTime, endTime),
});

const song: Line[] = [
    lyric('aku tak bisa melupakan mu', 2, 4),
    lyric('dan kau pergi 2026', 4.5, 6),
];

describe('buildMojiProgram', () => {
    const program = buildMojiProgram(song, { title: 'Lonely December' });

    it('writes the lyric as statements inside a function, closed at the end', () => {
        expect(mojiRowText(program.rows[0])).toBe('async function lonelyDecember(verse) {');
        expect(mojiRowText(program.rows[program.rows.length - 1])).toBe('}');
        expect(mojiRowText(program.rows[1])).toContain('await verse(');
        expect(program.fnName).toBe('lonelyDecember');
        expect(program.fileName).toBe('lonelyDecember.ts');
    });

    it('keeps the sung words in the order the song has them', () => {
        const statement = program.rows
            .filter(row => row.lyricIndex === 0)
            .map(mojiRowText)
            .join('');
        const positions = ['aku', 'tak', 'bisa', 'melupakan', 'mu'].map(word => statement.indexOf(word));
        expect(positions.every(position => position >= 0)).toBe(true);
        expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    });

    it('quotes the lyric in gold and green strings, and leaves a number a number', () => {
        const first = program.rows.filter(row => row.lyricIndex === 0).flatMap(row => row.chars);
        const quotes = first.filter(char => char.char === '"');
        expect(quotes.length).toBeGreaterThan(0);
        expect(quotes.every(char => char.kind === 'string' || char.kind === 'value')).toBe(true);

        const second = program.rows.filter(row => row.lyricIndex === 1).flatMap(row => row.chars);
        const digits = second.filter(char => /\d/.test(char.char));
        expect(digits.length).toBeGreaterThan(0);
        expect(digits.every(char => char.kind === 'number')).toBe(true);
    });

    it('gives the code it adds a time before the word it introduces, never out of order', () => {
        for (const row of program.rows) {
            const times = row.chars.map(char => char.appear);
            expect(times).toEqual([...times].sort((a, b) => a - b));
        }
        // The header types itself in before the first sung character.
        expect(program.rows[0].chars[0].appear).toBeLessThan(song[0].startTime);
        expect(program.rows[1].chars[0].appear).toBeLessThan(song[0].startTime);
    });

    it('never runs a row into the minimap', () => {
        for (const row of program.rows) {
            expect(row.indent + row.chars.length).toBeLessThanOrEqual(MOJI_MAX_COLUMNS);
        }
    });

    it('wraps a long lyric over more than one row, the rest indented under it', () => {
        const long = buildMojiProgram([lyric('satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas', 0, 8)], { title: 'Wide' });
        const statementRows = long.rows.filter(row => row.lyricIndex === 0);
        expect(statementRows.length).toBeGreaterThan(1);
        expect(statementRows[0].indent).toBe(2);
        expect(statementRows.slice(1).every(row => row.indent > 2)).toBe(true);
        expect(statementRows.map(mojiRowText).join('')).toContain('sebelas');
    });

    it('still writes a line the parser kept as text alone', () => {
        const bare = buildMojiProgram([{ fullText: '(instrumental)', startTime: 0, endTime: 2, words: [] }]);
        expect(bare.rows.filter(row => row.lyricIndex === 0).map(mojiRowText).join('')).toContain('(instrumental)');
    });

    it('names the file and the function after the title, with a neutral fallback', () => {
        expect(mojiFileName('About You')).toBe('aboutYou.ts');
        expect(mojiFnName('About You')).toBe('aboutYou');
        expect(mojiFileName()).toBe('moji.ts');
        expect(mojiFnName(null)).toBe('sing');
    });
});

describe('mojiGuideLevels', () => {
    it('counts one guide per indent level, the editor\'s own way', () => {
        const { rows } = buildMojiProgram(song, { title: 'Test' });
        expect(MOJI_INDENT_SIZE).toBe(2);
        // The header and the closing brace are flush with the gutter: no rail.
        expect(mojiGuideLevels(rows[0])).toBe(0);
        expect(mojiGuideLevels(rows[rows.length - 1])).toBe(0);
        // A statement is two spaces in: one rail, not a band across its whole indent.
        expect(mojiGuideLevels(rows[1])).toBe(1);
        expect(mojiGuideLevels(undefined)).toBe(0);
    });

    it('follows the wrapped remainder of a long line into the deeper levels', () => {
        const wrapped = buildMojiProgram(
            [lyric('satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas', 0, 8)],
            { title: 'Wide' },
        );
        const continuation = wrapped.rows.find(row => row.lyricIndex === 0 && row.indent > MOJI_INDENT_SIZE);
        expect(continuation).toBeDefined();
        expect(mojiGuideLevels(continuation)).toBe(Math.floor((continuation?.indent ?? 0) / MOJI_INDENT_SIZE));
        expect(mojiGuideLevels(continuation)).toBeGreaterThan(1);
    });
});

describe('typedCountAt', () => {
    const { rows } = buildMojiProgram(song, { title: 'Test' });
    const row = rows[1];

    it('counts the characters that have landed, boundaries included', () => {
        expect(typedCountAt(row.chars, 0)).toBe(0);
        expect(typedCountAt(row.chars, row.chars[0].appear)).toBe(1);
        expect(typedCountAt(row.chars, row.chars[2].appear)).toBe(3);
        expect(typedCountAt(row.chars, Number.MAX_SAFE_INTEGER)).toBe(row.chars.length);
    });
});

describe('activeRowAt', () => {
    const { rows } = buildMojiProgram(song, { title: 'Test' });

    it('follows the clock to the row the caret is on', () => {
        expect(activeRowAt(rows, 0)).toBe(0);
        const lastRow = rows.findIndex(row => row.lyricIndex === 1);
        expect(activeRowAt(rows, song[1].startTime + 0.2)).toBe(lastRow);
        expect(activeRowAt(rows, 999)).toBe(rows.length - 1);
    });
});
