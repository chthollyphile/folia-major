import { describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { autoMatchBestLyric, type AutoMatchOutcome } from '@/utils/lyrics/autoMatchBestLyric';
import * as LyricMatchSources from '@/utils/lyrics/lyricMatchSources';
import { searchAmllDbSongs } from '@/utils/lyrics/providers/amllDbProvider';
import type * as LyricSources from '@/utils/lyrics/lyricSources';
import type * as AmllDbProvider from '@/utils/lyrics/providers/amllDbProvider';

// test/unit/lyrics/amllSearchOutcome.test.ts
// AMLL DB's own search, through the real searchAmllDbLyricCandidates: a search that could not be made (searchAmllDbSongs
// answers null for a rate limit, a server error, the network) is not "nothing there". The platforms answering nothing
// and AMLL DB failing is a match that did not reach every source (unreached), which a local song's stop does not count;
// AMLL DB answering an empty list is a match that found nothing (none).

const amll = vi.hoisted(() => ({ searchCalls: 0, answer: null as unknown[] | null }));

vi.mock('@/utils/lyrics/lyricMatchSources', async (importOriginal) => {
    const real = await importOriginal<typeof LyricMatchSources>();
    return {
        ...real,
        getAmllDbPlatformChorusRanges: vi.fn(async () => []),
        isLyricMatchSourceOffered: (source: string) => source === 'qq' || source === 'netease',
        getLyricSourceAccess: (source: string) => (source === 'amll'
            ? real.getLyricSourceAccess('amll')
            : {
                search: async (): Promise<SongResult[]> => [],
                fetch: async () => null,
                songKey: (s: { id: unknown }) => String(s.id),
                marksChorusOnFetch: true,
            }),
    };
});
vi.mock('@/utils/lyrics/sourcePriority', () => ({ buildLyricSourceOrder: () => ['netease', 'amll', 'qq'] }));
vi.mock('@/utils/lyrics/lyricSources', async (importOriginal) => ({
    ...await importOriginal<typeof LyricSources>(),
    getLyricSource: (id: string) => ({ id, labelKey: id, platform: id !== 'amll' }),
}));
vi.mock('@/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: ['netease', 'amll', 'qq'], skipped: [] }),
}));
vi.mock('@/services/onlineMusic/sourceReadiness', () => ({ sourcesSettledNow: () => true }));
vi.mock('@/utils/lyrics/providers/amllDbProvider', async (importOriginal) => ({
    ...await importOriginal<typeof AmllDbProvider>(),
    // The real function answers null for a rate limit, a server error or a network error.
    searchAmllDbSongs: vi.fn(async () => { amll.searchCalls += 1; return amll.answer; }),
    fetchAmllDbLyrics: vi.fn(async () => null),
}));

describe('AMLL DB\'s own search in the outcome of a match', () => {
    const outcome = async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        amll.searchCalls = 0;
        const onOutcome = vi.fn<(o: AutoMatchOutcome) => void>();
        await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { onOutcome });
        expect(amll.searchCalls).toBeGreaterThan(0);
        return onOutcome.mock.calls.at(-1)?.[0];
    };

    it('is unreached when the platforms answered nothing and AMLL DB\'s search could not be made', async () => {
        amll.answer = null;
        expect(await outcome()).toBe('unreached');
    });

    it('is none when AMLL DB\'s search answered an empty list', async () => {
        amll.answer = [];
        expect(await outcome()).toBe('none');
    });

    it('fails the AMLL DB search itself, rather than answer an empty list, when it could not be made', async () => {
        amll.answer = null;
        vi.mocked(searchAmllDbSongs).mockClear();
        await expect(LyricMatchSources.searchAmllDbLyricCandidates('Song Title Artist Name', {
            title: 'Song Title', artist: 'Artist Name', album: '', durationMs: 200000,
        } as never)).rejects.toThrow();
    });
});
