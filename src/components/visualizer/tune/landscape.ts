import { type Grid, noise, terrain } from './grid';
import { hillGround, type Stage } from './stage';

// The outdoor scenes (flight, hills, snow) as characters: sun or moon, ridges, ground, trees and a campsite.
// Distances in character rows account for the terminal's 1:2 cell aspect.
function halo(g: Grid, t: number) {
    const r = Math.min(g.cols * 0.21, g.rows * 0.174);
    for (let y = Math.floor(g.horizon - 1.2 * r); y < g.horizon + r; y++) {
        for (let x = 0; x < g.cols; x++) {
            const dx = (x - g.cols / 2) / (2 * r);
            const d = Math.hypot(dx, (y - g.horizon) / r);
            const k = dx < 0 ? x + y : x - y;
            if (d < 0.58) g.put(x, y, noise(x + Math.floor(t * 2), y) > 0.93 ? '~' : ' ', 0.24);
            else if (d < 1 && Math.abs(dx) < 0.8) g.put(x, y, noise(x, y) > 0.97 ? '^' : 'V', 0.85 - 0.4 * d);
            else if (d < 1.16 && k % (d < 1 ? 3 : 4) === 0) g.put(x, y, dx < 0 ? '/' : '\\', 0.44);
        }
    }
    for (let i = 0; i < 6; i++) {
        const x = Math.floor((noise(i, 22) * g.cols + t * (1.5 + i * 0.6)) % (g.cols + 18));
        g.art(x - 18, Math.floor(g.horizon - r * (0.62 + i * 0.06)), ['-'.repeat(5 + Math.floor(noise(i, 21) * 13))], 0.84);
    }
}

function tree(g: Grid, x: number, base: number, size: number, pine: boolean) {
    if (x < -size || x > g.cols + size) return;
    for (let i = 0; i < size; i++) {
        const w = Math.floor(pine ? i * 0.66 - (i % 3) * 0.4 : size * 0.65 * Math.sin(Math.PI * i / size));
        for (let dx = -w; dx <= w; dx++) {
            const n = noise(dx, i);
            if (n > 0.1) g.put(x + dx, base - size + i - 2, pine ? '/\\A^'[Math.floor(n * 4)] : '%@#x'[Math.floor(n * 4)], 0.65 - i / size * 0.43);
        }
        if (i < size / 2) g.put(x, base - i, '|', 0.43);
    }
}

function camp(g: Grid, s: Stage) {
    const cabin = Math.floor(s.world * 0.7) - s.cam + 6;
    g.art(cabin - 9, g.floor, [
        '        /\\____||___', '       /%%\\%%%%%%%%\\', '      /%%%%\\%%%%%%%%\\',
        '     /______\\________\\', '     | .--. | []  [] |', '     | | o| |        |', '_____|_|__|_|________|',
    ]);
    for (let i = 0; i < 7; i++) g.put(cabin + 5 + Math.round(Math.sin(s.t + i)), g.floor - 7 - i, '~', 0.6 - i / 14);
    const fire = Math.floor(s.world * 0.32) - s.cam + 18;
    g.art(fire - 4, g.floor, ['  ( ( )', ' ( ^ ) )', '  )(( (', '==XXXXX=='], 0.92);
    for (let k = 0; k < 17; k++) {
        const h = (s.t * 4 + noise(k, 1) * 10) % 10;
        g.put(fire + Math.round(Math.sin(h + k) * 2), g.floor - 1 - Math.floor(h), h > 4 ? '*' : '^', 1 - h / 10);
    }
    for (let i = 0; i < g.cols; i++) {
        const y = Math.floor((noise(i, 21) * g.rows + s.t * (2 + i % 4)) % g.rows);
        if (y > g.rows * 0.36) g.put(Math.floor((i + 4 * Math.sin(i + s.t)) % g.cols), y, i % 4 ? '.' : '*', 0.83);
    }
}

export function landscape(g: Grid, s: Stage) {
    const { scene, t, cam, world } = s;
    const flight = scene === 0;
    const snow = scene === 3;
    const scroll = flight ? t * g.cols * 0.04 : cam;
    if (flight) halo(g, t);
    else g.art(Math.floor(g.cols * 0.79 - cam * 0.08), Math.floor(g.rows * 0.44), [' ,--.', '/@@( ', '|@@( ', ' \\@@) ', '  -- '], 0.92);

    for (let x = 0; x < g.cols; x++) {
        const wx = x + Math.floor(scroll);
        const far = x + Math.floor(scroll * 0.35);
        const ground = scene === 1 ? hillGround(g, wx) : g.floor;
        const ridge = Math.floor(g.horizon + g.rows * (flight ? 0.07 : 0.02)
            - g.rows * ((snow ? 0.16 : 0.08) * terrain(far / 26, 1) + 0.035 * terrain(far / 7, 2)));
        const near = Math.floor(g.horizon + g.rows * (0.13 - terrain((x + scroll * 0.65) / 18, 3) * 0.06));
        for (let y = ridge; y < g.rows; y++) {
            const n = noise(y >= near ? wx : far, y);
            if (y < near) {
                g.put(x, y, y === ridge ? '^' : 'xXo=#%/\\|'[Math.floor(n * 9)], (snow && y - ridge < 3 ? 0.78 : 0.46) - (y - ridge) * 0.017);
            } else if (y < ground || flight) {
                g.put(x, y, y === near ? 'A' : ' /\\|,  #'[Math.floor(n * 7)], 0.27 + n * 0.22);
            } else {
                const glow = snow ? 0.5 * Math.exp(-Math.hypot(wx - world * 0.32 - 18, 2 * (y - ground)) / 16) : 0;
                g.put(x, y, y === ground ? '_' : '  .,:~'[Math.floor(n * 6)], 0.22 + glow + n * 0.25);
            }
        }
        if (scene === 1 && wx % 7 === 0) g.art(x, ground, ['|------', '|      '], 0.55);
    }
    if (flight) return;
    for (const p of [0.04, 0.09, 0.23, 0.44, 0.61, 0.79, 0.95]) {
        const x = Math.floor(p * world);
        tree(g, x - cam, snow ? g.floor : hillGround(g, x), Math.floor(g.rows * (0.15 + noise(x, 4) * 0.11)), snow);
    }
    if (snow) camp(g, s);
    else {
        const x = Math.floor(world * 0.52) + 9;
        g.art(x - cam, hillGround(g, x), [' _ ', '(o)', ' | ', ' | ', ' | ', ' | ', ' | ', '_|_'], 0.94);
    }
}
