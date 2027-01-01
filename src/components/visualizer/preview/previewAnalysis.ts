import { DRUM_HAT, DRUM_KICK, DRUM_SNARE, type DrumHits } from '../../../services/analysis/drumHitTypes';
import { VOCAL_FPS, vocalEnvelopeOfFeatures, type VocalEnvelope } from '../../../services/analysis/vocalEnvelopeFeatures';
import type { BeatFxEvent } from '../../../services/beatFx/clock';
import { PREVIEW_BEAT_COUNT, samplePreviewAudio } from './previewAudio';

// The sample's beat effects read the same loop as the spectrum, without analysing a playing track.
export interface PreviewAnalysis {
    events: BeatFxEvent[];
    drums: DrumHits;
    vocals: VocalEnvelope;
}

// The demo has no stem spectrogram. Use positive changes in its vocal band as the onset detector's flux.
const previewVocals = (duration: number): VocalEnvelope => {
    const frames = Math.ceil(duration * VOCAL_FPS);
    const db = new Float32Array(frames);
    const flux = new Float32Array(frames);
    let previous = 0;
    for (let frame = 0; frame < frames; frame++) {
        const { vocal } = samplePreviewAudio(frame / VOCAL_FPS, duration);
        db[frame] = 20 * Math.log10(vocal / 255);
        if (frame > 0) flux[frame] = Math.max(0, vocal - previous);
        previous = vocal;
    }
    return vocalEnvelopeOfFeatures(db, flux, 0);
};

const buildPreviewAnalysis = (duration: number): PreviewAnalysis => {
    const events: BeatFxEvent[] = [];
    const times = new Float64Array(PREVIEW_BEAT_COUNT * 2);
    const strengths = new Float32Array(times.length);
    const kinds = new Uint8Array(times.length);
    const interval = duration / PREVIEW_BEAT_COUNT;
    for (let i = 0; i < PREVIEW_BEAT_COUNT; i++) {
        const t = i * interval;
        const { bass, mid, treble, snare } = samplePreviewAudio(t, duration);
        const total = bass + mid + treble;
        const barPos = i % 4;
        events.push({
            t,
            kind: barPos === 0 ? 'downbeat' : 'beat',
            barPos,
            rhythmic: true,
            impact: bass / 255,
            tone: { low: bass / total, mid: mid / total, high: treble / total },
        });

        // As in the drum picker, keep just the dominant hit when the kick and snare coincide.
        const hit = i * 2;
        times[hit] = t;
        kinds[hit] = snare > 0 ? DRUM_SNARE : DRUM_KICK;
        strengths[hit] = (snare > 0 ? mid : bass) / 255;
        times[hit + 1] = (i + 0.5) * interval;
        kinds[hit + 1] = DRUM_HAT;
        strengths[hit + 1] = samplePreviewAudio(times[hit + 1], duration).treble / 255;
    }
    return { events, drums: { times, strengths, kinds }, vocals: previewVocals(duration) };
};

// A held thumbnail and the active sample can use different loop lengths at the same time.
const analyses = new Map<number, PreviewAnalysis>();

export const getPreviewAnalysis = (duration: number): PreviewAnalysis => {
    const cached = analyses.get(duration);
    if (cached) return cached;
    const analysis = buildPreviewAnalysis(duration);
    if (analyses.size >= 2) {
        const oldest = analyses.keys().next().value;
        if (oldest !== undefined) analyses.delete(oldest);
    }
    analyses.set(duration, analysis);
    return analysis;
};
