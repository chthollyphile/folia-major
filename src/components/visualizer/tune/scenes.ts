import { type Grid, noise, terrain } from './grid';
import { landscape } from './landscape';
import type { Pose } from './mood';
import type { Doing } from './pet';
import { stage, type Stage } from './stage';

// One frame of a scene into the grid: the sky and the room or landscape behind the character.
// Room furniture and actor stops share the same scrolling world.
function room(g: Grid, s: Stage) {
    const { cam, world, t } = s;
    const at = (p: number) => Math.floor(world * p) - cam;
    const f = g.floor;
    for (let x = 0; x < g.cols; x++) {
        const wx = x + cam;
        for (let y = 0; y < g.rows; y++) {
            const beam = Math.abs(wx - world * 0.3 + 12);
            const light = 0.17 + 0.47 * Math.exp(-Math.hypot(beam, (y - f + 6) * 2) / 16);
            if (y > f) {
                const seam = Math.floor((x - g.cols / 2) / (1 + (y - f) / 12) + cam) % 11 === 0;
                g.put(x, y, seam ? (x > g.cols / 2 ? '\\' : '/') : y % 4 === 0 ? '_' : '.', light);
            } else {
                const wall = y > f - 5 ? '|   ' : ['|   .   ', '|  .:.  ', '|   .   ', '|       '][y % 4];
                g.put(x, y, y === f || y === f - 5 ? '=' : wall[wx % wall.length], light);
            }
        }
        const wire = Math.floor(g.rows * 0.38 + 1.6 * Math.sin(wx / 9));
        g.put(x, wire, '-', 0.38);
        if (wx % 5 === 0) g.put(x, wire + 1, '*', 0.8 + 0.2 * Math.sin(wx + t));
    }
    for (let dx = -14; dx <= 14; dx++) {
        for (let dy = 0; dy < 12; dy++) {
            const rain = noise(dx, dy - Math.floor(t * 11));
            const pane = dx % 14 === 0 ? '|' : dy % 11 === 0 ? '=' : rain > 0.86 ? '/' : ' ';
            g.put(at(0.13) + dx, f - 15 + dy, pane, 0.55);
        }
    }
    g.art(at(0.13) - 9, f - 11, [' .-. ', '(   )', ' \'-\' '], 0.95);
    g.art(at(0.13) - 9, f - 1, ['.----------------.', '||||||||||||||||||', '\'----------------\'']);
    const desk = at(0.3);
    g.art(desk - 16, f, ['________________________________', '|                   |__________|', '|                   |    o     |', '|                   |__________|', '|                              |']);
    g.art(desk - 15, f - 5, ['  /__\\ ', '   :\\  ', '  .:.\\ ', ' .::./ ', '...:|..', '  _|_  '], 0.9);
    g.art(desk + 10, f - 5, ['\\|/', 'vYv', '\\_/']);
    g.art(desk - 7, f - 12, ['+-------------+', '| [] ~~  *  []|', '|  ~~~  []  ~ |', '+-------------+']);
    const deck = at(0.53) + 8;
    // Fiddled with by the character at the listen stop beside it (the tinker doing), the record spins fast.
    const spin = s.trick?.id === 'tinker' && Math.abs(s.spot - 0.53) < 0.01 ? 24 : 6;
    g.art(deck, f, ['  ___________  ', ' |  ( ' + '|/-\\'[Math.floor(t * spin) % 4] + ' )  o | ', ' |===========| ', ' |  [_] [_]  | ', ' |___________| ']);
    for (const x of [deck - 5, deck + 16]) g.art(x, f, ['.--.', '|()|', '|  |', '|()|', '\'--\'']);
    g.art(deck + 2, f - 9, ['+---------+', '|  .-"-.  |', '| ( (@) ) |', '|  \'-.-\'  |', '+---------+']);
    const k = at(0.75);
    g.art(k - 22, f, [' ______ ', '|      |', '|    ==|', '|______|', '|      |', '|    ==|', '|      |', '|      |', '|______|']);
    g.art(k - 12, f, ['=========================', '|     |     |     |     |', '|   o |  o  |  o  | o   |', '|_____|_____|_____|_____|']);
    g.art(k + 6, f - 4, ['  _  ', ' (_)_', '|___|D']);
    g.art(k - 13, f - 10, [' ________________________ ', '|     |     |     |     |', '|   o |  o  |  o  | o   |', '|_____|_____|_____|_____|']);
    g.art(at(0.91) - 12, f, [' ______________________ ', '/|  .--.        .--.  |\\', '||__\'--\'________\'--\'__||', '|/%%%%%%%%%%%%%%%%%%%%\\|', ' ||                  || ']);
    g.art(at(0.91) + 14, f, [' ___ ', '/___\\', '  |  ', '  |  ', '  |  ', '  |  ', '  |  ', ' _|_ ']);
}

export function drawScene(g: Grid, scene: number, t: number, walk = t, pose?: Pose, trick: Doing | null = null) {
    const s = stage(g, scene, t, walk, pose, trick);
    g.data.fill(0);
    if (scene === 2) room(g, s);
    else {
        for (let x = 0; x < g.cols; x++) {
            const wx = x + Math.floor(s.cam * 0.12);
            const cloud = terrain((wx + t * 2) / 13, 9);
            for (let y = 0; y < g.horizon + 6; y++) {
                const n = noise(wx, y);
                const v = y / g.rows;
                if (n > 0.984) g.put(x, y, n > 0.997 ? '*' : '.', 0.63 + 0.26 * Math.sin(t * 2 + wx));
                else if (scene === 3 && v > 0.32 && v < 0.41 + cloud * 0.09) g.put(x, y, '|:.'[Math.floor(n * 3)], cloud * 0.53);
                else if (v > 0.4 && Math.abs(v - 0.49 + cloud * 0.06) < 0.023 && n < cloud) g.put(x, y, '~-='[Math.floor(n * 3)], 0.41);
                else if (n < v * 0.72) g.put(x, y, n < 0.1 ? '.' : ':', v * 0.6);
            }
        }
        landscape(g, s);
    }
    for (let y = 0; y < g.rows; y++) {
        const fade = y < g.rows * 0.36 ? 0.28 : Math.max(0.25, 1 - Math.max(0, y / g.rows - 0.8) * 5);
        if (fade === 1) continue;
        for (let x = 0; x < g.cols; x++) g.data[(y * g.cols + x) * 4 + 1] *= fade;
    }
    return s;
}
