import { motionValue, type MotionValue } from 'framer-motion';
import type { AudioBands } from '../../../types';

// Eight whole bars per lyric loop keep the first kick on the downbeat for either sample.
export const PREVIEW_BEAT_COUNT = 32;

export interface PreviewAudio {
    audioPower: MotionValue<number>;
    audioBands: AudioBands;
}

const ACCENTS = [1, 0.68, 0.85, 0.62];

// Lift the compressed band levels back toward raw magnitudes. The broad bass peak reaches
// past the lowest bins that spectrum displays often discard as rumble.
const spectrumOf = (beat: number, bass: number, lowMid: number, mid: number, vocal: number, treble: number) => {
    // A frozen thumbnail may still be holding any previous frame.
    const bins = new Uint8Array(64);
    for (let i = 0; i < bins.length; i++) {
        const level = i < 10 ? bass : i < 18 ? lowMid : i < 28 ? mid : i < 44 ? vocal : treble;
        const ripple = 0.84 + 0.1 * Math.sin(i * 0.72 + beat * Math.PI / 2) + 0.06 * Math.sin(i * 2.3 - beat * Math.PI);
        bins[i] = Math.round(Math.sqrt(level * 255) * ripple);
    }
    return bins;
};

/** Sample at lyric time in seconds so pausing, seeking and changing frame rate preserve the rhythm. */
export const samplePreviewAudio = (seconds: number, loopDuration: number) => {
    // Keep exact beat boundaries on the attack side despite floating-point division.
    const beat = (seconds / loopDuration * PREVIEW_BEAT_COUNT + 1e-9) % 16;
    const whole = Math.floor(beat);
    const phase = beat - whole;
    const kick = ACCENTS[whole % 4] * Math.exp(-phase * 6);
    const snare = whole % 2 * Math.exp(-phase * 9);
    const hat = Math.exp(-((phase + 0.5) % 1) * 12);
    const voice = 0.5 + 0.5 * Math.sin(beat * Math.PI * 1.5 + Math.sin(beat * Math.PI / 4));

    // Two quieter bars, a sustained lift and a release. The floor keeps the gaps between kicks audible.
    const lift = Math.max(0, Math.min(1, (beat - 7.5) * 2, (15 - beat) / 2));
    const bass = 30 + 28 * lift + kick * (128 + 62 * lift);
    const lowMid = 38 + 72 * lift + 80 * kick + 24 * snare;
    const mid = 25 + 42 * lift + 52 * voice + 115 * snare;
    const vocal = 33 + (114 + 60 * lift) * voice;
    const treble = 20 + 32 * lift + 164 * hat + 80 * snare;

    const power = 41 + 82 * lift + kick * (74 + 34 * lift) + 14 * voice;
    return { power, bass, lowMid, mid, vocal, treble, beat, kick, snare, hat, voice, lift };
};

export const updatePreviewAudio = ({ audioPower, audioBands }: PreviewAudio, seconds: number, loopDuration: number) => {
    const { power, bass, lowMid, mid, vocal, treble, beat } = samplePreviewAudio(seconds, loopDuration);
    audioPower.set(power);
    audioBands.bass.set(bass);
    audioBands.lowMid.set(lowMid);
    audioBands.mid.set(mid);
    audioBands.vocal.set(vocal);
    audioBands.treble.set(treble);
    audioBands.spectrum?.set(spectrumOf(beat, bass, lowMid, mid, vocal, treble));
};

export const createPreviewAudio = (seconds: number, loopDuration: number): PreviewAudio => {
    const audio = {
        audioPower: motionValue(0),
        audioBands: {
            bass: motionValue(0),
            lowMid: motionValue(0),
            mid: motionValue(0),
            vocal: motionValue(0),
            treble: motionValue(0),
            spectrum: motionValue(new Uint8Array(0)),
        },
    };
    updatePreviewAudio(audio, seconds, loopDuration);
    return audio;
};
