import { describe, expect, it } from 'vitest';
import { stemMixerFailureFinal, stemMixerFailureOf } from '@/services/stemMixer/stemMixerFailure';

// test/unit/stemMixer/stemMixerFailure.test.ts
// Why 分轨调音台 did not separate a track, as the effects window says it: what the reader noted wins
// for a task that never started; a decoded track whose run stopped while the task waited is the GPU's,
// not a decode; part way, the player refusing a chunk is the player's. A clip or an undecodable file
// is not retried by itself.

const base = { reached: null, missing: undefined, undecodable: false, refused: false };

describe('stemMixerFailureOf', () => {
    it('says what the reader noted for a task that never started', () => {
        expect(stemMixerFailureOf({ ...base, missing: 'notCached' })).toBe('notCached');
        expect(stemMixerFailureOf({ ...base, missing: 'preview' })).toBe('preview');
        expect(stemMixerFailureOf({ ...base, missing: 'unreadable', undecodable: true })).toBe('unreadable');
    });

    it('says decode only when the run had bytes it could not decode', () => {
        expect(stemMixerFailureOf({ ...base, undecodable: true })).toBe('decode');
    });

    it('says gpu for a task still waiting when the run stopped on a segment', () => {
        expect(stemMixerFailureOf(base)).toBe('gpu');
    });

    it('says player part way only while the player last refused a chunk', () => {
        expect(stemMixerFailureOf({ ...base, reached: 1000, refused: true })).toBe('player');
        expect(stemMixerFailureOf({ ...base, reached: 1000 })).toBe('gpu');
    });
});

describe('stemMixerFailureFinal', () => {
    it('does not retry a clip or an undecodable file, and retries the rest', () => {
        expect(stemMixerFailureFinal('preview')).toBe(true);
        expect(stemMixerFailureFinal('decode')).toBe(true);
        for (const failure of ['notCached', 'unreadable', 'gpu', 'player'] as const) expect(stemMixerFailureFinal(failure)).toBe(false);
    });
});
