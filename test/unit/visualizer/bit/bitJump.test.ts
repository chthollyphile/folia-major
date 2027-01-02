import { describe, expect, it } from 'vitest';
import { bitJumpAt, createBitBassJump, landingY } from '@/components/visualizer/bit/bitJump';
import { DEFAULT_BIT_TUNING } from '@/components/visualizer/bit/types';
import { liveBeatEffects, type BeatClockSettings } from '@/components/visualizer/beatClockTargets';
import { BEAT_EFFECT_IDS } from '@/services/beatFx/beatEffects';

// 冰道按听到的拍点走，拖动播放位置后不补跳经过的台阶。
const beats = [
    { t: 1, kind: 'beat' }, { t: 1.5, kind: 'downbeat' }, { t: 2.25, kind: 'beat' },
    { t: 4, kind: 'beat', rhythmic: false }, { t: 4.5, kind: 'beat' },
] as const;

describe('比特冰上跳跃', () => {
    it('两名小人都在变速拍点落到下一块冰台，重拍跳得更高', () => {
        const first = bitJumpAt(beats, 1.25, 1)!;
        const next = bitJumpAt(beats, 1.5, 1)!;
        expect(first.phase).toBe(0.5);
        expect(next.height).toBe(0);
        for (const offset of [0, 4]) {
            expect(landingY({ ...first, phase: 1 }, offset, 600)).toBe(landingY(next, offset, 600));
        }
        expect(bitJumpAt(beats, 1.875, 1)!.height).toBeGreaterThan(first.height);
        expect(bitJumpAt(beats, 1.25, 0.5)!.height).toBeLessThan(first.height);
        expect(bitJumpAt(beats, 1.25, 2)!.height).toBeGreaterThan(first.height);
    });

    it('前奏、长间隔、非节奏段、尾奏与零强度保持滑行', () => {
        for (const t of [0, 2.3, 4.1, 5]) expect(bitJumpAt(beats, t, 1)).toBeNull();
        expect(bitJumpAt(beats, 1.2, 0)).toBeNull();
    });

    it('无拍表跟随低音起音，持续低音不连跳，快进和倒带清除旧动作', () => {
        const sample = createBitBassJump();
        expect(sample(0, 10)).toBeNull();
        expect(sample(0.1, 120)?.height).toBe(0);
        expect(sample(0.25, 120)?.height).toBeCloseTo(0.85);
        expect(sample(0.45, 120)?.height).toBe(0);
        expect(sample(0.55, 180)?.step).toBe(1);
        expect(sample(3, 240)).toBeNull();
        expect(sample(0.1, 180)).toBeNull();
    });

    it('小人隐藏或停止推进时不请求拍表', () => {
        const settings: BeatClockSettings = { visualizerMode: 'bit', visualizerBackgroundMode: null, smartBeat: { mode: 'on', effects: {} } };
        expect(liveBeatEffects(settings).map(fx => fx.id)).toEqual([BEAT_EFFECT_IDS.bitSkaterJump]);
        expect(liveBeatEffects({ ...settings, bitTuning: { ...DEFAULT_BIT_TUNING, skaters: false } })).toEqual([]);
        expect(liveBeatEffects({ ...settings, bitTuning: { ...DEFAULT_BIT_TUNING, speed: 0 } })).toEqual([]);
    });
});
