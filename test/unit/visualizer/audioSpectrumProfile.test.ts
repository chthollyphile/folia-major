import { describe, expect, it } from 'vitest';
import { motionValue } from 'framer-motion';
import type { AudioBands } from '@/types';
import { createAudioSpectrumSampler } from '@/components/visualizer/audioSpectrumProfile';

// test/unit/visualizer/audioSpectrumProfile.test.ts
// 莫奈和比特共用的频谱取样：有原始频谱按频点取，没有就退回五个频段。

const bandsOf = (level: number, spectrum?: Uint8Array<ArrayBuffer>): AudioBands => ({
    bass: motionValue(level),
    lowMid: motionValue(level),
    mid: motionValue(level),
    vocal: motionValue(level),
    treble: motionValue(level),
    spectrum: motionValue(spectrum ?? new Uint8Array(0)),
});

describe('createAudioSpectrumSampler', () => {
    it('有原始频谱时按频点取：响的频谱比静的高，全静是 0', () => {
        const loud = createAudioSpectrumSampler(bandsOf(0, new Uint8Array(512).fill(230)));
        const silent = createAudioSpectrumSampler(bandsOf(255, new Uint8Array(512)));
        expect(loud(0.5)).toBeGreaterThan(0.3);
        expect(silent(0.5)).toBe(0);
    });

    it('没有原始频谱（HiFi 线路、暂停）时退回五个频段', () => {
        const sample = createAudioSpectrumSampler(bandsOf(200));
        const quiet = createAudioSpectrumSampler(bandsOf(20));
        expect(sample(0.5)).toBeGreaterThan(quiet(0.5));
        for (const at of [0, 0.25, 0.5, 0.75, 1]) {
            expect(sample(at)).toBeGreaterThanOrEqual(0);
            expect(sample(at)).toBeLessThanOrEqual(1);
        }
    });
});
