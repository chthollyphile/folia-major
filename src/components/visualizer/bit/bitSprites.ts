import { createVisualizerRng } from '../visualizerSeedHash';
import { BIT_START, BIT_STEP, drawBitPlatforms, landingY, type BitJump } from './bitJump';
import type { BitPalette } from './bitPalette';
import { BIT_SKATE_THRESHOLD } from './types';

// src/components/visualizer/bit/bitSprites.ts
// 比特「码城」前景的 2D 像素层：一队 8bit 滑冰小人在地面上走 S 形、身后留冰刀轨迹、蹬冰时踢出火花，
// 还有从右上往左下飘的空气微尘。画在 WebGL 场景上面、终端下面；坐标都按画布宽高归一。
// 暂停时小人停下站着，最前面那个头上冒 Zzz。

// 16×19 的像素帧，朝右上；'.' 空、'O' 发光描边、'F' 半透明填充、'E' 眼睛 / 冰刀高光、'D' 衣服细节、'S' 飘带
const SKATER_FRAMES = {
    strideA: [
        '.....OOOOOOOOOO.', '....OFFFFFFFFFFO', '....OFFFFFFFFFFO', '....OFFFFEEFFEEO', '....OFFFFEEFFEEO',
        '....OFFFFFFFFFFO', '....OFFFFFFFFFFO', '.....OOOOOOOOOO.', '.SSS..OFFFFO....', 'SS...OODDDDOO...',
        '....OF.OFFFFOO..', '...OO..ODFFO.OO.', '.......OFFFFO...', '......OODDDDO...', '.....OO....OO...',
        '....OO......OO..', '...OO........OO.', '..EEE.......EEEE', '................',
    ],
    strideB: [
        '................', '.....OOOOOOOOOO.', '....OFFFFFFFFFFO', '....OFFFFFFFFFFO', '....OFFFFEEFFEEO',
        '....OFFFFEEFFEEO', '....OFFFFFFFFFFO', '....OFFFFFFFFFFO', 'SS...OOOOOOOOOO.', '.SSS..OFFFFO....',
        '.....OODDDDOOO..', '....OF.OFFFFOFO.', '....OO.ODFFDO.OO', '.......OODDDO...', '......OO..OO....',
        '.....OO....OO...', '....OO......OO..', '...EEEE....EEE..', '................',
    ],
    jump: [
        '.....OOOOOOOOOO.', '....OFFFFFFFFFFO', '....OFFFFFFFFFFO', '....OFFFFEEFFEEO', '....OFFFFEEFFEEO',
        '....OFFFFFFFFFFO', '....OFFFFFFFFFFO', '.....OOOOOOOOOO.', 'SSS..OOFFFFOO..O', '...SOODDDDDDOOO.',
        '..OO..OFFFFO....', '.O....ODFFDO....', '......OFFFFOO...', '.....OODDDDOOO..', '....OO....OO.O..',
        '...EEE....O.EEE.', '.........EEE....', '................', '................',
    ],
    idle: [
        '...OOOOOOOOOO...', '..OFFFFFFFFFFO..', '..OFFFFFFFFFFO..', '..OFFFFEEFFEEO..', '..OFFFFEEFFEEO..',
        '..OFFFFFFFFFFO..', '..OFFFFFFFFFFO..', '...OOOOOOOOOO...', '..SS.OFFFFO.....', '.S..OODDDDOO....',
        '...OF.OFFFFO.FO.', '...OO.ODFFDO.OO.', '......OFFFFO....', '......OODDDO....', '......OO..OO....',
        '......OO..OO....', '......OO..OO....', '.....EEE..EEE...', '................',
    ],
};

interface Skater {
    baseX: number;
    baseY: number;
    scale: number;
    carveAmpX: number;
    carveAmpY: number;
    carveFreq: number;
    phase: number;
    trail: Array<{ x: number; y: number; age: number }>;
}

interface Spark {
    x: number;
    y: number;
    vx: number;
    vy: number;
    life: number;
    decay: number;
    size: number;
}

interface Mote {
    x: number;
    y: number;
    z: number;
    size: number;
    alpha: number;
    phase: number;
}

// 散在整片地面上；左边的小人在歌词块下方（y > 0.70）。离地平线（y ≈ 0.575）越远越大，透视一致。
const mkSkater = (baseX: number, baseY: number, scale: number, carveFreq: number, phase: number): Skater => ({
    baseX,
    baseY,
    scale,
    carveAmpX: 0.012 + scale * 0.016,
    carveAmpY: 0.006 + scale * 0.008,
    carveFreq,
    phase,
    trail: [],
});

export interface BitSpriteLayer {
    skaters: Skater[];
    sparks: Spark[];
    motes: Mote[];
    rand: () => number;
}

export const createBitSpriteLayer = (seed: string | number): BitSpriteLayer => {
    const rand = createVisualizerRng(`bit-sprites:${seed}`);
    const between = (a: number, b: number) => a + rand() * (b - a);
    return {
        skaters: [
            mkSkater(0.58, 0.69, 0.41, 1.05, 0.5),
            mkSkater(0.86, 0.68, 0.38, 1.15, 3.4),
            mkSkater(0.42, 0.745, 0.6, 0.92, 2.1),
            mkSkater(0.72, 0.78, 0.74, 1.02, 4.1),
            mkSkater(0.12, 0.8, 0.81, 0.85, 1.3),
            mkSkater(BIT_START, 0.875, 1.04, 0.96, 2.6),
            mkSkater(BIT_START + 4 * BIT_STEP, 0.875, 1.06, 0.88, 0.0), // 主角：暂停时冒 Zzz
        ],
        sparks: [],
        motes: Array.from({ length: 26 }, () => ({
            x: rand(),
            y: rand(),
            z: between(0.4, 1.0),
            size: between(1.4, 3.6),
            alpha: between(0.14, 0.46),
            phase: between(0, Math.PI * 2),
        })),
        rand,
    };
};

const spawnSpark = (layer: BitSpriteLayer, x: number, y: number, scale: number, speedBoost: number) => {
    if (layer.sparks.length > 140) return;
    const r = layer.rand;
    layer.sparks.push({
        x,
        y,
        vx: (-0.18 - r() * 0.14) * speedBoost,
        vy: (0.07 + r() * 0.06) * speedBoost - r() * 0.03,
        life: 1.0,
        decay: 1.6 + r() * 1.4,
        size: Math.max(1.8, (2.2 + r() * 2.2) * scale),
    });
};

/** 画一个像素小人：脚下的接地光与倒影、身后的磷光晕，再逐像素画身体。 */
const drawSkaterSprite = (
    ctx: CanvasRenderingContext2D,
    grid: string[],
    cx: number,
    footY: number,
    groundY: number,
    pxSize: number,
    palette: BitPalette,
    alpha: number,
    blink: boolean,
    bloom: number,
) => {
    const [r, g, b] = palette.rgb;
    const rows = grid.length;
    const cols = grid[0].length;
    const w = cols * pxSize;
    const h = rows * pxSize;
    const x0 = Math.round(cx - w * 0.5);
    const y0 = Math.round(footY - h);

    const reflGrad = ctx.createRadialGradient(cx, groundY + pxSize * 0.6, pxSize * 0.4, cx, groundY + pxSize * 1.1, w * 0.9);
    reflGrad.addColorStop(0, `rgba(${r},${g},${b},${(0.4 * alpha).toFixed(3)})`);
    reflGrad.addColorStop(0.55, `rgba(${r},${g},${b},${(0.12 * alpha).toFixed(3)})`);
    reflGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = reflGrad;
    ctx.beginPath();
    ctx.ellipse(cx, groundY + pxSize * 0.7, w * 0.85, pxSize * 2.4, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.globalAlpha = 0.2 * alpha * Math.max(0, 1 - (groundY - footY) / h);
    for (let row = rows - 2; row >= rows - 7; row -= 1) {
        const line = grid[row];
        const ry = groundY + (rows - 1 - row) * pxSize * 0.62;
        for (let col = 0; col < cols; col += 1) {
            const ch = line[col];
            if (ch === '.') continue;
            ctx.fillStyle = ch === 'E' ? palette.core : palette.accent;
            ctx.fillRect(x0 + col * pxSize, ry, pxSize, pxSize * 0.72);
        }
    }
    ctx.restore();

    const aura = ctx.createRadialGradient(cx, footY - h * 0.52, pxSize, cx, footY - h * 0.52, h * 0.82);
    aura.addColorStop(0, `rgba(${r},${g},${b},${(0.28 * alpha * bloom).toFixed(3)})`);
    aura.addColorStop(0.55, `rgba(${r},${g},${b},${(0.08 * alpha * bloom).toFixed(3)})`);
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.fillRect(cx - h, footY - h * 1.35, h * 2, h * 1.55);

    ctx.save();
    ctx.globalAlpha = alpha;
    for (let row = 0; row < rows; row += 1) {
        const line = grid[row];
        const py = y0 + row * pxSize;
        for (let col = 0; col < cols; col += 1) {
            const ch = line[col];
            if (ch === '.') continue;
            if (ch === 'O') ctx.fillStyle = palette.accent;
            else if (ch === 'F') ctx.fillStyle = `rgba(${r},${g},${b},0.26)`;
            else if (ch === 'D') ctx.fillStyle = `rgba(${r},${g},${b},0.55)`;
            else if (ch === 'S') ctx.fillStyle = 'rgba(220,255,235,0.85)';
            else ctx.fillStyle = row <= 6 && blink ? `rgba(${r},${g},${b},0.35)` : palette.core;
            ctx.fillRect(x0 + col * pxSize, py, Math.ceil(pxSize), Math.ceil(pxSize));
        }
    }
    ctx.restore();
    return { y0 };
};

export interface BitSpriteFrame {
    /** 场景时间（秒），暂停时不走。 */
    time: number;
    dt: number;
    /** 在往前滑（播放中且不是静态模式）。 */
    moving: boolean;
    /** 推进速度倍数（tuning 的 speed，1 是原型的巡航速度）。 */
    speed: number;
    /** 画不画滑冰小人（关掉时火花也没有，只剩微尘）。 */
    skaters: boolean;
    hop: BitJump | null;
    palette: BitPalette;
    bloom: number;
    /** 画 Zzz 用的字体栈。 */
    monoFontStack: string;
}

/** 推进并画一帧前景像素层。W / H 是画布像素尺寸。 */
export const drawBitSprites = (ctx: CanvasRenderingContext2D, W: number, H: number, layer: BitSpriteLayer, frame: BitSpriteFrame) => {
    const { time, dt, moving, palette } = frame;
    const [r, g, b] = palette.rgb;
    ctx.clearRect(0, 0, W, H);
    const minDim = Math.min(W, H);
    const speedNorm = moving ? frame.speed : 0;
    // 速度拉到接近 0 时小人站着不蹬（原型里推进 < 0.2 就停）
    const cruising = moving && frame.speed > BIT_SKATE_THRESHOLD;
    // 地面流动方向（屏幕上从右上往左下）
    const flowVx = -0.22 * speedNorm;
    const flowVy = 0.095 * speedNorm;
    const lineScale = W / 1400;

    if (!frame.skaters) {
        layer.sparks.length = 0;
        for (const skater of layer.skaters) skater.trail.length = 0;
    }
    const hop = cruising && frame.skaters ? frame.hop : null;
    if (hop) drawBitPlatforms(ctx, W, H, hop, palette);
    (frame.skaters ? layer.skaters : []).forEach((p, i) => {
        const jumping = i >= layer.skaters.length - 2 ? hop : null;
        if (jumping) p.trail.length = 0;
        const carveT = time * p.carveFreq + p.phase;
        const carve = cruising && !jumping ? 1 : 0;
        const nx = p.baseX + Math.sin(carveT) * p.carveAmpX * carve;
        const ny = p.baseY + Math.sin(carveT * 2.0) * p.carveAmpY * 0.5 * carve;

        for (let k = p.trail.length - 1; k >= 0; k -= 1) {
            const pt = p.trail[k];
            pt.x += flowVx * dt * (0.55 + p.scale * 0.55);
            pt.y += flowVy * dt * (0.55 + p.scale * 0.55);
            pt.age += dt;
            if (pt.age > 1.25) p.trail.splice(k, 1);
        }
        if (cruising && !jumping && dt > 0) {
            p.trail.push({ x: nx, y: ny, age: 0 });
            // 每次 S 弯蹬冰的顶点踢出一点火花
            if (Math.abs(Math.cos(carveT)) < 0.16 && layer.rand() < 0.35) {
                spawnSpark(layer, nx - 0.008 * p.scale, ny, p.scale * 0.85, speedNorm);
            }
        }

        // 双冰刀在地面上划出的 S 形轨迹
        if (p.trail.length > 1) {
            const bladeSep = 4.5 * p.scale * lineScale;
            for (let k = 1; k < p.trail.length; k += 1) {
                const a = p.trail[k - 1];
                const c = p.trail[k];
                const fade = Math.max(0, 1.0 - c.age / 1.25);
                const alpha = fade * fade * (0.32 + p.scale * 0.26);
                ctx.strokeStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
                ctx.lineWidth = Math.max(1.2, 2.4 * p.scale * lineScale * fade);
                ctx.beginPath();
                ctx.moveTo(a.x * W - bladeSep, a.y * H - bladeSep * 0.3);
                ctx.lineTo(c.x * W - bladeSep, c.y * H - bladeSep * 0.3);
                ctx.moveTo(a.x * W + bladeSep, a.y * H + bladeSep * 0.3);
                ctx.lineTo(c.x * W + bladeSep, c.y * H + bladeSep * 0.3);
                ctx.stroke();
            }
        }

        const grid = jumping && jumping.height > 0.12 ? SKATER_FRAMES.jump : !cruising ? SKATER_FRAMES.idle : Math.sin(carveT) >= 0 ? SKATER_FRAMES.strideA : SKATER_FRAMES.strideB;
        const blinkClock = time * 0.9 + p.phase * 3;
        const blink = Math.floor(blinkClock) % 7 === 0 && blinkClock % 1 < 0.14;
        const pxSize = Math.max(2.2, (minDim / 220) * p.scale);
        const cx = nx * W;
        const groundY = jumping ? landingY(jumping, i === layer.skaters.length - 1 ? 4 : 0, H) : ny * H;
        const footY = groundY - (jumping?.height ?? 0) * minDim * 0.078;
        const depthAlpha = Math.min(1, 0.56 + p.scale * 0.45);
        const box = drawSkaterSprite(ctx, grid, cx, footY, groundY, pxSize, palette, depthAlpha, blink, frame.bloom);

        if (!moving && i === layer.skaters.length - 1) {
            const fontPx = Math.max(11, Math.round(14 * p.scale * lineScale));
            const by = box.y0 - 12 * lineScale - Math.sin(time * 2) * 5;
            ctx.save();
            ctx.globalAlpha = 0.72;
            ctx.font = `700 ${fontPx}px ${frame.monoFontStack}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            const tw = ctx.measureText('Zzz').width + 14;
            const th = fontPx + 10;
            ctx.fillStyle = 'rgba(2, 16, 12, 0.88)';
            ctx.fillRect(cx - tw * 0.5, by - th * 0.5, tw, th);
            ctx.strokeStyle = palette.accent;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(cx - tw * 0.5, by - th * 0.5, tw, th);
            ctx.fillStyle = palette.core;
            ctx.fillText('Zzz', cx, by + 1);
            ctx.restore();
        }
    });

    for (let i = layer.sparks.length - 1; i >= 0; i -= 1) {
        const sp = layer.sparks[i];
        if (moving) {
            sp.x += sp.vx * dt;
            sp.y += sp.vy * dt;
            sp.vy += 0.12 * dt;
            sp.life -= sp.decay * dt;
        }
        if (sp.life <= 0) {
            layer.sparks.splice(i, 1);
            continue;
        }
        const sz = sp.size * lineScale;
        ctx.fillStyle = sp.life > 0.55 ? `rgba(236,255,242,${sp.life.toFixed(2)})` : `rgba(${r},${g},${b},${sp.life.toFixed(2)})`;
        ctx.fillRect(sp.x * W, sp.y * H, sz, sz);
    }

    // 空气微尘：从右上往左下飘，出画后从右边或上边重新进来
    const drift = moving ? 0.066 * frame.speed : 0;
    for (const m of layer.motes) {
        if (moving) {
            m.x -= drift * m.z * dt * 1.4;
            m.y += drift * m.z * dt * 0.65;
            if (m.x < -0.05 || m.y > 1.05) {
                if (layer.rand() < 0.65) {
                    m.x = 1.04;
                    m.y = -0.05 + layer.rand() * 0.9;
                } else {
                    m.x = 0.15 + layer.rand() * 0.9;
                    m.y = -0.04;
                }
            }
        }
        const tw = 0.55 + 0.45 * Math.sin(time * 2.2 + m.phase);
        const px = m.x * W;
        const py = m.y * H;
        const sz = m.size * m.z * lineScale;
        ctx.fillStyle = `rgba(${r},${g},${b},${(m.alpha * tw * 0.28).toFixed(3)})`;
        ctx.fillRect(px - sz * 1.5, py - sz * 1.5, sz * 4.0, sz * 4.0);
        ctx.fillStyle = `rgba(232,255,240,${(m.alpha * tw).toFixed(3)})`;
        ctx.fillRect(px, py, Math.max(1.5, sz), Math.max(1.5, sz));
    }
};
