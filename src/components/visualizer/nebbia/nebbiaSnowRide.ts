import type { MotionValue } from 'framer-motion';
import { getDrumHits } from '../../../services/analysis/drumHits';
import { getVocalEnvelope, type VocalEnvelope } from '../../../services/analysis/vocalEnvelope';
import { BEAT_EFFECT_IDS, beatEffectPartId } from '../../../services/beatFx/beatEffects';
import { beatFxFor } from '../preview/beatFxFor';
import type { NebbiaGlassMotion } from './nebbiaDrops';
import { NebbiaDrumBumps } from './nebbiaDrumBumps';
import { vocalEnvelopeEnergy } from './nebbiaHits';

// src/components/visualizer/nebbia/nebbiaSnowRide.ts
// 雪夜街道的「风雪行车」每帧读的那一份，照疏雨轻车（nebbiaDrizzleRide.ts）做：车跟底鼓颠，落雪跟人声。
// 颠簸和落雪各一条强度，关掉效果时两样都按 1（窗外的雪照常下、车照旧随机颠）。

const SNOW_RIDE = BEAT_EFFECT_IDS.nebbiaSnowRide;
const SNOW_RIDE_SNOW = beatEffectPartId(SNOW_RIDE, 'snow');
const SNOW_RIDE_BUMP = beatEffectPartId(SNOW_RIDE, 'bump');

export class NebbiaSnowRide {
    private readonly drumBumps = new NebbiaDrumBumps();
    /** 落雪正在跟的人声轨包络，没有时 null、退回固定强度。 */
    env: VocalEnvelope | null = null;
    /** 落雪强度。 */
    snow = 1;

    /** 开一帧的玻璃运动并读这一帧的效果：底鼓颠车、人声包络留着给 strengthAt 用。 */
    step(motion: NebbiaGlassMotion, now: number, currentTime: MotionValue<number>, frozen: boolean, bump: number) {
        const fx = beatFxFor(currentTime, SNOW_RIDE);
        const on = fx.isBeatEffectPlaying(SNOW_RIDE);
        const key = on ? fx.getBeatFxHeard().key : null;
        const drums = on ? (fx.preview ? fx.preview.drums : getDrumHits(key)) : null;
        motion.beginFrame(now, frozen, !drums);
        if (drums) {
            const jolt = this.drumBumps.step(drums, key, currentTime.get(), fx.preview?.duration);
            const strength = fx.getBeatEffectStrength(SNOW_RIDE_BUMP);
            if (!frozen && jolt > 0 && strength > 0 && bump > 0) motion.trigger(now, jolt * strength);
        } else {
            this.drumBumps.reset();
        }
        this.snow = on ? fx.getBeatEffectStrength(SNOW_RIDE_SNOW) : 1;
        this.env = on ? (fx.preview ? fx.preview.vocals : getVocalEnvelope(key)) : null;
    }

    /** 这一帧的落雪倍数：唱得越响雪越密；没开效果、歌没分析完都按 1。 */
    strengthAt(T: number): number {
        const env = this.env;
        if (!env) return this.snow;
        const i = Math.round(T * env.fps);
        // 包络只从切进来的位置往后有：那段之前没有可跟的人声，落雪按原样
        if (i < 0 || i >= env.db.length) return this.snow;
        return this.snow * (0.7 + 0.6 * vocalEnvelopeEnergy(env)[i]);
    }
}
