import type { MotionValue } from 'framer-motion';
import type { NebbiaGlassMotion } from './nebbiaDrops';
import { NebbiaDrumBumps } from './nebbiaDrumBumps';
import { getDrumHits } from '../../../services/analysis/drumHits';
import { getVocalEnvelope, type VocalEnvelope } from '../../../services/analysis/vocalEnvelope';
import { BEAT_EFFECT_IDS, beatEffectPartId } from '../../../services/beatFx/beatEffects';
import { beatFxFor } from '../preview/beatFxFor';

// src/components/visualizer/nebbia/nebbiaDrizzleRide.ts
// 智能动感模式「疏雨轻车」每帧读的那一份（从 createNebbiaRuntime.ts 拆出）：开着时车跟底鼓颠、雨跟人声轨，
// 雨点、颠簸各一条强度；关着时两样都按 1，雨走频段、车随机颠。

const DRIZZLE_RIDE = BEAT_EFFECT_IDS.nebbiaDrizzleRide;
const DRIZZLE_RIDE_RAIN = beatEffectPartId(DRIZZLE_RIDE, 'rain');
const DRIZZLE_RIDE_BUMP = beatEffectPartId(DRIZZLE_RIDE, 'bump');

export class NebbiaDrizzleRide {
    private readonly drumBumps = new NebbiaDrumBumps();
    /** 雨点正在跟的人声轨包络，没有时 null、退回频段。 */
    env: VocalEnvelope | null = null;
    /** 雨点强度：乘小雨点密度和大雨点大小。 */
    rain = 1;

    /**
     * 开一帧的玻璃运动并读这一帧的效果：这首有鼓点就由底鼓颠（没鼓、没分析完的照旧随机颠），强度乘颠簸幅度
     * `bump`；`env`、`rain` 随后读。`bumps` 为 false（水族箱里车不颠）时只读雨点那份。
     */
    step(motion: NebbiaGlassMotion, now: number, currentTime: MotionValue<number>, frozen: boolean, bump: number, bumps = true) {
        const fx = beatFxFor(currentTime, DRIZZLE_RIDE);
        const on = fx.isBeatEffectPlaying(DRIZZLE_RIDE);
        const key = on ? fx.getBeatFxHeard().key : null;
        const drums = on && bumps ? (fx.preview ? fx.preview.drums : getDrumHits(key)) : null;
        motion.beginFrame(now, frozen, bumps && !drums);
        if (drums) {
            const jolt = this.drumBumps.step(drums, key, currentTime.get(), fx.preview?.duration);
            const strength = fx.getBeatEffectStrength(DRIZZLE_RIDE_BUMP);
            if (!frozen && jolt > 0 && strength > 0 && bump > 0) motion.trigger(now, jolt * strength);
        } else {
            this.drumBumps.reset();
        }
        // 拉到 0 就是没有雨（还没分析完、走频段时也一样）
        this.rain = on ? fx.getBeatEffectStrength(DRIZZLE_RIDE_RAIN) : 1;
        this.env = on ? (fx.preview ? fx.preview.vocals : getVocalEnvelope(key)) : null;
    }
}
