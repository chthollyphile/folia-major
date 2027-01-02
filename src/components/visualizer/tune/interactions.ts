import type { Body } from './actor';
import type { Pose } from './mood';
import { EDGE, type Doing } from './pet';

// The actor and its prop sample the same point in the doing, even on a slowed or paused clock.
type Stamp = (ctx: CanvasRenderingContext2D, x: number, y: number, rows: readonly string[]) => void;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const progress = (d: Doing) => clamp((d.age - EDGE) / Math.max(0.001, d.length - 2 * EDGE));
const release = 0.16, bounce = 0.6, caught = 0.9;

const reading = (p: number) => {
    const spread = Math.min(p, 1 - p);
    const line = clamp((p - 0.15) / 0.7) * 3;
    const turn = Math.min(Math.abs(line - 1), Math.abs(line - 2)) < 0.18;
    return { spread, line, turn };
};

const television = (p: number) => {
    const edge = Math.min(p, 1 - p);
    const program = clamp((p - 0.23) / 0.54);
    const hop = Math.round(Math.abs(Math.sin(program * 4 * Math.PI)) * 2);
    return { edge, program, hop };
};

// The return arc is shorter after losing energy to the bounce.
const flight = (p: number) => {
    const returning = p >= bounce;
    const u = clamp(returning ? (caught - p) / (caught - bounce) : (p - release) / (bounce - release));
    const lift = 4 * u * (1 - u) * (returning ? 11 : 23);
    return { u, lift };
};

export function interactionPose(d: Doing): Partial<Pose> {
    const p = progress(d);
    if (d.id === 'read') {
        const { line, turn, spread } = reading(p);
        const gaze = spread < 0.15 || turn ? 0 : Math.round((line % 1) * 3 - 1.5);
        return { arms: 'hold', eyes: 'down', gaze: Math.max(-1, Math.min(1, gaze)), dip: turn ? -1 : 0, up: false };
    }
    if (d.id === 'watchTV') {
        const { edge, hop, program } = television(p);
        const press = edge >= 0.08 && edge < 0.15;
        const low = edge < 0.17 ? 0 : edge < 0.24 ? 1 : 2;
        return {
            low, arms: press ? 'out' : 'down', gaze: 1, up: false, eyes: press ? 'down' : 'auto',
            kick: low === 2 && hop === 2 ? (program < 0.5 ? -1 : 1) : 0,
        };
    }
    const { lift } = flight(p);
    const reach = (p >= 0.13 && p < 0.21) || (p >= 0.85 && p < 0.95);
    const dip = p < 0.13 || (p >= caught && p < 0.96) ? 1 : p < 0.23 || lift > 18 ? -1 : 0;
    return { arms: reach ? 'out' : 'down', gaze: 1, up: lift > 7, eyes: lift < 3 ? 'down' : 'auto', dip, step: lift > 17 ? 1 : 0 };
}

const BOOKS = [
    ['.rrrrr.', '.ryrrb.', '.rrrrb.', '.bcccb.'],
    ['rrr.ccb', 'ryrbkkb', 'rrrbccb', 'bbbbbbr'],
    ['bccb.cccb', 'bkkcbckkb', 'bcccbrccb', 'bbbbbbbbb'],
    ['bcccc.ccccb', 'bckkcbckkcb', 'bcckcbckccb', 'bbbbbrbbbbb'],
];
const LAP_BOOKS = BOOKS.map(book => book.slice(0, 3));
const LEAVES = [
    ['...w', '..ww', '..wc', '..wc'], ['..w.', '..wc', '..wc', '..wc'], ['.w..', '.ww.', '.cw.', '.cw.'],
];

const CABINET = [
    '...s.....s....', '....s...s.....', '.....s.s......', '......s.......',
    '.bbbbbbbbbbbb.', 'boooooooooooob', 'bobkkkkkkkkbob', 'bobkkkkkkkkbob',
    'bobkkkkkkkkbsb', 'sbbkkkkkkkkbob', 'sbbkkkkkkkkbkb', 'bobkkkkkkkkbob',
    'boooooooooooob', '.bbbbbbbbbbbb.', '..bb......bb..', '.ss........ss.',
];
const SIGNAL = [['...ll...'], ['.llllll.'], ['llllllll'], ['uuuuuuuu', 'llllllll', 'uuuuuuuu']];
const SKY = ['uuuuuuyy', 'uuuuyuyy', 'uuuuuuuu', 'uuuuuuuu', 'uuuuuuuu', 'gggggggg'];
const BUNNY = [['w.w', 'wwk', 'www'], ['w.w', 'kww', 'www']];
const BALL = [['.rr.', 'rwyy', 'yyru', '.uu.'], ['.yr.', 'ywrr', 'uyyr', '.uu.'], ['.uy.', 'uwyr', 'uyyr', '.rr.']];
const FLAT = ['.rrr.', 'rwyyy', '.uuu.'];

/** Coordinates stay in the actor's local sheet so a turn mirrors the whole scene. */
export function paintInteraction(ctx: CanvasRenderingContext2D, d: Doing, body: Body, stamp: Stamp) {
    const p = progress(d);
    if (d.id === 'read') {
        const { spread, line, turn } = reading(p);
        const [x, y] = body.held;
        const books = y + 4 > body.ground ? LAP_BOOKS : BOOKS;
        const book = books[Math.min(3, Math.floor(spread / 0.05))];
        const top = Math.min(y, body.ground - 3);
        stamp(ctx, x - Math.floor(book[0].length / 2), top, book);
        if (turn) stamp(ctx, x - 2, top - 2, LEAVES[Math.round((line - Math.round(line)) * 6) + 1]);
        return;
    }
    if (d.id === 'watchTV') {
        const { edge, program, hop } = television(p);
        const y = body.ground - CABINET.length;
        stamp(ctx, 33, y, CABINET);
        stamp(ctx, 45, y + 6, [edge < 0.12 ? 'r' : 'g']);
        if (edge < 0.12) return;
        if (edge < 0.23) {
            const signal = SIGNAL[Math.floor((edge - 0.12) / 0.11 * 4)];
            stamp(ctx, 36, y + (signal.length === 1 ? 8 : 7), signal);
            return;
        }
        stamp(ctx, 36, y + 6, SKY);
        const along = Math.round(5 * (1 - Math.abs(program * 2 - 1)));
        stamp(ctx, 36 + along, y + 8 - hop, BUNNY[Number(program >= 0.5)]);
        return;
    }
    const [hx, hy] = body.hand;
    const { u, lift } = flight(p);
    const flying = p >= release && p <= caught;
    const x = flying ? Math.round(31 + 11 * u) : hx;
    const handHeight = p < bounce ? 12 : 13;
    const y = flying ? Math.round(handHeight + (body.ground - 4 - handHeight) * u - lift) : Math.min(hy - 3, body.ground - 4);
    if (Math.abs(p - bounce) < 0.013) stamp(ctx, 42, body.ground - 3, FLAT);
    else stamp(ctx, x, y, BALL[Math.floor(clamp((p - release) / (caught - release)) * 12) % BALL.length]);
}
