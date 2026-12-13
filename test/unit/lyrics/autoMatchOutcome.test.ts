import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricData, SongResult } from '@/types';
import { autoMatchBestLyric, type AutoMatchOutcome } from '@/utils/lyrics/autoMatchBestLyric';
import { getLyricSourceAccess, isLyricMatchSourceOffered } from '@/utils/lyrics/lyricMatchSources';
import { LyricFallbackGateError } from '@/services/lyricFallback/gate';
import type * as LyricSources from '@/utils/lyrics/lyricSources';
import type * as AmllDbProvider from '@/utils/lyrics/providers/amllDbProvider';

// test/unit/lyrics/autoMatchOutcome.test.ts
// How autoMatchBestLyric says a match ended (onOutcome), which a local song's stop on its lyric search counts by: a
// match that took nothing is 'none' only when the platform sources asked all answered; a failure, a timeout, a source
// left out for a while, or no source answering at all is 'unreached'. The sources are stand-ins behind the access the
// matcher reads them through.

const world = vi.hoisted(() => ({
    order: ['qq', 'kugou'] as string[],
    offered: new Set(['qq', 'kugou']),
    settled: true,
    skipped: [] as Array<{ sourceId: string; reason: string }>,
}));

vi.mock('@/utils/lyrics/lyricMatchSources', () => ({
    amllDbPlatformSource: () => 'netease',
    getAmllDbPlatformChorusRanges: vi.fn(async () => []),
    getLyricSourceAccess: vi.fn(),
    isLyricMatchSourceOffered: vi.fn(),
    searchAmllDbLyricCandidates: vi.fn(async () => []),
}));
vi.mock('@/utils/lyrics/sourcePriority', () => ({ buildLyricSourceOrder: () => world.order }));
vi.mock('@/utils/lyrics/lyricSources', async (importOriginal) => ({
    ...await importOriginal<typeof LyricSources>(),
    getLyricSource: (id: string) => ({ id, labelKey: id, platform: id !== 'amll' }),
}));
vi.mock('@/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: world.order.filter(id => world.offered.has(id)), skipped: world.skipped }),
}));
vi.mock('@/services/onlineMusic/sourceReadiness', () => ({ sourcesSettledNow: () => world.settled }));
vi.mock('@/utils/lyrics/providers/amllDbProvider', async (importOriginal) => ({
    ...await importOriginal<typeof AmllDbProvider>(),
    fetchAmllDbLyrics: vi.fn(async () => null),
}));

const song = (id: string, name = 'Song Title', artist = 'Artist Name'): SongResult => ({
    id,
    name,
    artists: [{ id: 1, name: artist }],
    album: { id: 2, name: 'Album' },
    durationMs: 200000,
});
const wordLyrics: LyricData = {
    lines: [{ fullText: 'Test lyric', startTime: 0, endTime: 1, words: [{ text: 'Test', startTime: 0, endTime: 1 }] }],
    isWordByWord: true,
};

type Search = (query: string) => Promise<SongResult[]>;
type Fetch = (picked: SongResult) => Promise<{ lyrics: LyricData | null; isPureMusic: boolean } | null>;
const sources = new Map<string, { search: Search; fetch: Fetch }>();
const stand = (id: string, search: Search, fetch: Fetch = async () => null) => sources.set(id, { search, fetch });

const outcomeOf = async (): Promise<{ outcome: AutoMatchOutcome | undefined; told: number; result: unknown }> => {
    const onOutcome = vi.fn<(outcome: AutoMatchOutcome) => void>();
    const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { onOutcome });
    return { outcome: onOutcome.mock.calls.at(-1)?.[0], told: onOutcome.mock.calls.length, result };
};

describe('autoMatchBestLyric onOutcome', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        world.order = ['qq', 'kugou'];
        world.offered = new Set(['qq', 'kugou']);
        world.settled = true;
        world.skipped = [];
        sources.clear();
        vi.mocked(isLyricMatchSourceOffered).mockImplementation(source => world.offered.has(source));
        vi.mocked(getLyricSourceAccess).mockImplementation((source) => {
            const stood = sources.get(source);
            return {
                search: (query: string) => stood ? stood.search(query) : Promise.resolve([]),
                fetch: (picked: SongResult) => stood ? stood.fetch(picked) : Promise.resolve(null),
                songKey: (picked: { id: unknown }) => String(picked.id),
                marksChorusOnFetch: true,
            } as unknown as ReturnType<typeof getLyricSourceAccess>;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('is found when something is taken, and told once', async () => {
        stand('qq', async () => [song('q1')], async () => ({ lyrics: wordLyrics, isPureMusic: false }));
        const { outcome, told, result } = await outcomeOf();
        expect(result).toMatchObject({ source: 'qq', id: 'q1' });
        expect(outcome).toBe('found');
        expect(told).toBe(1);
    });

    it('is none when every source asked answered with nothing to take: no songs, or none that fits', async () => {
        stand('qq', async () => []);
        stand('kugou', async () => [song('k1', 'Another Song', 'Someone Else')]);
        expect((await outcomeOf()).outcome).toBe('none');
    });

    it('is none when the picked song\'s lyrics came back empty', async () => {
        stand('qq', async () => [song('q1')], async () => ({ lyrics: null, isPureMusic: false }));
        stand('kugou', async () => []);
        expect((await outcomeOf()).outcome).toBe('none');
    });

    it('is unreached when a source\'s search failed, though another answered with nothing', async () => {
        stand('qq', async () => { throw new Error('network'); });
        stand('kugou', async () => []);
        expect((await outcomeOf()).outcome).toBe('unreached');
    });

    it('is unreached when the fallback\'s gate turned the search away', async () => {
        stand('qq', async () => { throw new LyricFallbackGateError('paused', 'qq: the fallback is paused'); });
        world.order = ['qq'];
        expect((await outcomeOf()).outcome).toBe('unreached');
    });

    it('is unreached when a search timed out', async () => {
        vi.useFakeTimers();
        stand('qq', () => new Promise(() => {}));
        stand('kugou', async () => []);
        const pending = outcomeOf();
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await pending).outcome).toBe('unreached');
    });

    it('is unreached when the picked song\'s lyric fetch failed or timed out', async () => {
        stand('qq', async () => [song('q1')], async () => { throw new Error('502'); });
        stand('kugou', async () => []);
        expect((await outcomeOf()).outcome).toBe('unreached');

        vi.useFakeTimers();
        stand('qq', async () => [song('q1')], () => new Promise(() => {}));
        const pending = outcomeOf();
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await pending).outcome).toBe('unreached');
    });

    it('is unreached when no source answered: none on offer', async () => {
        world.offered = new Set();
        expect((await outcomeOf()).outcome).toBe('unreached');
    });

    it('is unreached while the sources have not settled, or one is left out by its fallback\'s breaker', async () => {
        stand('qq', async () => []);
        stand('kugou', async () => []);
        world.settled = false;
        expect((await outcomeOf()).outcome).toBe('unreached');

        world.settled = true;
        world.skipped = [{ sourceId: 'kugou', reason: 'fallback-paused' }];
        expect((await outcomeOf()).outcome).toBe('unreached');

        // Left out for good (switched off by the user) is no reason: what was asked answered.
        world.skipped = [{ sourceId: 'kugou', reason: 'not-enabled' }];
        expect((await outcomeOf()).outcome).toBe('none');
    });

    it('matches the same with or without onOutcome', async () => {
        stand('qq', async () => [song('q1')], async () => ({ lyrics: wordLyrics, isPureMusic: false }));
        const told = await outcomeOf();
        const untold = await autoMatchBestLyric('Song Title', 'Artist Name', 200000);
        expect(untold).toEqual(told.result);
    });
});
