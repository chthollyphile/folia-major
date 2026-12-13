import type { Character } from './tuning';
import { paintPersona } from './portraits';
import { paintProps } from './props';
import type { Stage } from './stage';

// The listening character as 48 × 48 pixel art: the original figure, each persona via portraits.ts, every pose.
// Sprite coordinates are art pixels on the original 48 × 32 sheet.
const orange = '#d77757';
const shade = '#b25d40';
const dark = '#383838';
const cream = '#f2ebe0';
const gray = '#999999';
const brown = '#8a5a3a';
const guitar = ['..................hh', '...............nnnh.', '..bbb.......nnn.....',
    '.bbbbbb..nnn........', 'bbpkpbbnn...........', 'bbbppbbb............', '.bbbbbb.............'];

/**
 * Where a figure's parts are, in art pixels before the jump's lift: every character has the same joints, so the
 * props a little doing holds (props.ts) and what it puts into the scene (effects.ts) need nothing per character.
 */
export type Body = {
    /** The head's top row, the eyes' row, the mouth's row, the ground row (exclusive). */
    top: number;
    eyes: number;
    mouth: number;
    ground: number;
    /** The right hand (the one the doings use) and the middle of the two when they hold something in front. */
    hand: readonly [number, number];
    held: readonly [number, number];
};

/** The figure's base row in art pixels, before the jump: also where the sprite's anchor sits (the sheet adds 16). */
export function figureY(s: Stage, beat = 0) {
    const { act, t, pose } = s;
    const gait = act === 'walk' ? s.gait : pose.step;
    const rise = gait % 2;
    const bob = Number(beat % 1 < 0.3);
    // The free stops take the mood's nod and crouch; the guitar keeps its own strum bob, the tea its nod.
    const free = act === 'listen' || act === 'look';
    return act === 'fly' ? 9 + Math.round(Math.sin(t * 1.7) * 1.4) + pose.dip : act === 'type' ? 5 + bob : act === 'warm' ? 14 + bob
        : 12 - rise - (act === 'guitar' ? bob : 0) + (free || act === 'tea' ? pose.dip : 0) + (free ? pose.low : 0);
}

/** The sheet row the sprite is anchored at (the ground under the figure, or the desk, the log, the plane). */
export const sheetBase = (act: string) => 16 + (act === 'fly' ? 16 : act === 'type' ? 18 : act === 'warm' ? 26 : 22);

/**
 * The head's top and the mouth on the 48 × 48 sheet, lift included: where effects.ts puts Zs, notes and bubbles.
 * `beat` as for paintActor (the strum and the typing bob with it).
 */
export function headOnSheet(s: Stage, character: Character, beat: number) {
    const y = figureY(s, beat);
    const lift = 16 - s.pose.air;
    // The original's snow hat (scene 3) stands six pixels over its head.
    if (character === 'original') return { top: lift + y - (s.scene === 3 ? 6 : 0), mouth: lift + y + 5 };
    // A persona sitting at a free stop is drawn a pixel lower (portraits.ts).
    const sits = s.pose.low === 2 && (s.act === 'listen' || s.act === 'look') ? 1 : 0;
    const chin = y + sits + (s.act === 'fly' ? 5 : 3);
    return { top: lift + chin - 12, mouth: lift + chin - 2 };
}

/** `outline`, a CSS colour: a one-pixel rim around the figure, so white hair and robes stay visible on light paper. */
export function paintActor(ctx: CanvasRenderingContext2D, s: Stage, beat: number, character: Character, outline?: string) {
    ctx.clearRect(0, 0, 48, 48);
    ctx.save();
    // Extra rows above the original props accommodate horns and ears, and a jump.
    ctx.translate(0, 16 - s.pose.air);
    // A turn (the spin doing) mirrors the figure about its middle.
    if (s.pose.flip) {
        ctx.translate(48, 0);
        ctx.scale(-1, 1);
    }
    const { anchor, body } = paintPose(ctx, s, beat, character);
    if (body && s.trick) paintProps(ctx, s, body);
    ctx.restore();
    if (outline) paintOutline(ctx, outline);
    return 16 + anchor;
}

function paintOutline(ctx: CanvasRenderingContext2D, color: string) {
    const { data } = ctx.getImageData(0, 0, 48, 48);
    const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < 48 && y < 48 && data[(y * 48 + x) * 4 + 3] > 0;
    ctx.fillStyle = color;
    for (let y = 0; y < 48; y++) {
        for (let x = 0; x < 48; x++) {
            if (!solid(x, y) && (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) ctx.fillRect(x, y, 1, 1);
        }
    }
}

type Hands = { right: readonly [number, number]; left: readonly [number, number]; links?: number[][]; front?: boolean };

/** The original figure's hands for each pose: the two squares, the pixels joining a raised one to the body. */
function originalHands(y: number, arms: string, side: number, raised: number, gait: number, typing: number): Hands {
    const left = [16, y + 4 - Number(gait === 3) - typing] as const;
    switch (arms) {
        case 'wave': return { right: [30 + side, y - 2], left, links: [[30, y]] };
        case 'point': return { right: [31, y - 2], left, links: [[30, y]] };
        case 'up': return { right: [31, y - 2], left: [15, y - 2], links: [[30, y], [17, y]] };
        // In front of the body, by the mouth (row y + 5, x 23–24): a cup or a flower held there reads as drunk or smelt.
        case 'mouth': return { right: [26, y + 4], left, front: true };
        case 'eyes': return { right: [30, y + 1 - side], left: [16, y + side] };
        case 'head': return { right: [29 + side, y - 2], left, links: [[29 + side, y]] };
        case 'hold': return { right: [27, y + 5], left: [19, y + 5], front: true };
        case 'chest': return { right: [25, y + 4], left: [21, y + 4], front: true };
        case 'out': return { right: [32, y + 3], left, links: [[30, y + 4], [31, y + 4]] };
        case 'low': return { right: [31, y + 7], left, links: [[30, y + 6]] };
        default: return { right: [30, y + 4 - raised], left };
    }
}

function paintPose(ctx: CanvasRenderingContext2D, s: Stage, beat: number, character: Character): { anchor: number; body: Body | null } {
    const rect = (x: number, y: number, w: number, h: number, color = orange) => {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
    };
    const { act, time, t, pose } = s;
    // Walk frames: 0 and 2 both feet down, 1 the left pair lifted, 3 the right; the body rises while a foot passes.
    // Stepping in place to the beat lifts the same feet.
    const gait = act === 'walk' ? s.gait : pose.step;
    const bob = Number(beat % 1 < 0.3);
    const fly = act === 'fly';
    const typing = act === 'type';
    const warm = act === 'warm';
    const sip = act === 'tea' && time % 3 > 2;
    const y = figureY(s, beat);
    const glance = pose.gaze ?? (act === 'look' && !pose.up ? [0, -1, 0, 1][Math.floor(time / 1.2) % 4] : s.dir);
    const lookUp = pose.up ? 1 : pose.eyes === 'down' ? -1 : 0;
    const shut = t % 4.3 > 4.15 || sip || pose.eyes === 'closed';
    const eyes = shut ? 1 : 2;
    const key = Math.floor(t * 9) % 3;
    const raised = sip ? 3 : warm ? 2 : Number(typing && key === 1) || Number(gait === 1);
    let body: Body;
    if (character === 'original') {
        rect(18, y, 12, 8);
        const hands = originalHands(y, pose.arms, pose.side, raised, gait, Number(typing && key === 0));
        // A raised hand leaves the body's corner by a pixel; hands in front of the body are a shade darker.
        for (const [x, row] of hands.links ?? []) rect(x, row, 1, 1);
        rect(hands.left[0], hands.left[1], 2, 2, hands.front ? shade : orange);
        rect(hands.right[0], hands.right[1], 2, 2, hands.front ? shade : orange);
        for (const x of [20, 27]) rect(x + glance, y + 4 - eyes - lookUp, 1, eyes, '#1c1c1c');
        if (pose.mouth) rect(23, y + 5, 2, 2, '#1c1c1c');
        body = { top: y, eyes: y + 2, mouth: y + 5, ground: 22, hand: hands.right, held: [24, y + 5] };
    } else {
        body = paintPersona(ctx, character, s, y, shut, gait);
    }
    if (fly && character === 'original') {
        rect(18, y, 12, 1, dark);
        for (const x of [19, 26]) {
            rect(x, y - 2, 3, 2, gray);
            rect(x, y - 2, 1, 1, cream);
        }
    }
    if (fly) {
        for (let i = 0; i < 6; i++) rect(4, y - 1 + i, 2 + Math.floor(i / 2), 1, cream);
        rect(4, y, 1, 5);
        rect(6, y + 5, 36, 6, cream);
        rect(8, y + 8, 32, 1);
        rect(42, y + 6, 2, 4, brown);
        rect(16, y + 11, 18, 2, '#cbc1b2');
        rect(16, y + 12, 18, 1, dark);
        const spin = Math.floor(t * 12) % 2;
        rect(44, y + 2 + spin * 4, 1, 12 - spin * 8, gray);
        return { anchor: 16, body };
    }
    if (character === 'original' && s.scene === 2) {
        rect(17, y - 1, 14, 1, dark);
        for (const x of [16, 30]) rect(x, y + 1, 2, 3, gray);
    } else if (character === 'original' && s.scene === 3) {
        rect(19, y - 3, 10, 2, cream);
        rect(20, y - 4, 8, 1, cream);
        rect(18, y - 1, 12, 1, gray);
        rect(23, y - 6, 2, 2, cream);
        // The hat is the head's top now: a bird lands on it, an umbrella clears it.
        body = { ...body, top: y - 6 };
    }
    if (typing) {
        rect(18, 13, 12, 5, gray);
        rect(18, 13, 12, 1, cream);
        rect(23, 15, 3, 1);
        rect(24, 14, 1, 3);
        return { anchor: 18, body };
    }
    if (character === 'original') {
        [19, 21, 26, 28].forEach((x, i) => {
            // Legs one and three lift together, then two and four; never below the ground.
            const lift = Number(gait === 1 + 2 * (i % 2));
            const length = (warm ? 24 : 22) - y - 8 - lift;
            if (length > 0) rect(x, y + 8, 1, length);
        });
        // Sitting, a foot swings out to one side.
        if (pose.kick && pose.low === 2) rect(pose.kick < 0 ? 16 : 30, 21, 2, 1);
    }
    if (act === 'tea' || warm) {
        const mug = (sip ? 29 : 32) - (character === 'original' ? 0 : 3);
        const top = y + (character === 'original' ? 2 - Number(sip) : sip ? -1 : 4);
        rect(mug, top, 2, 3, cream);
        rect(mug + 2, top + 1, 1, 1, cream);
    }
    if (warm) {
        rect(9, 24, 30, 2, brown);
        rect(9, 24, 30, 1, cream);
        return { anchor: 26, body };
    }
    if (act === 'guitar') {
        // The guitar alone moves up and left on a persona; the props drawn after it stay on the figure.
        const shift = character === 'original' ? 0 : -2;
        guitar.forEach((line, i) => {
            for (let j = 0; j < line.length; j++) {
                const c = line[j];
                if (c !== '.') rect(16 + j + shift, y + 4 + i + shift, 1, 1, c === 'b' ? cream : c === 'n' ? brown : c === 'p' ? orange : dark);
            }
        });
        rect(18 + shift, y + 7 + bob + shift, 2, 1, character === 'original' ? orange : '#ffe3d3');
    }
    return { anchor: 22, body };
}
