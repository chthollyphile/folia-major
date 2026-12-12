import type { Stage } from './stage';

// Sprite coordinates are art pixels on the original 48 × 32 sheet.
const orange = '#d77757';
const dark = '#383838';
const cream = '#f2ebe0';
const gray = '#999999';
const brown = '#8a5a3a';
const guitar = ['..................hh', '...............nnnh.', '..bbb.......nnn.....',
    '.bbbbbb..nnn........', 'bbpkpbbnn...........', 'bbbppbbb............', '.bbbbbb.............'];

export function paintActor(ctx: CanvasRenderingContext2D, s: Stage, beat: number) {
    ctx.clearRect(0, 0, 48, 32);
    const rect = (x: number, y: number, w: number, h: number, color = orange) => {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
    };
    const { act, time, t } = s;
    const step = act === 'walk' ? Math.floor(time * 6) % 2 : 0;
    const bob = Number(beat % 1 < 0.3);
    const fly = act === 'fly';
    const typing = act === 'type';
    const warm = act === 'warm';
    const sip = act === 'tea' && time % 3 > 2;
    const y = fly ? 9 + Math.round(Math.sin(t * 1.7) * 1.4) : typing ? 5 + bob : warm ? 14 + bob
        : 12 - step - (act === 'listen' || act === 'guitar' ? bob : 0);
    const glance = act === 'look' ? [0, -1, 0, 1][Math.floor(time / 1.2) % 4] : s.dir;
    const eyes = t % 4.3 < 0.15 || sip ? 1 : 2;
    const key = Math.floor(t * 9) % 3;
    rect(18, y, 12, 8);
    rect(16, y + 4 - step - Number(typing && key === 0), 2, 2);
    const raised = sip ? 3 : warm || (act === 'listen' && beat % 2 < 1) ? 2 : Number(typing && key === 1);
    rect(30, y + 4 - raised, 2, 2);
    for (const x of [20, 27]) rect(x + glance, y + 4 - eyes, 1, eyes, '#1c1c1c');
    if (fly) {
        rect(18, y, 12, 1, dark);
        for (const x of [19, 26]) {
            rect(x, y - 2, 3, 2, gray);
            rect(x, y - 2, 1, 1, cream);
        }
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
    if (s.scene === 2) {
        rect(17, y - 1, 14, 1, dark);
        for (const x of [16, 30]) rect(x, y + 1, 2, 3, gray);
    } else if (s.scene === 3) {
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
    [19, 21, 26, 28].forEach((x, i) => {
        const lift = act === 'walk' ? (step + i) % 2 : 0;
        rect(x, y + 8, 1, (warm ? 24 : 22) - y - 8 - lift);
    });
    if (act === 'tea' || warm) {
        rect(sip ? 29 : 32, y + 2 - Number(sip), 2, 3, cream);
        rect(sip ? 31 : 34, y + 3 - Number(sip), 1, 1, cream);
    }
    if (warm) {
        rect(9, 24, 30, 2, brown);
        rect(9, 24, 30, 1, cream);
        return 26;
    }
    if (act === 'guitar') {
        guitar.forEach((line, i) => {
            for (let j = 0; j < line.length; j++) {
                const c = line[j];
                if (c !== '.') rect(16 + j, y + 4 + i, 1, 1, c === 'b' ? cream : c === 'n' ? brown : c === 'p' ? orange : dark);
            }
        });
        rect(18, y + 7 + bob, 2, 1);
    }
    return 22;
}
