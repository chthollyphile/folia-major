import { expect, it } from 'vitest';
import { normalizeAudioLevel } from '@/utils/audioLevel';

// Analyser power and frequency bands share a single scale even at the noise floor.
it('maps fractional and full-scale analyser levels linearly', () => {
    expect(normalizeAudioLevel(0.5)).toBeCloseTo(0.5 / 255, 8);
    expect(normalizeAudioLevel(1)).toBeCloseTo(1 / 255, 8);
    expect(normalizeAudioLevel(127.5)).toBe(0.5);
    expect(normalizeAudioLevel(255)).toBe(1);
    expect(normalizeAudioLevel(300)).toBe(1);
});

it('treats missing, invalid and nonpositive levels as silence', () => {
    for (const value of [undefined, NaN, Infinity, -Infinity, -1, 0]) {
        expect(normalizeAudioLevel(value)).toBe(0);
    }
});
