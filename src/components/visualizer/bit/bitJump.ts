import { findNextBeatFxEvent, type BeatFxEvent } from '../../../services/beatFx/clock';
import type { BitPalette } from './bitPalette';

// 前排两人共用一条滚动冰道。拍点是落脚时刻，两个落脚点间沿抛物线飞行。
export interface BitJump {
    step: number;
    phase: number;
    height: number;
}

export const BIT_STEP = 0.15;
export const BIT_START = 0.26;

const jump = (step: number, phase: number, strength: number): BitJump => ({
    step, phase, height: 4 * phase * (1 - phase) * strength,
});

/** 直接按听到的时间定位，快进、倒带或掉帧都不用补跳。 */
export const bitJumpAt = (events: readonly BeatFxEvent[], time: number, strength: number): BitJump | null => {
    const next = findNextBeatFxEvent(events, time);
    if (next === 0 || next >= events.length || strength <= 0) return null;
    const from = events[next - 1];
    const to = events[next];
    if (from.rhythmic === false) return null;
    const gap = to.t - from.t;
    if (gap > 1.5 || gap <= 0) return null;
    const phase = (time - from.t) / gap;
    const lift = from.kind === 'downbeat' ? 1.32 : 1;
    return jump(next - 1, phase, lift * Math.sqrt(strength) * Math.min(1, gap / 0.4));
};

/** 没有拍表时每次低音起音跳一格。持续低音不连跳，跳完在台上等下一脚鼓。 */
export const createBitBassJump = () => {
    let previous = 0;
    let last = -Infinity;
    let start = -Infinity;
    let step = 0;
    return (time: number, bass: number, strength = 1): BitJump | null => {
        if (time < last || time - last > 0.3) {
            start = -Infinity;
            step = 0;
            previous = bass;
        }
        last = time;
        if (bass - previous > Math.max(16, previous * 0.16) && time - start >= 0.3) {
            if (Number.isFinite(start)) step++;
            start = time;
        }
        previous = bass;
        if (time - start > 1.5) return null;
        return jump(step, Math.min(1, (time - start) / 0.3), 0.85 * strength);
    };
};

const levels = [0, 1, 2, 1, 0, 0, 1, 2, 2, 1];
const level = (index: number) => levels[(index % levels.length + levels.length) % levels.length];
const floor = (index: number, h: number) => h * (0.875 - 0.013 * level(index));

export const landingY = (beat: BitJump, offset: number, h: number) => {
    const index = beat.step + offset;
    return floor(index, h) * (1 - beat.phase) + floor(index + 1, h) * beat.phase;
};

/** 高光沿冰台上缘移动，落地时冰刀两侧迸出像素冰屑。 */
export const drawBitPlatforms = (ctx: CanvasRenderingContext2D, w: number, h: number, beat: BitJump, palette: BitPalette) => {
    const unit = Math.max(1, Math.min(w, h) / 260);
    const half = Math.min(w * BIT_STEP * 0.39, unit * 22);
    ctx.save();
    for (let i = -2; i <= 6; i++) {
        const x = (BIT_START + (i - beat.phase) * BIT_STEP) * w;
        const y = floor(beat.step + i, h);
        const touch = i === 0 || i === 4;
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = 'rgba(2, 16, 12, 0.88)';
        ctx.fillRect(x - half, y, half * 2, unit * 3);
        ctx.fillStyle = palette.accent;
        ctx.fillRect(x - half + 2 * unit, y + unit * 3, 2 * half - 4 * unit, unit);
        ctx.fillRect(x - half, y, unit, unit * 3);
        ctx.fillRect(x + half - unit, y, unit, unit * 3);
        ctx.fillStyle = touch ? palette.core : palette.accent;
        ctx.fillRect(x - half, y, half * 2, unit);
        for (let j = -1; j <= 1; j++) ctx.fillRect(x + j * half * 0.55 - unit, y + 2 * unit, 2 * unit, unit);
        if (!touch || beat.phase >= 0.32) continue;
        const t = beat.phase / 0.32;
        ctx.globalAlpha = 1 - t;
        for (const side of [-1, 1]) {
            for (let k = 0; k < 3; k++) {
                const dx = unit * (5 + t * (6 + 4 * k));
                const dy = unit * ((10 + 6 * k) * t - 9 * t * t);
                ctx.fillRect(x + side * dx, y - dy, 1.5 * unit, 1.5 * unit);
            }
        }
    }
    ctx.restore();
};
