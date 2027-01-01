import { describe, expect, it } from 'vitest';
import { createPreviewAudio, PREVIEW_BEAT_COUNT, type PreviewAudio, updatePreviewAudio } from '@/components/visualizer/preview/previewAudio';

// Preview clocks must publish the same signal at a given song time regardless of frame history.
const snapshot = ({ audioBands, audioPower }: PreviewAudio) => ({
    power: audioPower.get(),
    bass: audioBands.bass.get(),
    lowMid: audioBands.lowMid.get(),
    mid: audioBands.mid.get(),
    vocal: audioBands.vocal.get(),
    treble: audioBands.treble.get(),
    spectrum: Array.from(audioBands.spectrum?.get() ?? []),
});

describe.each([14.4, 13.6])('preview audio over a %f second loop', duration => {
    const beat = duration / PREVIEW_BEAT_COUNT;

    it('starts at the requested offset and returns to the same frame after a seek', () => {
        const offset = beat * 5.25;
        const audio = createPreviewAudio(offset, duration);
        const initial = snapshot(audio);
        const frozen = audio.audioBands.spectrum?.get();
        expect(initial.spectrum.some(bin => bin > 0)).toBe(true);
        updatePreviewAudio(audio, beat * 12, duration);
        expect(snapshot(audio)).not.toEqual(initial);
        expect(Array.from(frozen ?? [])).toEqual(initial.spectrum);
        updatePreviewAudio(audio, offset, duration);
        expect(snapshot(audio)).toEqual(initial);
    });

    it('keeps every channel within the analyser range and varies it over a loop', () => {
        const audio = createPreviewAudio(0, duration);
        const frames = Array.from({ length: PREVIEW_BEAT_COUNT * 16 }, (_, index) => {
            if (index > 0) updatePreviewAudio(audio, index * beat / 16, duration);
            return snapshot(audio);
        });
        for (const band of ['power', 'bass', 'lowMid', 'mid', 'vocal', 'treble'] as const) {
            const levels = frames.map(frame => frame[band]);
            const min = Math.min(...levels);
            const max = Math.max(...levels);
            expect(min, band).toBeGreaterThanOrEqual(0);
            expect(max, band).toBeLessThanOrEqual(255);
            expect(max - min, band).toBeGreaterThan(1);
        }
    });

    it('shows a kick and a contrasting offbeat in both bands and the spectrum', () => {
        const audio = createPreviewAudio(0, duration);
        const kick = snapshot(audio);
        updatePreviewAudio(audio, beat / 2, duration);
        const offbeat = snapshot(audio);
        expect(kick.bass).toBeGreaterThan(offbeat.bass);
        expect(offbeat.treble).toBeGreaterThan(kick.treble);
        updatePreviewAudio(audio, beat, duration);
        expect(kick.bass).toBeGreaterThan(audio.audioBands.bass.get());
        const sum = (bins: number[]) => bins.reduce((total, level) => total + level, 0);
        expect(sum(kick.spectrum.slice(0, 8))).toBeGreaterThan(sum(offbeat.spectrum.slice(0, 8)));
        expect(sum(offbeat.spectrum.slice(-8))).toBeGreaterThan(sum(kick.spectrum.slice(-8)));
    });
});
