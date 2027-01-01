import { describe, expect, it } from 'vitest';
import {
    DEFAULT_VIDEO_EXPORT_FPS,
    sanitizeVideoExportFrameRate,
    VIDEO_EXPORT_FRAME_RATES,
} from '../../../src/types/videoExport';

// test/unit/videoExport/videoExportFrameRate.test.ts

describe('video export frame rate', () => {
    it('offers 24, 30 and 60 with 30 as the default', () => {
        expect(VIDEO_EXPORT_FRAME_RATES).toEqual([24, 30, 60]);
        expect(DEFAULT_VIDEO_EXPORT_FPS).toBe(30);
    });

    it('accepts only the offered numbers and falls back to 30 for anything else', () => {
        expect(sanitizeVideoExportFrameRate(24)).toBe(24);
        expect(sanitizeVideoExportFrameRate(30)).toBe(30);
        expect(sanitizeVideoExportFrameRate(60)).toBe(60);
        for (const invalid of [25, 0, 120, -30, '60', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(sanitizeVideoExportFrameRate(invalid)).toBe(30);
        }
    });
});
