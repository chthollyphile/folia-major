import type { Line } from '../../../types';
import { buildWordGraphemeTimings, splitLyricGraphemes } from '../../../utils/lyrics/graphemeTiming';

// src/components/visualizer/moji/mojiCode.ts
// The pure half of Moji: the song written as a TypeScript file.
//
// Each lyric line becomes one statement that reads like real code - `await verse("aku tak", "bisa",
// "melupakan mu");`, the verb cycling through await / const / return - so the words stay in the
// song's order, quoted in gold and green string arguments, and a number stays a number. Statements
// wrap at the editor's column limit. What this file invents is only the code around the lyric:
// every grapheme keeps the time the song sings it (the parser's word timing split over the word's
// own characters), and the code the style adds lands in the run-up to the word it introduces.

export type MojiTokenKind =
    | 'keyword'
    | 'function'
    | 'object'
    | 'property'
    | 'string'
    | 'value'
    | 'number'
    | 'punctuation'
    | 'plain';

export interface MojiChar {
    char: string;
    kind: MojiTokenKind;
    /** Seconds on the visualizer's clock: when this character lands. */
    appear: number;
    /** Marked with the editor's error squiggle (every few statements, on its first argument). */
    flagged?: boolean;
}

export interface MojiRow {
    /** 1-based, as the gutter shows it. */
    number: number;
    /** Indent in monospace cells. */
    indent: number;
    chars: MojiChar[];
    /** When the row's first character lands. */
    startTime: number;
    /** When its last one has settled. */
    endTime: number;
    /** The lyric line the row shows a piece of; -1 for a row the style writes itself. */
    lyricIndex: number;
    /** The statement is complete on this row: the editor offers its suggestions here. */
    closesStatement: boolean;
}

export interface MojiProgram {
    rows: MojiRow[];
    /** `<song title>.ts`: what the tab, the breadcrumbs and the titlebar show. */
    fileName: string;
    /** The function the lyric is written into, from the same title. */
    fnName: string;
}

export interface MojiProgramOptions {
    /** The song's title: the file and the function name come from it. */
    title?: string | null;
}

/** The editor's column limit: a line never runs into the minimap. */
export const MOJI_MAX_COLUMNS = 42;
/** The name every statement is called on: the function's own parameter. */
const MOJI_VERSE = 'verse';

/** Spaces in one indent level of the file; the status bar reads Spaces: 2. */
export const MOJI_INDENT_SIZE = 2;
const INDENT = MOJI_INDENT_SIZE;
const CONTINUATION_INDENT = 8;
/** How fast the code the style adds types itself. */
const KEY_STEP = 0.045;
/** How long before the first sung character the file starts typing. */
const HEADER_LEAD = 0.9;
/** How long a row stays lit after its last character. */
const ROW_TAIL = 0.42;
/** Words per string argument: short phrases read like a person wrote them. */
const CHUNK_WORDS = 3;

const camelFromTitle = (title?: string | null): string => {
    const parts = (title ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036F]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .split(' ')
        .filter(Boolean);
    if (parts.length === 0) {
        return '';
    }
    return parts
        .slice(0, 3)
        .map((part, index) => (index === 0 ? part : part[0].toUpperCase() + part.slice(1)))
        .join('')
        .slice(0, 18);
};

export const mojiFileName = (title?: string | null): string => `${camelFromTitle(title) || 'moji'}.ts`;

export const mojiFnName = (title?: string | null): string => camelFromTitle(title) || 'sing';

interface DraftChar {
    char: string;
    kind: MojiTokenKind;
    flagged?: boolean;
    /** Null for a character the style writes: assignTimes places it. */
    appear: number | null;
}

const pushText = (draft: DraftChar[], text: string, kind: MojiTokenKind) => {
    for (const char of text) {
        draft.push({ char, kind, appear: null });
    }
};

/** Times the characters the style writes: with the lyric character they introduce when one
 * follows, and in a short run-up at the start of the statement when none does. */
const assignTimes = (draft: DraftChar[]): MojiChar[] => {
    const nextLyric: number[] = Array<number>(draft.length).fill(Number.NaN);
    let next = Number.NaN;
    let firstLyricIndex = -1;
    let firstLyricTime = 0;
    let lastLyricTime = 0;
    for (let index = draft.length - 1; index >= 0; index -= 1) {
        const appear = draft[index].appear;
        if (appear !== null) {
            next = appear;
            firstLyricIndex = index;
            firstLyricTime = appear;
        }
        nextLyric[index] = next;
    }
    for (const item of draft) {
        if (item.appear !== null) {
            lastLyricTime = item.appear;
        }
    }

    let tail = 0;
    const chars: MojiChar[] = draft.map((item, index) => {
        const flagged = item.flagged === true ? { flagged: true } : {};
        if (item.appear !== null) {
            return { char: item.char, kind: item.kind, appear: item.appear, ...flagged };
        }
        if (index < firstLyricIndex) {
            return {
                char: item.char,
                kind: item.kind,
                appear: Math.max(0, firstLyricTime - (firstLyricIndex - index) * KEY_STEP),
                ...flagged,
            };
        }
        const following = nextLyric[index];
        if (Number.isFinite(following)) {
            return { char: item.char, kind: item.kind, appear: following, ...flagged };
        }
        tail += KEY_STEP;
        return { char: item.char, kind: item.kind, appear: lastLyricTime + tail, ...flagged };
    });

    for (let index = 1; index < chars.length; index += 1) {
        if (chars[index].appear < chars[index - 1].appear) {
            const later = chars[index - 1].appear;
            chars[index] = { ...chars[index], appear: later };
        }
    }
    return chars;
};

const wordGraphemes = (line: Line, wordIndex: number): { char: string; startTime: number }[] => {
    const word = line.words[wordIndex];
    const timings = buildWordGraphemeTimings(word, wordIndex);
    if (timings.length > 0) {
        return timings.map(timing => ({ char: timing.char, startTime: timing.startTime }));
    }
    const graphemes = splitLyricGraphemes(word.text);
    const span = Math.max(word.endTime - word.startTime, 0);
    return graphemes.map((char, index) => ({
        char,
        startTime: word.startTime + (span * index) / Math.max(graphemes.length, 1),
    }));
};

const PREFIXES: { text: string; kind: MojiTokenKind }[][] = [
    [{ text: 'await ', kind: 'keyword' }],
    [
        { text: 'const ', kind: 'keyword' },
        { text: 'line', kind: 'object' },
        { text: ' = ', kind: 'punctuation' },
        { text: 'await ', kind: 'keyword' },
    ],
    [
        { text: 'return ', kind: 'keyword' },
        { text: 'await ', kind: 'keyword' },
    ],
    [
        { text: 'if ', kind: 'keyword' },
        { text: '(line) ', kind: 'punctuation' },
        { text: 'await ', kind: 'keyword' },
    ],
];

interface LyricChunk {
    words: number[];
    text: string;
    /** A chunk that is only digits stays a number literal, unquoted. */
    numeric: boolean;
}

const chunksOf = (line: Line): LyricChunk[] => {
    const indices = line.words
        .map((word, index) => ({ word, index }))
        .filter(entry => entry.word.text.trim().length > 0)
        .map(entry => entry.index);
    const chunks: LyricChunk[] = [];
    for (let start = 0; start < indices.length; start += CHUNK_WORDS) {
        const words = indices.slice(start, start + CHUNK_WORDS);
        const text = words.map(index => line.words[index].text).join(' ');
        chunks.push({ words, text, numeric: /^\d+$/.test(text.trim()) });
    }
    return chunks;
};

/** One lyric line as a statement: a verb, the call on the verse, and the line's own words quoted. */
const draftForLine = (line: Line, lyricIndex: number, flagged: boolean): MojiChar[] => {
    const draft: DraftChar[] = [];
    for (const piece of PREFIXES[lyricIndex % PREFIXES.length]) {
        pushText(draft, piece.text, piece.kind);
    }
    pushText(draft, MOJI_VERSE, 'function');
    pushText(draft, '(', 'punctuation');

    const chunks = chunksOf(line);
    if (chunks.length === 0) {
        // A line the parser kept as text alone (punctuation, a sound): still the song's characters.
        const graphemes = splitLyricGraphemes(line.fullText);
        const span = Math.max(line.endTime - line.startTime, 0);
        pushText(draft, '"', 'string');
        graphemes.forEach((char, index) => {
            draft.push({
                char,
                kind: 'string',
                appear: line.startTime + (span * index) / Math.max(graphemes.length, 1),
                ...(flagged ? { flagged: true } : {}),
            });
        });
        pushText(draft, '"', 'string');
    } else {
        chunks.forEach((chunk, chunkIndex) => {
            const kind: MojiTokenKind = chunk.numeric ? 'number' : (chunkIndex % 2 === 0 ? 'string' : 'value');
            if (chunkIndex > 0) {
                pushText(draft, ', ', 'punctuation');
            }
            if (!chunk.numeric) {
                pushText(draft, '"', kind);
            }
            const startLength = draft.length;
            for (const wordIndex of chunk.words) {
                if (wordIndex !== chunk.words[0]) {
                    pushText(draft, ' ', 'plain');
                }
                for (const grapheme of wordGraphemes(line, wordIndex)) {
                    draft.push({ char: grapheme.char, kind, appear: grapheme.startTime });
                }
            }
            if (chunkIndex === 0 && flagged) {
                for (let index = startLength; index < draft.length; index += 1) {
                    draft[index].flagged = true;
                }
            }
            if (!chunk.numeric) {
                pushText(draft, '"', kind);
            }
        });
    }

    pushText(draft, ');', 'punctuation');
    return assignTimes(draft);
};

/** Splits a statement's characters into editor rows, breaking at a space before the column limit. */
const wrapChars = (chars: readonly MojiChar[], maxColumns: number): MojiChar[][] => {
    const rows: MojiChar[][] = [];
    let current: MojiChar[] = [];
    let lastSpace = -1;

    for (const char of chars) {
        if (current.length >= maxColumns) {
            if (lastSpace > 0) {
                const carry = current.slice(lastSpace + 1);
                rows.push(current.slice(0, lastSpace));
                current = carry;
            } else {
                rows.push(current);
                current = [];
            }
            lastSpace = -1;
        }
        if (char.char === ' ') {
            lastSpace = current.length;
        }
        current.push(char);
    }
    if (current.length > 0) {
        rows.push(current);
    }
    return rows;
};

const headerChars = (fnName: string, start: number): MojiChar[] => {
    const pieces: { text: string; kind: MojiTokenKind }[] = [
        { text: 'async ', kind: 'keyword' },
        { text: 'function ', kind: 'keyword' },
        { text: fnName, kind: 'function' },
        { text: `(${MOJI_VERSE}) {`, kind: 'punctuation' },
    ];
    const chars: MojiChar[] = [];
    for (const piece of pieces) {
        for (const char of piece.text) {
            chars.push({ char, kind: piece.kind, appear: start + chars.length * KEY_STEP });
        }
    }
    return chars;
};

/** The song as the editor shows it: a function header, one statement per lyric line, a closing brace. */
export const buildMojiProgram = (lines: readonly Line[], options: MojiProgramOptions = {}): MojiProgram => {
    const fileName = mojiFileName(options.title);
    const fnName = mojiFnName(options.title);
    const lyricLines = lines.filter(line => line.fullText.trim().length > 0);
    const earliest = lyricLines.reduce(
        (first, line) => Math.min(first, line.startTime),
        Number.POSITIVE_INFINITY,
    );
    const headerStart = Math.max(0, (Number.isFinite(earliest) ? earliest : 0) - HEADER_LEAD);
    const header = headerChars(fnName, headerStart);

    const rows: MojiRow[] = [{
        number: 0,
        indent: 0,
        chars: header,
        startTime: headerStart,
        endTime: (header[header.length - 1]?.appear ?? headerStart) + ROW_TAIL,
        lyricIndex: -1,
        closesStatement: false,
    }];

    lyricLines.forEach((line, lyricIndex) => {
        // A continuation carries its deeper indent, so the text keeps the whole row's columns.
        const chunks = wrapChars(draftForLine(line, lyricIndex, lyricIndex % 5 === 4), MOJI_MAX_COLUMNS - CONTINUATION_INDENT);
        chunks.forEach((chunk, chunkIndex) => {
            rows.push({
                number: 0,
                indent: chunkIndex === 0 ? INDENT : CONTINUATION_INDENT,
                chars: chunk,
                startTime: chunk[0]?.appear ?? line.startTime,
                endTime: (chunk[chunk.length - 1]?.appear ?? line.endTime) + ROW_TAIL,
                lyricIndex,
                closesStatement: chunkIndex === chunks.length - 1,
            });
        });
    });

    if (lyricLines.length > 0) {
        const closeAt = (rows[rows.length - 1]?.endTime ?? 0) + 0.6;
        rows.push({
            number: 0,
            indent: 0,
            chars: [{ char: '}', kind: 'punctuation', appear: closeAt }],
            startTime: closeAt,
            endTime: closeAt + ROW_TAIL,
            lyricIndex: -1,
            closesStatement: false,
        });
    }

    return { rows: rows.map((row, index) => ({ ...row, number: index + 1 })), fileName, fnName };
};

/** How many of a row's characters have landed by `time`; the times do not decrease. */
export const typedCountAt = (chars: readonly MojiChar[], time: number): number => {
    let low = 0;
    let high = chars.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (chars[middle].appear <= time) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    return low;
};

/** The row the caret is on: the last one that has started, 0 before the file does. */
export const activeRowAt = (rows: readonly MojiRow[], time: number): number => {
    let low = 0;
    let high = rows.length - 1;
    let found = 0;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (rows[middle].startTime <= time) {
            found = middle;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return found;
};

/** A row's text as the editor shows it, for the terminal log and the tests. */
export const mojiRowText = (row: MojiRow): string => row.chars.map(char => char.char).join('');

/**
 * The indent guides a row carries: one rail per two-space level it is indented by (the editor's
 * Spaces: 2), and none on a row that starts flush with the gutter.
 */
export const mojiGuideLevels = (row: MojiRow | undefined): number =>
    row ? Math.floor(row.indent / INDENT) : 0;
