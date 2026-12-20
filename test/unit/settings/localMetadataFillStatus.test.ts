import { describe, expect, it } from 'vitest';
import { getLocalMetadataFillIdleStatusKey } from '@/components/modal/settings/pages/localLibrary/fillStatus';
import en from '@/i18n/locales/en';
import id from '@/i18n/locales/in';
import vi from '@/i18n/locales/vi';
import zhCN from '@/i18n/locales/zh-CN';

// test/unit/settings/localMetadataFillStatus.test.ts
// The 本地曲库 page's status line once the background fill is idle: a fill stopped by hand, or ended with the sources
// out of reach, is not shown as finished, and every language has the three wordings.

describe('local metadata fill idle status', () => {
    it('tells finished, stopped by hand and sources out of reach apart', () => {
        expect(getLocalMetadataFillIdleStatusKey({ lastFinishedAt: null, lastEnd: 'finished' })).toBe('options.localLibraryFillNever');
        expect(getLocalMetadataFillIdleStatusKey({ lastFinishedAt: 1, lastEnd: 'finished' })).toBe('options.localLibraryFillDone');
        expect(getLocalMetadataFillIdleStatusKey({ lastFinishedAt: 1, lastEnd: 'stopped' })).toBe('options.localLibraryFillStopped');
        expect(getLocalMetadataFillIdleStatusKey({ lastFinishedAt: 1, lastEnd: 'unreachable' })).toBe('options.localLibraryFillUnreachable');
    });

    it('has a wording with the time for each in every language, the two ends that stopped not the same', () => {
        for (const locale of [en, id, vi, zhCN]) {
            const options = (locale as { options: Record<string, string> }).options;
            const stopped = options.localLibraryFillStopped;
            const unreachable = options.localLibraryFillUnreachable;
            expect(stopped).toContain('{{time}}');
            expect(unreachable).toContain('{{time}}');
            expect(unreachable).not.toBe(stopped);
            expect(options.localLibraryFillDone).not.toBe(stopped);
        }
    });
});
