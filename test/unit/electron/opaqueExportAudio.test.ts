import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/opaqueExportAudio.test.ts
// The offline audio-reactive series for the opaque direct render: silence is silent, a bass tone
// lands in the bass band, the payload serializes to the per-frame series the export page decodes.

const require = createRequire(import.meta.url);
const analysis = require('../../../electron/opaqueExport/audioAnalysis.cjs') as {
    BIN_COUNT: number;
    computeAudioReactiveFrames: (input: {
        samples: Float32Array;
        fps?: number;
        frameCount?: number;
        sampleRate?: number;
        yieldEvery?: number;
    }) => Promise<{
        frameCount: number;
        binCount: number;
        spectrum: Uint8Array;
        power: Float32Array;
        bands: Record<'bass' | 'lowMid' | 'mid' | 'vocal' | 'treble', Float32Array>;
    }>;
    serializeAudioAnalysis: (frames: unknown, startSec: number, fps: number) => {
        fps: number;
        startSec: number;
        frameCount: number;
        binCount: number;
        spectrum: string;
        power: string;
        bass: string;
        lowMid: string;
        mid: string;
        vocal: string;
        treble: string;
    };
};

const tone = (hz: number, seconds: number, sampleRate = 44100, amplitude = 0.6) => {
    const samples = new Float32Array(Math.floor(seconds * sampleRate));
    for (let index = 0; index < samples.length; index += 1) {
        samples[index] = amplitude * Math.sin((2 * Math.PI * hz * index) / sampleRate);
    }
    return samples;
};

const average = (values: Float32Array) => values.reduce((sum, value) => sum + value, 0) / values.length;

describe('opaque export audio analysis', () => {
    it('answers silent frames for silence', async () => {
        const frames = await analysis.computeAudioReactiveFrames({
            samples: new Float32Array(4410),
            fps: 30,
            frameCount: 6,
            yieldEvery: 0,
        });
        expect(frames.frameCount).toBe(6);
        expect(frames.binCount).toBe(1024);
        expect(frames.spectrum.every(value => value === 0)).toBe(true);
        expect(Array.from(frames.power)).toEqual([0, 0, 0, 0, 0, 0]);
        expect(Array.from(frames.bands.bass)).toEqual([0, 0, 0, 0, 0, 0]);
    });

    it('puts a bass tone in the low bands and a high tone in the treble band', async () => {
        const bassFrames = await analysis.computeAudioReactiveFrames({
            samples: tone(100, 0.6),
            fps: 30,
            frameCount: 12,
            yieldEvery: 0,
        });
        const trebleFrames = await analysis.computeAudioReactiveFrames({
            samples: tone(7000, 0.6),
            fps: 30,
            frameCount: 12,
            yieldEvery: 0,
        });
        // Skip the first frames, where smoothing ramps up from silence.
        const bassLate = bassFrames.bands.bass.slice(6);
        const trebleLate = trebleFrames.bands.treble.slice(6);
        expect(average(bassLate)).toBeGreaterThan(30);
        expect(average(bassFrames.bands.treble.slice(6))).toBeLessThan(average(bassLate));
        // The treble band averages 396 bins, so even a pure tone gives a small but nonzero energy.
        expect(average(trebleLate)).toBeGreaterThan(0.01);
        expect(average(trebleLate)).toBeGreaterThan(average(bassFrames.bands.treble.slice(6)));
        expect(average(trebleFrames.bands.bass.slice(6))).toBeLessThan(average(trebleLate));
        expect(average(bassFrames.power.slice(6))).toBeGreaterThan(10);
        expect(bassFrames.spectrum.length).toBe(12 * analysis.BIN_COUNT);
    });

    it('serializes one byte spectrum per frame and one float per series frame', async () => {
        const frames = await analysis.computeAudioReactiveFrames({
            samples: tone(100, 0.3),
            fps: 30,
            frameCount: 4,
            yieldEvery: 0,
        });
        const serialized = analysis.serializeAudioAnalysis(frames, 5, 30);
        expect(serialized).toMatchObject({ fps: 30, startSec: 5, frameCount: 4, binCount: 1024 });
        expect(Buffer.from(serialized.spectrum, 'base64').length).toBe(4 * 1024);
        for (const key of ['power', 'bass', 'lowMid', 'mid', 'vocal', 'treble'] as const) {
            expect(Buffer.from(serialized[key], 'base64').length).toBe(4 * 4);
        }
    });
});
