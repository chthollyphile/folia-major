import type { AudioBands } from '../../../types';

// What the streak hears: how loud each note is right now, low to high, 0 to 1.

export const TONES = 24;

/** Writes one level per tone. Sources without a spectrum (or a silent one) fall back to the five bands. */
export const hearTones = (bands: AudioBands, out: Float32Array) => {
    const bins = bands.spectrum?.get();
    if (bins && bins.length >= 16) {
        // Pitch is heard in ratios; the lowest bins are rumble and the top half is mostly air.
        const low = Math.max(1, bins.length * 0.002);
        const high = bins.length * 0.52;
        const bound = (i: number) => low * (high / low) ** (i / TONES);
        for (let i = 0; i < TONES; i++) {
            const from = bound(i);
            const to = Math.max(from + 1, bound(i + 1));
            let sum = 0;
            for (let bin = Math.floor(from); bin < Math.ceil(to); bin++) {
                sum += bins[Math.min(bin, bins.length - 1)] * (Math.min(to, bin + 1) - Math.max(from, bin));
            }
            // High notes carry far less energy than they are heard to have.
            const level = sum / (to - from) / 255 * (0.85 + 0.4 * i / TONES);
            out[i] = Math.min(1, Math.max(0, (level - 0.22) / 0.7)) ** 1.6;
        }
        return out;
    }
    const levels = [bands.bass, bands.lowMid, bands.mid, bands.vocal, bands.treble].map(band => band.get() / 255);
    for (let i = 0; i < TONES; i++) {
        const at = i / (TONES - 1) * (levels.length - 1);
        const k = Math.min(levels.length - 2, Math.floor(at));
        out[i] = Math.min(1, Math.max(0, levels[k] + (levels[k + 1] - levels[k]) * (at - k)));
    }
    return out;
};
