import { normalizeAudioLevel } from '../../utils/audioLevel';
import type { AudioBands } from '../../types';

// src/components/visualizer/audioSpectrumProfile.ts
// 把播放器分析器的频谱（audioBands.spectrum 的 FFT 原始频点，没有时退回五个频段）取样成 0–1 的一条频响曲线。
// 莫奈底部的频谱条、比特 HUD 的频谱格共用这一份：低频按对数展开、减掉底噪、压平安静时的嗡嗡声。

const MIN_RAW_SPECTRUM_BIN = 6;

const buildSpectrumAnchors = (bands: number[]) => {
    const [bass, lowMid, mid, vocal, treble] = bands;
    return [
        bass * 1.08,
        bass * 0.96,
        bass * 0.74 + lowMid * 0.26,
        lowMid,
        lowMid * 0.58 + mid * 0.42,
        mid,
        mid * 0.42 + vocal * 0.58,
        vocal,
        vocal * 0.48 + treble * 0.52,
        treble,
        treble * 0.82,
    ].map(value => Math.max(0, Math.min(1, value)));
};

const sampleSpectrumProfile = (anchors: number[], normalizedIndex: number) => {
    const clampedIndex = Math.max(0, Math.min(1, normalizedIndex));
    const logIndex = Math.log10(1 + clampedIndex * 9);
    const scaledIndex = logIndex * (anchors.length - 1);
    const lowerIndex = Math.floor(scaledIndex);
    const upperIndex = Math.min(lowerIndex + 1, anchors.length - 1);
    const interpolation = scaledIndex - lowerIndex;
    const lowerValue = anchors[lowerIndex] ?? 0;
    const upperValue = anchors[upperIndex] ?? lowerValue;
    const interpolated = lowerValue + (upperValue - lowerValue) * interpolation;

    // Add a fuller contour so the profile reads like a continuous response curve.
    const contour =
        0.92 +
        Math.sin(clampedIndex * Math.PI * 3.4 - Math.PI * 0.3) * 0.08 +
        Math.sin(clampedIndex * Math.PI * 9.2 + Math.PI * 0.2) * 0.035;
    return Math.max(0, Math.min(1, interpolated * contour));
};

const sampleRawSpectrumProfile = (rawSpectrum: Uint8Array, normalizedIndex: number) => {
    if (rawSpectrum.length <= MIN_RAW_SPECTRUM_BIN) {
        return 0;
    }

    const clampedIndex = Math.max(0, Math.min(1, normalizedIndex));
    const usableBinCount = Math.max(1, rawSpectrum.length - MIN_RAW_SPECTRUM_BIN);
    const mappedIndex = Math.expm1(clampedIndex * Math.log(usableBinCount + 1));
    const centerIndex = MIN_RAW_SPECTRUM_BIN + mappedIndex;
    const edgeSoftness = 1 - Math.abs(clampedIndex - 0.5) * 2;
    const windowRadius = Math.max(1, Math.round(5 - edgeSoftness * 3));
    const start = Math.max(MIN_RAW_SPECTRUM_BIN, Math.floor(centerIndex - windowRadius));
    const end = Math.min(rawSpectrum.length - 1, Math.ceil(centerIndex + windowRadius));

    let weightedSum = 0;
    let weightTotal = 0;
    for (let index = start; index <= end; index += 1) {
        const distance = Math.abs(index - centerIndex);
        const weight = Math.max(0.1, 1 - distance / (windowRadius + 1));
        weightedSum += rawSpectrum[index] * weight;
        weightTotal += weight;
    }

    const averaged = weightTotal > 0 ? weightedSum / weightTotal : 0;

    // Dynamic noise floor based on frequency (higher noise subtraction for lower frequencies)
    const noiseFloor = 16 + (1 - clampedIndex) * 12;
    const normalized = Math.max(0, Math.min(1, (averaged - noiseFloor) / (255 - noiseFloor)));

    // Power compression to suppress quiet/humming baseline and increase visual peaks (contrast)
    const power = 1.8 + (1 - clampedIndex) * 0.4;
    const processed = Math.pow(normalized, power);

    const lowFrequencyCompensation = 0.52 + clampedIndex * 0.62;
    const presenceLift = 0.92 + Math.sqrt(clampedIndex) * 0.14;
    return Math.max(0, Math.min(1, processed * lowFrequencyCompensation * presenceLift));
};

/**
 * 这一刻的取样器：有原始频谱就按频点取，没有（HiFi 线路没有分析器、暂停时）退回五个频段拼的曲线。
 * 参数是 0–1 的位置（0 低频、1 高频），返回 0–1。
 */
export const createAudioSpectrumSampler = (audioBands: AudioBands) => {
    const rawSpectrum = audioBands.spectrum?.get() ?? new Uint8Array(0);
    if (rawSpectrum.length > MIN_RAW_SPECTRUM_BIN) {
        return (normalizedIndex: number) => sampleRawSpectrumProfile(rawSpectrum, normalizedIndex);
    }
    const anchors = buildSpectrumAnchors([
        normalizeAudioLevel(audioBands.bass.get()),
        normalizeAudioLevel(audioBands.lowMid.get()),
        normalizeAudioLevel(audioBands.mid.get()),
        normalizeAudioLevel(audioBands.vocal.get()),
        normalizeAudioLevel(audioBands.treble.get()),
    ]);
    return (normalizedIndex: number) => sampleSpectrumProfile(anchors, normalizedIndex);
};
