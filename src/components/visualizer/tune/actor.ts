import type { Character } from './tuning';
import { paintPersona } from './portraits';
import type { Stage } from './stage';

// The listening character as 48 × 48 pixel art: the original figure, each persona via portraits.ts, every pose.
// Sprite coordinates are art pixels on the original 48 × 32 sheet.
const orange = '#d77757';
const dark = '#383838';
const cream = '#f2ebe0';
const gray = '#999999';
const brown = '#8a5a3a';
const guitar = ['..................hh', '...............nnnh.', '..bbb.......nnn.....',
    '.bbbbbb..nnn........', 'bbpkpbbnn...........', 'bbbppbbb............', '.bbbbbb.............'];

/** `outline`, a CSS colour: a one-pixel rim around the figure, so white hair and robes stay visible on light paper. */
export function paintActor(ctx: CanvasRenderingContext2D, s: Stage, beat: number, character: Character, outline?: string) {
    ctx.clearRect(0, 0, 48, 48);
    ctx.save();
    // Extra rows above the original props accommodate horns and ears, and a jump.
    ctx.translate(0, 16 - s.pose.air);
    const anchor = paintPose(ctx, s, beat, character);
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

function paintPose(ctx: CanvasRenderingContext2D, s: Stage, beat: number, character: Character) {
    const rect = (x: number, y: number, w: number, h: number, color = orange) => {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
    };
    const { act, time, t, pose } = s;
    // Walk frames: 0 and 2 both feet down, 1 the left pair lifted, 3 the right; the body rises while a foot passes.
    // Stepping in place to the beat lifts the same feet.
    const gait = act === 'walk' ? s.gait : pose.step;
    const rise = gait % 2;
    const bob = Number(beat % 1 < 0.3);
    const fly = act === 'fly';
    const typing = act === 'type';
    const warm = act === 'warm';
    const sip = act === 'tea' && time % 3 > 2;
    // The free stops take the mood's nod and crouch; the guitar keeps its own strum bob, the tea its nod.
    const free = act === 'listen' || act === 'look';
    const y = fly ? 9 + Math.round(Math.sin(t * 1.7) * 1.4) + pose.dip : typing ? 5 + bob : warm ? 14 + bob
        : 12 - rise - (act === 'guitar' ? bob : 0) + (free || act === 'tea' ? pose.dip : 0) + (free ? pose.low : 0);
    const glance = act === 'look' && !pose.up ? [0, -1, 0, 1][Math.floor(time / 1.2) % 4] : s.dir;
    const lookUp = Number(pose.up);
    const eyes = t % 4.3 > 4.15 || sip ? 1 : 2;
    const key = Math.floor(t * 9) % 3;
    const raised = sip ? 3 : warm ? 2 : Number(typing && key === 1) || Number(gait === 1);
    if (character === 'original') {
        rect(18, y, 12, 8);
        rect(16, y + 4 - Number(gait === 3) - Number(typing && key === 0), 2, 2);
        // A raised hand leaves the body's corner: waving it rocks a pixel on the beat, pointing reaches up and out.
        if (pose.arms === 'wave') {
            rect(30, y, 1, 1);
            rect(30 + pose.side, y - 2, 2, 2);
        } else if (pose.arms === 'point') {
            rect(30, y, 1, 1);
            rect(31, y - 2, 2, 2);
        } else rect(30, y + 4 - raised, 2, 2);
        for (const x of [20, 27]) rect(x + glance, y + 4 - eyes - lookUp, 1, eyes, '#1c1c1c');
    } else {
        paintPersona(ctx, character, s, y, eyes === 1, gait);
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
        return 16;
    }
    if (character === 'original' && s.scene === 2) {
        rect(17, y - 1, 14, 1, dark);
        for (const x of [16, 30]) rect(x, y + 1, 2, 3, gray);
    } else if (character === 'original' && s.scene === 3) {
        rect(19, y - 3, 10, 2, cream);
        rect(20, y - 4, 8, 1, cream);
        rect(18, y - 1, 12, 1, gray);
        rect(23, y - 6, 2, 2, cream);
    }
    if (typing) {
        rect(18, 13, 12, 5, gray);
        rect(18, 13, 12, 1, cream);
        rect(23, 15, 3, 1);
        rect(24, 14, 1, 3);
        return 18;
    }
    if (character === 'original') [19, 21, 26, 28].forEach((x, i) => {
        // Legs one and three lift together, then two and four.
        const lift = Number(gait === 1 + 2 * (i % 2));
        rect(x, y + 8, 1, (warm ? 24 : 22) - y - 8 - lift);
    });
    if (act === 'tea' || warm) {
        const mug = (sip ? 29 : 32) - (character === 'original' ? 0 : 3);
        const top = y + (character === 'original' ? 2 - Number(sip) : sip ? -1 : 4);
        rect(mug, top, 2, 3, cream);
        rect(mug + 2, top + 1, 1, 1, cream);
    }
    if (warm) {
        rect(9, 24, 30, 2, brown);
        rect(9, 24, 30, 1, cream);
        return 26;
    }
    if (act === 'guitar') {
        if (character !== 'original') ctx.translate(-2, -2);
        guitar.forEach((line, i) => {
            for (let j = 0; j < line.length; j++) {
                const c = line[j];
                if (c !== '.') rect(16 + j, y + 4 + i, 1, 1, c === 'b' ? cream : c === 'n' ? brown : c === 'p' ? orange : dark);
            }
        });
        rect(18, y + 7 + bob, 2, 1, character === 'original' ? orange : '#ffe3d3');
    }
    return 22;
}
