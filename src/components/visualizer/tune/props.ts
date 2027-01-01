import type { Body } from './actor';
import { paintInteraction } from './interactions';
import { edgeOf } from './tricks';
import type { Stage } from './stage';

// What a little doing holds or brings onto the sheet, in the same pixel strings as the figures: a book, a cup, a
// yo-yo, an umbrella, a cat at the feet. Each is placed by the figure's joints (Body), so it fits every character.
// The colours are fixed prop colours; the one-pixel rim on light paper (actor.ts) keeps them readable.

const COLORS: Record<string, string> = {
    k: '#2b2b33', w: '#fff9f5', b: '#8a5a3a', c: '#f2ebe0', r: '#e0605a', y: '#f6c945', g: '#5fae5a',
    p: '#f29bc0', u: '#5b8fd6', o: '#e8964a', s: '#9a9a9a', l: '#d8ecff',
};

const BOOK = ['bbbbb.bbbbb', 'bcccckccccb', 'bckkcbckkcb', 'bcccckccccb', 'bbbbbbbbbbb'];
const CUP = ['ccc.', 'cccc', 'ccc.'];
const PLANE = ['w....', 'www..', 'wwwww'];
const STONE = ['ss', 'ss'];
const SPROUT = [['g...g', '.g.g.', '..g..', '..g..'], ['.g..g', '..gg.', '..g..', '..g..']];
const UMBRELLA = ['.......rrrrrrr.......', '....rrrrrrrrrrrrr....', '.rrrrrrrrrrrrrrrrrrr.', 'rrrrrrrrrrrrrrrrrrrrr', 'k....k....k....k....k'];
const FLOWER = ['.p.', 'pyp', '.p.', '.g.', '.g.'];
const CAT = [
    ['.o...o....', '.ooooo...o', '.okook..o.', '.ooooooo..', '..oooooo..', '..o.o.o.o.'],
    ['.o...o....', '.ooooo....', '.okook...o', '.oooooooo.', '..oooooo..', '..o.o.o.o.'],
];
const SHADES = ['kkkkkkkkkkk', '.kkk...kkk.'];
const BIRD = [['..uu..', '.uuku.', 'uuuuuy', '..y.y.'], ['......', '..uu..', '.uukuy', 'uuuuu.']];
const FISH = [['..u....u', '.uuuu.uu', 'ukuuuuu.', '.uuuu.uu'], ['..u.....', '.uuuu..u', 'ukuuuuuu', '.uuuu..u']];

function stamp(ctx: CanvasRenderingContext2D, x: number, y: number, rows: readonly string[]) {
    for (let i = 0; i < rows.length; i++) {
        for (let j = 0; j < rows[i].length; j++) {
            const color = COLORS[rows[i][j]];
            if (!color) continue;
            ctx.fillStyle = color;
            ctx.fillRect(x + j, y + i, 1, 1);
        }
    }
}

const dot = (ctx: CanvasRenderingContext2D, x: number, y: number, color: string, w = 1, h = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
};

/** The tinker doing's object, by where the character stands: something in the scene, or a sprout it brings. */
export function tinkerTarget(s: Stage): 'deck' | 'lamp' | 'cabin' | 'sprout' {
    const near = (spot: number) => Math.abs(s.spot - spot) < 0.01;
    if (s.scene === 2 && near(0.53)) return 'deck';
    if (s.scene === 1 && near(0.52)) return 'lamp';
    if (s.scene === 3 && near(0.7)) return 'cabin';
    return 'sprout';
}

export function paintProps(ctx: CanvasRenderingContext2D, s: Stage, body: Body) {
    const d = s.trick;
    if (!d) return;
    // Props come and go with the doing's way in and out, held only in between.
    const on = !edgeOf(d);
    const c = d.clock;
    const [hx, hy] = body.hand;
    const [mx, my] = body.held;
    switch (d.id) {
        case 'read':
        case 'watchTV':
        case 'toss':
            if (on) paintInteraction(ctx, d, body, stamp);
            return;
        case 'doze':
            if (!on || s.pose.arms !== 'hold') return;
            // Above the ground when sitting with it in the lap.
            stamp(ctx, mx - 5, Math.min(my - 1, body.ground - BOOK.length - 1), BOOK);
            return;
        case 'drink':
            if (!on || s.pose.arms === 'down') return;
            stamp(ctx, s.pose.arms === 'mouth' ? hx - 1 : mx - 2, s.pose.arms === 'mouth' ? hy - 1 : my - 1, CUP);
            return;
        case 'yoyo': {
            if (!on) return;
            // Down and up on its string, never under the feet.
            const length = Math.min(3 + Math.round(6 * Math.abs(Math.sin(c * 3))), Math.max(2, body.ground - 3 - hy));
            for (let i = 1; i < length; i++) dot(ctx, hx + 1, hy + 1 + i, COLORS.c);
            dot(ctx, hx, hy + length, COLORS.r, 3, 2);
            return;
        }
        case 'juggle': {
            if (!on) return;
            for (const offset of [0, 0.5]) {
                const u = (c * 0.9 + offset) % 1;
                const x = Math.round(mx - 5 + 10 * (u < 0.5 ? u * 2 : 2 - u * 2));
                // From hand to hand over the head.
                const y = Math.round(my - 2 - (my - body.top + 5) * Math.sin(u * Math.PI));
                dot(ctx, x, y, offset ? COLORS.y : COLORS.r, 2, 2);
            }
            return;
        }
        case 'paperPlane':
            if (on && c < 0.9) stamp(ctx, mx - 2, my - 2, PLANE);
            return;
        case 'kickStone': {
            if (c < 1) {
                stamp(ctx, 33, body.ground - 2, STONE);
                return;
            }
            const x = Math.round(33 + (c - 1) * 22);
            const hop = Math.round(3 * Math.max(0, Math.sin((c - 1) * 6)) * Math.exp(-(c - 1)));
            if (x < 47) stamp(ctx, x, body.ground - 2 - hop, STONE);
            return;
        }
        case 'tinker':
            if (tinkerTarget(s) === 'sprout' && d.age > 0.1) {
                const poked = s.pose.arms === 'out' ? 1 : 0;
                stamp(ctx, 34 + poked, body.ground - 4, SPROUT[poked && Math.floor(c * 8) % 2 ? 1 : 0]);
            }
            return;
        case 'umbrella':
            if (!on) return;
            // Held beside the cheek: the shaft up from the hand, the canopy over the whole figure (x 14..34).
            stamp(ctx, 14, body.top - 8, UMBRELLA);
            for (let y = body.top - 4; y < hy; y++) dot(ctx, hx + 1, y, COLORS.k);
            return;
        case 'smellFlower':
            if (on) stamp(ctx, hx - 2, hy - 4, FLOWER);
            return;
        case 'petCat': {
            const purr = Math.floor(c * 3) % 2;
            const enter = Math.min(1, d.age / 0.6);
            const leave = Math.min(1, (d.length - d.age) / 0.6);
            // Settled where the low hand reaches it (x 30–32).
            const x = Math.round(33 + (1 - Math.min(enter, leave)) * 14);
            if (x < 46) stamp(ctx, x, body.ground - 6, CAT[purr]);
            return;
        }
        case 'catchSnow':
            if (on && c % 2 > 1.2) dot(ctx, hx + 1, hy - 1, COLORS.l);
            return;
        case 'kite':
            if (!on) return;
            // The string leaves the hand towards the kite, up and right off the sheet (effects.ts draws it).
            for (let i = 1; i < 12; i += 2) dot(ctx, hx + 1 + i, hy - Math.round(i * 0.9), COLORS.c);
            return;
        case 'sunglasses':
            if (!on) return;
            stamp(ctx, 19, body.eyes, SHADES);
            if (c % 2.5 < 0.25) dot(ctx, 21, body.eyes, COLORS.w);
            return;
        case 'birdOnHead': {
            const arrive = Math.min(1, d.age / 0.5);
            const leave = Math.min(1, (d.length - d.age) / 0.5);
            const away = Math.round((1 - Math.min(arrive, leave)) * 14);
            const hop = Math.floor(c * 2.5) % 3 === 0 ? 1 : 0;
            stamp(ctx, 22 + away, body.top - 4 - hop - away, BIRD[Math.floor(c * 5) % 2 && away ? 1 : 0]);
            return;
        }
        case 'fish':
            if (on) stamp(ctx, mx - 4, my - 2, FISH[Math.floor(c * 6) % 2]);
            return;
        // Only the pose (tricks.ts) or the grid (effects.ts): nothing held.
        case 'bubbles': case 'butterfly': case 'fireflies': case 'heartHands': case 'hum': case 'lookAround':
        case 'moonGaze': case 'rubEyes': case 'scratch': case 'spin': case 'stargaze': case 'stretch': case 'swingLegs':
        case 'waveBye': case 'yawn':
            return;
    }
}
