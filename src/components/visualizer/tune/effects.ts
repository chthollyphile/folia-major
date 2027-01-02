import { headOnSheet, sheetBase } from './actor';
import { crescent, note, stamp } from './decorations';
import type { Grid } from './grid';
import { EDGE } from './pet';
import { tinkerTarget } from './props';
import { hillGround, type Stage } from './stage';
import type { Character } from './tuning';

// What a little doing puts into the scene, as characters in the grid like the scenery accents (decorations.ts):
// Zs over a dozing head, notes, bubbles, a question mark, a paper plane gliding off, a butterfly, raindrops off an
// umbrella, stars, the moon, snowflakes, a kite, a heart, fireflies, and the scenery a tinkering hand sets going.
// Positions come from the figure's sheet (actor.ts), so they follow any character, any size and the jump.

const HEART = ['.#.#.', '#####', '#####', '.###.', '..#..'];
/** Block art (two rows to a cell) for what must read against the scenery's characters. */
const PLANE = ['##...', '.####', '##...', '.....'];
const KITE = ['.#.', '###', '###', '.#.'];
const TWINKLE = ['.#.', '###', '.#.', '...'];
const DOT = ['...', '.#.'];
/** A falling snowflake and a smaller one, as block art (decorations.stamp: two rows to a cell). */
const FLAKE = ['#', '#'];
const SPECK = ['#', '.'];
/** Stars over the head for stargazing, as sheet offsets: x from the middle, y from the head's top. */
const STARS = [-12, -10, 10, -14, 2, -20];

/** Below this a cell is left to the scenery: a nearly dark character would punch a hole in it. */
const FAINT = 0.05;

/** `beat` as for paintActor, so the head is where the sprite has it. */
export function drawEffects(g: Grid, s: Stage, character: Character, beat: number) {
    const d = s.trick;
    if (!d) return;
    // Cells per art pixel: across, and down (a cell is twice as tall as wide).
    const ux = Math.min(g.cols, 2 * g.rows) / 115;
    const uy = ux / 2;
    const base = sheetBase(s.act);
    const at = (ax: number, ay: number) => [s.x + (ax - 24) * ux, s.y - (base - ay) * uy] as const;
    const put = (x: number, y: number, char: string, light: number) => {
        if (light >= FAINT) g.put(Math.round(x), Math.round(y), char, light, 1);
    };
    const art = (x: number, y: number, rows: string[], light: number) => {
        if (light >= FAINT) stamp(g, Math.round(x), Math.round(y), rows, light);
    };
    const head = headOnSheet(s, character, beat);
    const persona = character !== 'original';
    const [, top] = at(24, head.top);
    // Past the hair on the right: the sprite is opaque, so anything drawn behind the head is hidden.
    const edge = persona ? 37 : 31;
    const [right] = at(edge, head.top);
    // The open palm is a fixed offset from the mouth even with a snow hat on.
    const [outX, outY] = at(32, head.mouth + (persona ? 3 : -2));
    const c = d.clock;
    const fade = Math.min(1, d.age / EDGE, (d.length - d.age) / EDGE);
    switch (d.id) {
        case 'doze':
            for (let k = 0; k < 3; k++) {
                const ph = (c * 0.45 + k / 3) % 1;
                put(right + ph * 5, top - 1 - ph * 4, ph < 0.4 ? 'z' : 'Z', 0.85 * Math.sin(ph * Math.PI) * fade);
            }
            return;
        case 'hum':
            for (let k = 0; k < 2; k++) {
                const ph = (c * 0.5 + k / 2) % 1;
                art(right + 1 + ph * 6 + k * 3, top - 3 - ph * 4, note, 0.8 * Math.sin(ph * Math.PI) * fade);
            }
            return;
        case 'bubbles':
            for (let k = 0; k < 4; k++) {
                const ph = (c * 0.6 + k / 4) % 1;
                const char = ph < 0.3 ? 'o' : ph < 0.88 ? 'O' : '*';
                // Blown from the mouth out past the hair, rising as they go.
                const [x, y] = at(edge + ph * 12 + Math.sin(ph * 6 + k), head.mouth - ph * 16);
                put(x, y, char, 0.75 * fade);
            }
            return;
        case 'scratch':
        case 'lookAround':
            if (d.id === 'scratch' || (c > 1.2 && c < 2.8)) put(right + 1, top - 2, '?', (Math.floor(c * 3) % 3 ? 0.9 : 0.6) * fade);
            return;
        case 'paperPlane': {
            if (c < 1.1) return;
            const u = Math.min(1, (c - 1.1) / Math.max(0.5, d.length - 1.1));
            const x = outX + u * g.cols * 0.3;
            const y = outY - 6 * Math.sin(u * Math.PI) + u * 3;
            const light = 0.9 * Math.min(1, (1 - u) * 4);
            art(x - 2, y - 1, PLANE, light);
            return;
        }
        case 'butterfly': {
            // Round the head, a little wider than it, so the figure does not hide it.
            const angle = c * 1.6 + d.variant * 6;
            const [x, y] = at(24 + Math.cos(angle) * 15, head.top - 3 + Math.sin(angle * 1.3) * 4);
            const open = Math.floor(c * 8) % 2;
            put(x, y, open ? '}' : ')', 0.9 * fade);
            put(x + 1, y, open ? '{' : '(', 0.9 * fade);
            return;
        }
        case 'tinker':
            tinker(g, s, c, s.pose.arms === 'out', fade);
            return;
        case 'umbrella': {
            // Off the canopy's two edges (props.ts: x 14..34, four rows above the head) to the ground.
            const [left, rim] = at(13, head.top - 4);
            const [edgeRight] = at(35, head.top - 4);
            const [, ground] = at(24, base);
            for (let k = 0; k < 4; k++) {
                const ph = (c * 1.5 + k / 4) % 1;
                put(k % 2 ? edgeRight : left, rim + ph * (ground - rim), ph < 0.5 ? '\'' : ',', 0.85 * fade);
            }
            for (let k = 0; k < 8; k++) put(s.x + (k - 3.5) * 4, rim - 7 + ((c * 8 + k * 1.7) % 6), '/', 0.6 * fade);
            return;
        }
        case 'stargaze':
            for (let k = 0; k < STARS.length; k += 2) {
                const [x, y] = at(24 + STARS[k], head.top + STARS[k + 1]);
                art(x - 1, y, Math.floor(c * 2 + k) % 3 ? TWINKLE : DOT, (0.65 + 0.3 * Math.sin(c * 4 + k)) * fade);
            }
            return;
        case 'moonGaze':
            art(s.x + 4, top - 9, crescent, 0.85 * fade);
            return;
        case 'catchSnow':
            for (let k = 0; k < 5; k++) {
                const ph = (c * 0.5 + k * 0.37) % 1;
                // Small blocks, not '*': the snow scene's own flakes and drifts are characters already.
                art(outX + (k - 2) * 2 + Math.sin(c + k), outY - 8 + ph * 8, k % 2 ? FLAKE : SPECK, 0.9 * Math.sin(ph * Math.PI) * fade);
            }
            return;
        case 'kite': {
            const kx = outX + 12 + Math.sin(c * 1.2) * 2;
            const ky = outY - 8 + Math.sin(c * 1.7);
            const light = 0.9 * fade;
            art(kx - 1, ky - 1, KITE, light);
            for (let i = 0; i < 3; i++) put(kx - 2 - i, ky + 2 + i * 0.6, (Math.floor(c * 4) + i) % 2 ? '~' : '-', light * 0.8);
            const steps = Math.max(2, Math.round(Math.hypot(kx - outX, ky - outY) / 2));
            for (let i = 1; i < steps; i++) put(outX + (kx - outX) * i / steps, outY + (ky + 1 - outY) * i / steps, '.', 0.5 * fade);
            return;
        }
        case 'heartHands': {
            const ph = Math.min(1, Math.max(0, (c - 0.3) / 2));
            art(s.x - 2, top - 2 - ph * 5, HEART, 0.9 * (1 - ph * 0.5) * fade);
            return;
        }
        case 'fireflies':
            for (let k = 0; k < 6; k++) {
                const angle = c * (0.8 + k * 0.15) + k;
                const pulse = Math.max(0, Math.sin(c * 4 + k * 1.3));
                // Round the figure, wider than it: inside, the sprite would hide them.
                const [x, y] = at(24 + Math.cos(angle) * 19, head.top + 10 + Math.sin(angle) * 8);
                put(x, y, pulse > 0.6 ? '*' : '.', (0.35 + 0.6 * pulse) * fade);
            }
            return;
        // Only the pose (tricks.ts) or the props on the sheet (props.ts): nothing in the grid.
        case 'birdOnHead': case 'drink': case 'fish': case 'juggle': case 'kickStone': case 'petCat': case 'read':
        case 'rubEyes': case 'smellFlower': case 'spin': case 'stretch': case 'sunglasses': case 'swingLegs':
        case 'toss': case 'watchTV': case 'waveBye': case 'yawn': case 'yoyo':
    }
}

/** The scenery a tinkering hand sets going: the record player spins fast (scenes.ts), the lamp flares, the cabin's
 * windows light up and its chimney puffs. A sprout, where there is nothing, is on the sheet (props.ts). */
function tinker(g: Grid, s: Stage, age: number, poking: boolean, fade: number) {
    const target = tinkerTarget(s);
    const put = (x: number, y: number, char: string, light: number) => {
        if (light >= FAINT) g.put(x, y, char, light, 1);
    };
    if (target === 'lamp') {
        const x = Math.floor(s.world * 0.52) + 9;
        put(x - s.cam + 1, hillGround(g, x) - 6, poking && Math.floor(age * 8) % 2 ? 'O' : '*', 0.7 + 0.3 * fade);
    } else if (target === 'cabin') {
        const cabin = Math.floor(s.world * 0.7) - s.cam + 6;
        const light = poking ? 1 : 0.7;
        for (const x of [cabin + 5, cabin + 9]) {
            put(x, g.floor - 2, '#', light * fade);
            put(x + 1, g.floor - 2, '#', light * fade);
        }
        for (let k = 0; k < 3; k++) {
            const ph = (age * 0.7 + k / 3) % 1;
            put(cabin + 6 + Math.round(ph * 3), g.floor - 9 - Math.round(ph * 6), 'O', 0.6 * Math.sin(ph * Math.PI) * fade);
        }
    } else if (target === 'deck') {
        const deck = Math.floor(s.world * 0.53) - s.cam + 8;
        for (let k = 0; k < 2; k++) {
            const ph = (age * 0.6 + k / 2) % 1;
            const light = 0.8 * Math.sin(ph * Math.PI) * fade;
            if (light >= FAINT) stamp(g, deck + 8 + k * 4, Math.round(g.floor - 6 - ph * 5), note, light);
        }
    }
}
