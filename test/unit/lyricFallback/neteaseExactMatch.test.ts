// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FallbackEnv } from '@folia/lyric-fallback';
import { createLyricFallbackGate } from '@/services/lyricFallback/gate';
import { createLyricFallbackPolicy } from '@/services/lyricFallback/policy';
import { registerLyricFallbackPlatforms } from '@/services/lyricFallback/register';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { participantRoute } from '@/services/onlineMusic/crossSource';
import { toAmllDbSongResult } from '@/utils/lyrics/amllDbCandidates';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { fetchLyricsForMatchSource, getAmllDbPlatformChorusRanges } from '@/utils/lyrics/lyricMatchSources';
import { setLyricSourceFallbackPolicy } from '@/utils/lyrics/lyricSources';
import { fetchAmllDbLyrics } from '@/utils/lyrics/providers/amllDbProvider';
import lyricAnswer from './fixtures/netease/lyric.json';
import chorusAnswer from './fixtures/netease/chorus.json';
import riskAnswer from './fixtures/netease/search-risk.json';

// The host parses a source's tracks in the lyrics worker; run the same parser inline.
vi.mock('@/utils/lyrics/workerClient', async () => {
    const { parseLyricsByFormat } = await import('@/utils/lyrics/parserCore');
    return {
        parseLyricsAsync: vi.fn(async (
            format: Parameters<typeof parseLyricsByFormat>[0],
            content: string,
            translation: string,
            options: Parameters<typeof parseLyricsByFormat>[3],
            romanization: string,
        ) => parseLyricsByFormat(format, content, translation, options, romanization)),
    };
});

vi.mock('@/utils/lyrics/providers/amllDbProvider', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    fetchAmllDbLyrics: vi.fn(async () => null),
}));

// test/unit/lyricFallback/neteaseExactMatch.test.ts
// NetEase through its fallback alone, as on a fresh install: no NetEase source mod is in the repo, so the route is the
// fallback's (crossSource.ts). Two of the host's stored NetEase identities are fetched again by it:
// - a local song whose details were matched on NetEase keeps its NetEase id (onlineMetadata.songId, text or, kept by an
//   older build, a number). Without "best lyric" only that song's lyrics are taken (exactMatchOnly), and NetEase's
//   lyrics are fetched by the id alone (knownById): no search, the lyric and its chorus, the chorus marked;
// - an AMLL DB lyric kept under a NetEase id (`ncm`) that marks no chorus borrows NetEase's chorus for that id, through
//   the same route (lyricMatchSources.ts getAmllDbPlatformChorusRanges); where that chorus fails, the lyric is kept
//   without one.
// The answers are the NetEase fixtures (hand-written lyrics, NetEase's recorded chorus); nothing is reached.

const ID = '186016';
const LYRIC = 'https://music.163.com/api/song/lyric/v1';
const CHORUS = 'https://music.163.com/api/song/chorus';

const realClock = {
    now: () => Date.now(),
    schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
    },
};

const addressOf = (url: string) => `${new URL(url).origin}${new URL(url).pathname}`;

type Lines = Array<{ fullText: string; isChorus?: boolean }>;

/** The sung lines and whether they are the chorus (the host's interlude marks left out). */
const chorusOf = (lines: Lines | undefined) => (lines ?? [])
    .filter(line => /\w/.test(line.fullText))
    .map(line => [line.fullText, Boolean(line.isChorus)]);

const CHORUS_MARKED = [['Hello world', false], ['Second line', false], ['Chorus line', true]];

const undo: Array<() => void> = [];
let request: ReturnType<typeof vi.fn<FallbackEnv['request']>>;
let answers: Record<string, unknown>;

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    setSourceStates({}, { sourcesOnboarding: false });
    undo.push(setLyricSourceFallbackPolicy(createLyricFallbackPolicy({
        gate: createLyricFallbackGate({ clock: realClock }),
        buildPlatforms: ['netease'],
        switchOn: () => true,
        onboardingOwed: () => false,
        sourceDisabled: () => false,
    })));
    answers = { [LYRIC]: lyricAnswer, [CHORUS]: chorusAnswer };
    request = vi.fn<FallbackEnv['request']>(async sent => ({ status: 200, text: JSON.stringify(answers[addressOf(sent.url)]) }));
    undo.push(registerLyricFallbackPlatforms({ platforms: ['netease'], request }));
});

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
    setSourceStates({}, { sourcesOnboarding: false });
    vi.restoreAllMocks();
});

describe('NetEase through its fallback, with no NetEase source', () => {
    it('is routed to the fallback', () => {
        expect(getOnlineMusicProvider('netease')).toBeFalsy();
        expect(participantRoute('lyrics', 'netease')).toBe('fallback');
    });

    it.each([[ID], [186016]])('fetches the lyrics of a local song stored with NetEase id %j by that id alone', async (songId) => {
        const result = await autoMatchBestLyric('晴天', '周杰伦', 269_000, {
            album: '叶惠美',
            metadataCandidate: { source: 'netease', songId },
            exactMatchOnly: true,
        });
        expect(result).toMatchObject({ source: 'netease', id: ID });
        expect(result && 'lyrics' in result && result.lyrics.isWordByWord).toBe(true);
        expect(chorusOf(result && 'lyrics' in result ? result.lyrics.lines : undefined)).toEqual(CHORUS_MARKED);
        expect(request.mock.calls.map(([sent]) => addressOf(sent.url))).toEqual([LYRIC, CHORUS]);
        expect(new URL(request.mock.calls[0][0].url).searchParams.get('id')).toBe(ID);
    });

    it('lends NetEase\'s chorus to an AMLL DB lyric kept under that NetEase id', async () => {
        await expect(getAmllDbPlatformChorusRanges('ncm', 186016)).resolves.toEqual([{ startTime: 84.498, endTime: 142.301 }]);
        expect(request.mock.calls.map(([sent]) => new URL(sent.url).search)).toEqual([`?ids=${encodeURIComponent(`[${ID}]`)}`]);

        vi.mocked(fetchAmllDbLyrics).mockResolvedValue({
            lines: [
                { fullText: 'Hello world', startTime: 1, endTime: 3, words: [] },
                { fullText: 'Second line', startTime: 3, endTime: 5, words: [] },
                { fullText: 'Chorus line', startTime: 85, endTime: 88, words: [] },
            ],
            isWordByWord: false,
        } as never);
        const amll = toAmllDbSongResult({ id: 1, ncmMusicIds: [ID], qqMusicIds: [], musicNames: ['晴天'], artistNames: ['周杰伦'] } as never)!;
        const fetched = await fetchLyricsForMatchSource('amll', amll);
        expect(fetched?.matchedLyricsProviderPlatform).toBe('ncm');
        expect(chorusOf(fetched?.lyrics?.lines)).toEqual(CHORUS_MARKED);
    });

    it('keeps the AMLL DB lyric, with no chorus, where NetEase refuses its chorus', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        answers[CHORUS] = riskAnswer;
        await expect(getAmllDbPlatformChorusRanges('ncm', 186016)).resolves.toEqual([]);

        vi.mocked(fetchAmllDbLyrics).mockResolvedValue({
            lines: [
                { fullText: 'Hello world', startTime: 1, endTime: 3, words: [] },
                { fullText: 'Chorus line', startTime: 85, endTime: 88, words: [] },
            ],
            isWordByWord: true,
        } as never);
        const amll = toAmllDbSongResult({ id: 1, ncmMusicIds: [ID], qqMusicIds: [], musicNames: ['晴天'], artistNames: ['周杰伦'] } as never)!;
        const fetched = await fetchLyricsForMatchSource('amll', amll);
        expect(fetched?.matchedLyricsProviderPlatform).toBe('ncm');
        expect(fetched?.lyrics?.isWordByWord).toBe(true);
        expect(chorusOf(fetched?.lyrics?.lines)).toEqual([['Hello world', false], ['Chorus line', false]]);
    });
});
