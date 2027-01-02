import { type Grid, noise } from './grid';
import type { Stage } from './stage';
import type { Character } from './tuning';

// Each persona's scenery accents (props, sparkles) drawn into the grid in its accent colour.
// Two bitmap rows per terminal cell. Blue carries the accent strength, leaving lyrics monochrome.
const music = ['..#######', '..#######', '..#.....#', '..#.....#', '..#.....#', '..#...###', '###...###', '###......'];
export const note = ['..##.', '..#.#', '..#..', '..#..', '###..', '###..'];
export const crescent = ['...####..', '..###....', '.###.....', '###......', '###......', '###.....#', '.###...##', '..######.', '...####..'];
const prism = ['...#...', '..#.#..', '.#...#.', '#######'];
const bell = ['....#....', '...###...', '..#...#..', '.#.....#.', '.#.....#.', '.#.....#.', '#.......#', '#########', '...###...'];
const sleep = ['#####', '...#.', '..#..', '.#...', '#####'];
const crystal = ['..#..', '.#.#.', '#...#', '#.#.#', '.#.#.', '..#..'];
const knot = [
    '....###....', '...#...#...', '..####..##.', '.#....##..#', '#..##..#..#',
    '#.#..#..##.', '.##..#..#.#', '#..#..##..#', '#..##....#.', '.##..####..', '...#...#...', '....###....',
];
const flower = ['....#....', '.#..#..#.', '..#...#..', '....#....', '##.###.##', '....#....', '..#...#..', '.#..#..#.', '....#....'];
const book = ['.###...###.', '#...#.#...#', '#....#....#', '#.##.#.##.#', '#....#....#', '#.##.#.##.#', '#....#....#', '.####.####.', '.....#.....'];
const whale = ['...#.#........', '..#.#.#.......', '....#.........', '...#####...#.#', '.########..###', '###.######..#.', '###########.#.', '.##.....####..', '..#####.......'];
const bubble = ['.##.', '#..#', '#..#', '.##.'];
export const star = ['....#....', '....#....', '...###...', '..#####..', '#########', '..#####..', '...###...', '....#....', '....#....'];
const pair = ['..#......', '.###.....', '#####....', '.###..#..', '..#..###.', '......#..'];

export const accents = {
    original: [1, 1, 1],
    kimi: [0.77, 0.76, 1],
    glm: [0.57, 0.75, 0.94],
    folia: [0.44, 0.7, 1],
    chatgpt: [0.82, 0.74, 1],
    claude: [1, 0.59, 0.29],
    deepseek: [0.36, 0.79, 1],
    gemini: [0.94, 0.53, 1],
};
const motifs = {
    folia: [music, note], chatgpt: [knot, crystal], claude: [book, flower], deepseek: [whale, bubble],
    gemini: [star, pair], kimi: [crescent, prism], glm: [bell, sleep],
};

/** Block art into the grid, two bitmap rows per cell, in the accent colour fading down the art. */
export function stamp(g: Grid, x: number, y: number, art: string[], light: number) {
    for (let row = 0; row < art.length; row += 2) {
        for (let col = 0; col < art[row].length; col++) {
            const block = Number(art[row][col] === '#') + 2 * Number(art[row + 1]?.[col] === '#');
            if (block) g.put(x + col, y + row / 2, String.fromCharCode(252 + block), light, 1 - row / art.length * 0.5);
        }
    }
}

export function decorate(g: Grid, s: Stage, character: Character) {
    if (character === 'original') return;
    const [large, small] = motifs[character];
    const { t, cam } = s;
    const drift = s.scene === 0 ? t * 1.7 : cam * 0.15;
    const high = Math.ceil(g.rows * 0.37);
    for (let i = 0; i < 2; i++) {
        const x = Math.round(g.cols * (i ? 0.85 : 0.15) - large[0].length / 2);
        const y = high + Math.round(1 + Math.sin(t * 0.85 + i * 3));
        if (s.scene === 2) {
            for (let row = high; row < y + 3; row++) g.put(x + 4, row, '|', 0.58, 1);
        }
        stamp(g, x, y + (s.scene === 2 ? 3 : 0), i ? small : large, 0.76);
    }
    const count = Math.ceil(g.cols / 26);
    for (let i = 0; i < count; i++) {
        const x = Math.floor(((i + 0.5) / count * g.cols - drift % g.cols + g.cols) % g.cols);
        const rise = (noise(i, 45) + t * 0.06) % 1;
        const y = Math.floor(g.rows * (0.79 - 0.26 * rise));
        if (Math.abs(x - s.x) < g.cols * 0.12 + 6) continue;
        const pulse = 0.5 + 0.16 * Math.sin(t * 2 + i);
        if (character === 'claude' && s.scene !== 0) {
            const bottom = g.floor + 1;
            for (let j = 0; j < 3; j++) g.put(x + 4, bottom - j, '|', 0.45, 1);
            stamp(g, x, bottom - 7, flower, pulse);
        } else if (character === 'folia') {
            const bounce = Math.round(2 * Math.sin(t * 3 + i));
            stamp(g, x, Math.floor(g.rows * (0.56 + noise(i, 2) * 0.1)) + bounce, i % 3 ? note : music, pulse);
        } else if (character === 'glm') {
            stamp(g, x, y, sleep, Math.sin(rise * Math.PI) * 0.65);
        } else if (character === 'deepseek') {
            stamp(g, x, y, bubble, Math.sin(rise * Math.PI) * 0.65);
        } else {
            stamp(g, x, Math.round(g.rows * (0.55 + noise(i, 2) * 0.11) + Math.sin(t + i)), small, pulse);
        }
    }
}
