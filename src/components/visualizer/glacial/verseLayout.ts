import { createVisualizerRng } from '../visualizerSeedHash';

// Where the pieces of a line belong, and where the blast left them. They belong in a few rows of large
// type, set by hand rather than by rule: each word at its own depth and height, each piece a little
// askew, by no more than reading allows.

export interface Word {
    /** Widths of the word's pieces, in em. */
    advances: number[];
    /** Whether a space follows the word. */
    spaced: boolean;
    /** Which way its pieces run; a word without letters goes along with the line. */
    rightToLeft?: boolean;
}

export interface PiecePose {
    x: number; y: number; z: number; size: number; pitch: number; yaw: number; roll: number;
    /** Where the piece hangs before it is moved, and how far it is turned from upright there. */
    loose: { x: number; y: number; z: number; turn: number };
}

const LEADING = 1.3;
const SPACE = 0.3;
const MAX_EM = 2.3;

const wordWidth = (word: Word) => word.advances.reduce((sum, advance) => sum + advance, 0);
const rowWidth = (words: Word[]) => words.reduce((sum, word, i) =>
    sum + wordWidth(word) + (word.spaced && i < words.length - 1 ? SPACE : 0), 0);

/** The split into at most `count` rows whose widest row is narrowest, by search on that width. */
const balance = (words: Word[], count: number) => {
    const fill = (limit: number) => {
        const rows: Word[][] = [[]];
        for (const word of words) {
            const row = rows[rows.length - 1];
            if (row.length && rowWidth([...row, word]) > limit) rows.push([word]);
            else row.push(word);
        }
        return rows;
    };
    let low = Math.max(...words.map(wordWidth));
    let high = Math.max(low, rowWidth(words));
    for (let i = 0; i < 18; i++) {
        const mid = (low + high) / 2;
        if (fill(mid).length <= count) high = mid;
        else low = mid;
    }
    return fill(high + 1e-6);
};

/** The words of a row from left to right: a run written against the line keeps its own order. */
const visualOrder = (row: Word[], rightToLeft: boolean) => {
    const runs: number[][] = [];
    row.forEach((word, i) => {
        const against = (word.rightToLeft ?? rightToLeft) !== rightToLeft;
        if (against && i && (row[i - 1].rightToLeft ?? rightToLeft) !== rightToLeft) runs[runs.length - 1].push(i);
        else runs.push([i]);
    });
    // In a left-to-right line it is the runs against it that are turned round; otherwise all else is.
    if (rightToLeft) return runs.reverse().flat();
    return runs.flatMap(run => run.reverse());
};

export const layoutVerse = (words: Word[], width: number, height: number, scale: number, seed: string, rightToLeft = false): PiecePose[] => {
    if (!words.length) return [];
    let rows: Word[][] = [words];
    let em = 0;
    for (let count = 1; count <= 6; count++) {
        const candidate = balance(words, count);
        const size = Math.min(
            MAX_EM,
            width / Math.max(0.5, ...candidate.map(rowWidth)),
            height / (candidate.length * LEADING),
        );
        // Another row has to earn its place with clearly larger type.
        if (size > em * 1.12) {
            em = size;
            rows = candidate;
        }
    }
    em *= Math.min(1, scale);
    if (scale > 1) em = Math.min(em * scale, width / Math.max(0.5, ...rows.map(rowWidth)) * 1.06, height / (rows.length * LEADING) * 1.15);

    const random = createVisualizerRng(seed);
    const spread = (amount: number) => (random() - 0.5) * 2 * amount;
    const poses: PiecePose[] = [];
    // Blown outwards from where they will be read, but never out of the picture, and always behind the
    // words: a piece still waiting must not cover one that has been set. Of a few tries, the one with
    // the most room around it is kept.
    const scatter = (x: number, y: number) => {
        let best = { x, y, z: 0, turn: 0 };
        let room = -1;
        for (let attempt = 0; attempt < 14; attempt++) {
            const angle = Math.atan2(y, x) + spread(1.5);
            const push = (0.8 + random() * 1.7) * (0.55 + em * 0.4);
            const spot = {
                x: Math.max(-width * 0.58, Math.min(width * 0.58, x + Math.cos(angle) * push)),
                y: Math.max(-height * 0.78, Math.min(height * 0.8, y + Math.sin(angle) * push)),
                z: -1.9 + random() * 1.1,
                turn: (random() < 0.5 ? -1 : 1) * (0.5 + random() * 1.1),
            };
            const gap = poses.reduce((least, { x: setX, y: setY, loose }) => Math.min(
                least, Math.hypot(loose.x - spot.x, loose.y - spot.y), Math.hypot(setX - spot.x, setY - spot.y)), 9);
            if (gap > room) {
                room = gap;
                best = spot;
            }
        }
        return best;
    };
    rows.forEach((row, r) => {
        const total = rowWidth(row) * em;
        const slack = Math.max(0, width - total);
        const shift = rows.length > 1 ? (r % 2 ? 1 : -1) * Math.min(slack * 0.5, em * 0.42) : 0;
        const baseline = ((rows.length - 1) / 2 - r) * LEADING * em;
        let edge = shift - total / 2;
        const lefts: number[] = [];
        visualOrder(row, rightToLeft).forEach((at, i, order) => {
            lefts[at] = edge;
            const next = order.at(i + 1);
            edge += (wordWidth(row[at]) + (next !== undefined && row[Math.min(at, next)].spaced ? SPACE : 0)) * em;
        });
        row.forEach((word, w) => {
            const back = word.rightToLeft ?? rightToLeft;
            const wide = wordWidth(word) * em;
            let pen = lefts[w] + (back ? wide : 0);
            const z = spread(0.6);
            const lift = spread(0.1) * em;
            const lean = spread(0.05);
            for (const advance of word.advances) {
                const step = advance * em * (back ? -1 : 1);
                const x = pen + step / 2;
                const along = x - (lefts[w] + wide / 2);
                const y = baseline + lift + Math.sin(lean) * along + spread(0.035) * em;
                poses.push({
                    x, y, z: z + spread(0.14),
                    size: em * (1 + spread(0.04)),
                    pitch: spread(0.1), yaw: spread(0.16), roll: lean + spread(0.035),
                    loose: scatter(x, y),
                });
                pen += step;
            }
        });
    });
    return poses;
};
