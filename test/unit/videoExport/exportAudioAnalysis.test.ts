import { describe, expect, it } from 'vitest';
import { audioFrameIndex, audioSpectrumForFrame, decodeAudioAnalysis } from '../../../src/mods/export/exportAudioAnalysis';
import type { VideoExportAudioAnalysis } from '../../../src/types/videoExport';

// test/unit/videoExport/exportAudioAnalysis.test.ts

const encodeFloats = (values: number[]) => Buffer.from(new Float32Array(values).buffer).toString('base64');

const payload = (overrides: Partial<VideoExportAudioAnalysis> = {}): VideoExportAudioAnalysis => ({
    fps: 30,
    startSec: 2,
    frameCount: 2,
    binCount: 4,
    spectrum: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]).toString('base64'),
    power: encodeFloats([10, 20]),
    bass: encodeFloats([1, 2]),
    lowMid: encodeFloats([3, 4]),
    mid: encodeFloats([5, 6]),
    vocal: encodeFloats([7, 8]),
    treble: encodeFloats([9, 10]),
    ...overrides,
});

describe('opaque export audio analysis payload', () => {
    it('decodes the per-frame float series and spectrum', () => {
        const decoded = decodeAudioAnalysis(payload());
        expect(decoded).not.toBeNull();
        expect(decoded!.frameCount).toBe(2);
        expect(decoded!.binCount).toBe(4);
        expect(Array.from(decoded!.power)).toEqual([10, 20]);
        expect(Array.from(decoded!.vocal)).toEqual([7, 8]);
        expect(Array.from(decoded!.spectrum)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('maps a frame timestamp to the nearest clamped frame and slices its spectrum', () => {
        const decoded = decodeAudioAnalysis(payload())!;
        expect(audioFrameIndex(decoded, 2)).toBe(0);
        expect(audioFrameIndex(decoded, 2 + 1 / 30)).toBe(1);
        expect(audioFrameIndex(decoded, 1)).toBe(0);
        expect(audioFrameIndex(decoded, 99)).toBe(1);
        expect(Array.from(audioSpectrumForFrame(decoded, 1))).toEqual([5, 6, 7, 8]);
    });

    it('rejects missing or truncated payloads and keeps malformed values finite', () => {
        expect(decodeAudioAnalysis(null)).toBeNull();
        expect(decodeAudioAnalysis(payload({ spectrum: '' }))).toBeNull();
        expect(decodeAudioAnalysis(payload({ power: 'not base64!' }))).toBeNull();
        expect(decodeAudioAnalysis(payload({ frameCount: 0 }))).toBeNull();
        const shortSeries = decodeAudioAnalysis(payload({
            frameCount: 3,
            spectrum: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).toString('base64'),
        }))!;
        expect(Array.from(shortSeries.power)).toEqual([10, 20, 0]);
    });
});
