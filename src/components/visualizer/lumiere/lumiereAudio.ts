// Copyright (c) 2026 chthollyphile
import { normalizeAudioLevel } from '../../../utils/audioLevel';
import type { MotionValue } from 'framer-motion';
import type { AudioBands } from '../../../types';
import type { LumiereAudioFrame } from './lumiereKernel';

// src/components/visualizer/lumiere/lumiereAudio.ts
// folia 的音频 MotionValue → 绘光场景要的 audioAt 帧（bass / treble / power，0..1）。
//
// 平滑：原始频段值逐帧抖动，直接推光束亮度会闪。起音快（~60ms）、释放慢（~250ms），跟得上鼓点又不闪。
// 暂停时整帧归零（场景当作安静），不读呼吸值。

export interface LumiereAudioSources {
    audioPower: MotionValue<number>;
    audioBands: AudioBands;
}

export interface LumiereAudioSampler {
    /** 每帧调一次：读 MotionValue、归一化、平滑，结果写进 frame。 */
    sample: (nowMs: number, paused: boolean) => void;
    /** 最近一次 sample 的结果（同一个对象，场景的 audioAt 直接返回它）。 */
    readonly frame: LumiereAudioFrame;
    setSources: (sources: LumiereAudioSources) => void;
}

const ATTACK_SECONDS = 0.06;
const RELEASE_SECONDS = 0.25;

/** 一阶低通，起音与释放各自的时间常数；dt 秒。 */
export const smoothLumiereAudioValue = (current: number, target: number, dt: number) => {
    const tau = target > current ? ATTACK_SECONDS : RELEASE_SECONDS;
    const k = 1 - Math.exp(-Math.max(0, dt) / tau);
    return current + (target - current) * k;
};

export const createLumiereAudioSampler = (initial: LumiereAudioSources): LumiereAudioSampler => {
    let sources = initial;
    let lastMs = 0;
    const frame: LumiereAudioFrame = { bass: 0, treble: 0, power: 0 };

    return {
        frame,
        setSources: next => {
            sources = next;
        },
        sample: (nowMs, paused) => {
            const dt = lastMs > 0 ? Math.min(0.1, (nowMs - lastMs) / 1000) : 1;
            lastMs = nowMs;
            if (paused) {
                frame.bass = 0;
                frame.treble = 0;
                frame.power = 0;
                return;
            }
            const bass = normalizeAudioLevel(sources.audioBands.bass.get());
            const treble = normalizeAudioLevel(sources.audioBands.treble.get());
            const power = normalizeAudioLevel(sources.audioPower.get());
            frame.bass = smoothLumiereAudioValue(frame.bass, bass, dt);
            frame.treble = smoothLumiereAudioValue(frame.treble, treble, dt);
            frame.power = smoothLumiereAudioValue(frame.power, power, dt);
        },
    };
};
