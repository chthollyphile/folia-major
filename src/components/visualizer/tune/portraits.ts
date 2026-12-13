import type { Character } from './tuning';
import type { Stage } from './stage';

// One square per terminal art pixel. The face, bangs and shoulders share a grid with the original props.
type Persona = Exclude<Character, 'original'>;
const skin = '#ffe3d3';
const ink = '#27232b';
const white = '#fff9f5';
const palettes: Record<Persona, Record<string, string>> = {
    chatgpt: { h: white, a: '#c8a8e6', w: white, s: skin, k: ink },
    claude: { h: '#f58440', a: '#ffda66', w: '#fff0d7', s: skin, k: ink },
    deepseek: { h: '#5076bd', a: '#65c5ef', w: white, s: skin, k: '#384d84' },
    folia: { h: '#d1dcf6', a: '#659fff', w: white, s: skin, k: '#383342' },
    kimi: { h: '#d9d3f7', a: '#a0baf3', w: white, s: skin, k: '#292954', r: '#ff7064', y: '#ffe267', b: '#44dfbf' },
    glm: { h: '#49455b', a: '#577ec5', w: white, s: skin, k: '#242331', b: '#aabbdb' },
    gemini: { h: '#8980de', a: '#73e2f3', w: white, s: skin, k: '#47317a', p: '#ef9ad5' },
};

const head = [
    '.....hhhhhh.....',
    '...hhhhhhhhhh...',
    '..hhhhhhhhhhhh..',
    '.hhhhhhhhhhhhhh.',
    '.hhhhhhhhhhhhhh.',
    '.hhhhshhhhshhhh.',
    '.hhhssshhssshhh.',
    '.hhsssssssssshh.',
    '.hhsssssssssshh.',
    '.hhsssssssssshh.',
    '.hhhsssssssshhh.',
    '.hhhhsssssshhhh.',
];

const outfits = {
    chatgpt: ['.aaawwwaaa.', '.aawwwwwaa.', '...awwwa...', '..wwawaww..', '..wwwwwww..', '.wwwwwwwww.'],
    claude: ['.wwkkkkkww.', '.wwwkkkwww.', '..wkkwkkw..', '..kkwhwkk..', '.kkwwwwwkk.', '.kwwwwwwwk.'],
    deepseek: ['.kkwwkwwkk.', '.kkwkkkwkk.', '..kkwwwkk..', '..kwwwwwk..', '.kwwwwwwwk.', '.kkkkkkkkk.'],
    folia: ['.wwaawaaww.', '.wwaaaaaww.', '...wawaw...', '..waawaaw..', '..wwwwwww..', '.wwwwwwwww.'],
    kimi: ['.wwkkwkkww.', '.wwwkkkwww.', '...kwawk...', '..kkkwkkk..', '.kkkwwwkkk.', 'kkkwwwwwkkk'],
    glm: ['.wwkkwkkww.', '.wwwkkkwww.', '..kkkakkk..', '..kkkwkkk..', '.kkkwwwkkk.', '.kkwwwwwkk.'],
    gemini: ['.kkkwswkkk.', '.kkkwwwkkk.', '..kkkakkk..', '..kkahakk..', '.kkhhahhkk.', '.kwwwwwwwk.'],
};

const wings = ['.....aa', '...aaaa', '.aaaaaa', 'aaaaaa.', 'aa..a..', 'a......'];
const foliaLocks = ['hhhhh', 'hhhhh', 'hhhhh', 'hhhhh', '.hhhh', '.hhhh', '..hh.'];
const silverLocks = ['..hhh', '.hhhh', '.hahh', 'hhahh', 'haah.', '.aa..', '..a..'];
const darkLocks = ['hhhh', 'hhhk', 'hhhk', 'hahk', 'hahk', 'ahh.', '.h..'];
const tail = ['.....hh..', '...hhhhh.', '..hhhhhhh', 'hhhhhhhww', '.hhhhwww.', '....www..', '....w....'];
const locks = ['..hhh', '.hhhh', 'hhhhh', 'hhhhh', 'h.hh.', '..h..'];

// A raised hand drawn over the hair at the right shoulder: waving rocks it out and back on the beat, pointing
// reaches up and out towards the lyric banners. `c` is the sleeve.
const raised = {
    wave0: ['...ss.', '...ss.', '...ss.', '..cc..', '..cc..', '.cc...', 'cc....', 'c.....'],
    wave1: ['.....ss', '.....ss', '....ss.', '...cc..', '..cc...', '.cc....', 'cc.....', 'c......'],
    point: ['.......ss', '......ss.', '.....ss..', '....cc...', '...cc....', '..cc.....', '.cc......', 'cc.......'],
};

export function paintPersona(ctx: CanvasRenderingContext2D, id: Persona, s: Stage, y: number, closed: boolean, gait: number) {
    const sitting = s.pose.low === 2 && (s.act === 'listen' || s.act === 'look');
    if (!sitting) {
        paintFigure(ctx, id, s, y, closed, gait, false);
        return;
    }
    // Sitting on the ground: a pixel lower than crouching, with whatever would sink under the ground cut away.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, -64, 48, 64 + 22);
    ctx.clip();
    try {
        paintFigure(ctx, id, s, y + 1, closed, gait, true);
    } finally {
        ctx.restore();
    }
}

function paintFigure(ctx: CanvasRenderingContext2D, id: Persona, s: Stage, y: number, closed: boolean, gait: number, sitting: boolean) {
    const palette = palettes[id];
    const stamp = (x: number, top: number, rows: string[], mirror = false) => {
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            for (let j = 0; j < row.length; j++) {
                const color = palette[row[j]];
                if (!color) continue;
                ctx.fillStyle = color;
                ctx.fillRect(x + (mirror ? row.length - j - 1 : j), top + i, 1, 1);
            }
        }
    };
    const { act, t, time, pose } = s;
    const fly = act === 'fly';
    // Folia holds her headphones at the free stops, unless the hands are busy waving or pointing.
    const listening = id === 'folia' && (fly || act === 'listen' || act === 'look') && pose.arms === 'down';
    const chin = y + (fly ? 5 : 3);
    const top = chin - head.length;
    const sway = Math.round(Math.sin(t * 2));
    let hand: string[] | null = null;
    if (!fly) {
        for (const right of [false, true]) {
            if (id === 'kimi') {
                stamp((right ? 29 : 14) + sway, chin - 2, silverLocks, right);
            } else if (id === 'glm') {
                stamp(right ? 29 : 15, chin - 2, darkLocks, right);
            } else if (id === 'folia') {
                stamp(right ? 28 : 15, chin - 2, foliaLocks, right);
            } else {
                stamp((right ? 29 : 14) + sway, chin - 2, locks, right);
            }
            if (id === 'chatgpt') stamp(right ? 28 : 13, chin + 1, wings, right);
            if (sitting) {
                // Sitting: the feet stick out to the sides instead of standing under the robe.
                ctx.fillStyle = white;
                ctx.fillRect(right ? 28 : 17, 21, 3, 1);
            } else if (act !== 'type' && act !== 'warm') {
                // Feet apart on the contact frames; on a passing frame one foot lifts beside the other.
                const lift = Number(gait === (right ? 3 : 1));
                const spread = gait % 2 === 0 && act === 'walk' ? (right ? 1 : -1) : 0;
                ctx.fillStyle = white;
                ctx.fillRect((right ? 25 : 21) + spread, chin + 5, 2, 22 - chin - 5 - lift);
            }
        }
        if (id === 'glm') stamp(29, chin - 1 + sway, tail);
        if (id === 'deepseek') stamp(28, chin + 1 + sway, ['..hh..hh', '...hhhh.', '....hh..', '...hh...', 'hhhh....']);
        if (id === 'gemini') stamp(28, chin + 2 + sway, ['......h', '.....hh', 'h..hhhh', 'hhhhhh.', '.hhhh..']);
        stamp(19, chin, outfits[id]);
        const typing = Math.floor(t * 9) % 2;
        // Each arm swings forward with the opposite foot.
        const left = act === 'type' ? typing : Number(gait === 3);
        const right = act === 'type' ? 1 - typing : Number(gait === 1);
        if (!listening) {
            const sleeve = id === 'deepseek' || id === 'gemini' ? 'kk' : 'ww';
            stamp(19, chin + 1 - left, [sleeve, 'ss']);
            if (pose.arms === 'down') stamp(28, chin + 1 - right, [sleeve, 'ss']);
            else hand = (pose.arms === 'point' ? raised.point : pose.side ? raised.wave1 : raised.wave0).map(row => row.replaceAll('c', sleeve[0]));
        }
    }
    stamp(16, top, head);
    if (id === 'chatgpt') {
        for (const right of [false, true]) {
            stamp(right ? 27 : 17, top - 3, ['.hh.', 'hh..', 'hh..', 'hhh.', '.hhh'], right);
            stamp(right ? 30 : 14, top + 7, ['sss', '.ss'], right);
        }
        stamp(22, top - 2, ['.hh', 'hh.']);
        stamp(27, top + 2, ['.aaa.', 'aawwa', 'awawa', 'awwaa', '.aaa.', '..a..', '..a..']);
    } else if (id === 'claude') {
        stamp(29, top + 3, ['kkk.', 'kkk.', 'kkww', '.k.w', '...w']);
        stamp(27, top, ['a.a.a', '.aaa.', 'aahaa', '.aaa.', 'a.a.a']);
    } else if (id === 'deepseek') {
        stamp(18, top - 3, ['..hhh.', '.h...h', '.h....', '..h...']);
        stamp(17, top - 1, ['....ww.ww.....', '..wwwwwwwwww..', '.wwwhhhhhhhww.', 'wwhhhhhhhhhhww', 'whhhhhhhhhhhhw']);
        stamp(29, top + 2, ['a..a', 'aaaa', 'a..a']);
        for (const right of [false, true]) stamp(right ? 31 : 13, top + 7, ['..h', '.hh', 'www'], right);
    } else if (id === 'kimi') {
        stamp(17, top - 2, ['....ww.ww.....', '..wwwwwwwww...', '.wwaaaaaaaaww.', 'wwahhhhhhhhaww', 'wahhhhhhhhhhha']);
        stamp(28, top + 3, ['kk..kk', 'kkwwkk', '.kkkk.', '.k..k.', 'k...kk']);
        stamp(26, top - 1, ['...w......', '..wkw..rrr', '.wkkkw.yyy', 'wkkkkkwbbb', 'wwwwwww...']);
        stamp(31, top + 5, ['a', 'a', 'a', 'ww', 'ww']);
    } else if (id === 'glm') {
        for (const right of [false, true]) {
            stamp(right ? 29 : 12, top, ['....hhh', '..hhhhh', 'hhhhhhh', '.hwwwhh', '...wwhh'], right);
        }
        stamp(18, top - 2, ['...ww..ww...', '.wwwwwwwwww.', 'wwkkkkkkkkww', 'wkkkkkkkkkkw', 'wkbkkbbkkbkw', '.kkbbkkbbkk.', '..www..www..']);
        stamp(30, top + 3, ['aw.', 'a.w', 'a..', 'a..', 'bb.', 'bw.', 'b..']);
    } else if (id === 'folia') {
        stamp(23, top - 3, ['hh.', '.hh', '.h.']);
        for (const right of [false, true]) {
            stamp(right ? 27 : 17, top - 2, ['w...', 'www.', 'wwww', '.www'], right);
            stamp(right ? 29 : 14, top + 4, ['..hkh', '.hhkh', '.hkhh', '.hkkk', 'hhkkk', 'hhkkk', '.hkkh', '.hhhh'], right);
            if (listening) stamp(right ? 27 : 16, top + 9, ['.s...', '.ss..', '..ss.', '...sw', '...ww'], right);
        }
        stamp(17, top, ['....hhhhhh....', '..kkkkkkkkkk..', '.kkhhhhhhhhkk.', 'kkhhhhhhhhhhkk', 'khhhhhhhhhhhhk']);
        stamp(28, top + 3, ['aaa', 'a..', 'aaa', 'a..', 'a..']);
        if (listening) {
            stamp(20, top + 8, ['kkk..kkk']);
            return;
        }
    } else {
        for (const right of [false, true]) stamp(right ? 27 : 17, top - 2, ['ph..', 'pph.', 'ppph', 'pphh', 'phhh'], right);
        stamp(22, top - 3, ['.hhh', 'hh..', 'h...']);
        stamp(27, top + 2, ['..a..', '..a..', 'aaaaa', '..a..', '..a..']);
        for (const right of [false, true]) stamp(right ? 30 : 15, top + 5, ['.hh', 'hhh', 'hhh', '.hh'], right);
    }
    if (hand) stamp(30, chin - hand.length, hand);
    const glance = act === 'look' && !pose.up ? [0, -1, 0, 1][Math.floor(time / 1.2) % 4] : s.dir;
    const up = Number(pose.up);
    for (const right of [false, true]) {
        ctx.fillStyle = id === 'gemini' ? (right ? '#f6bb10' : '#ca3889') : ink;
        ctx.fillRect((right ? 26 : 21) + glance, top + (closed ? 9 : 7) - up, closed ? 2 : 1, closed ? 1 : 3);
    }
}
