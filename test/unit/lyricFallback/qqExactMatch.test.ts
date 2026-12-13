// @vitest-environment jsdom
// @builtin-sources
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FallbackEnv } from '@folia/lyric-fallback';
import { createLyricFallbackGate } from '@/services/lyricFallback/gate';
import { createLyricFallbackPolicy } from '@/services/lyricFallback/policy';
import { registerLyricFallbackPlatforms } from '@/services/lyricFallback/register';
import { getOnlineMusicProvider, registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { participantRoute } from '@/services/onlineMusic/crossSource';
import { setLyricSourceFallbackPolicy } from '@/utils/lyrics/lyricSources';
import { answerQqBackend } from '../helpers/qqSource';
import searchAnswer from './fixtures/qq/search.json';
import lyricAnswer from './fixtures/qq/lyric.json';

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

// test/unit/lyricFallback/qqExactMatch.test.ts
// A local song whose details were matched on QQ keeps its QQ identity as the metadata match stored it, the songmid
// (onlineMetadataSearchService.ts normalizeOnlineMetadataCandidate). Without "best lyric" only that song's lyrics are
// taken (exactMatchOnly): the song QQ's search answers has to be recognised as the stored one, whether QQ is asked
// through its source or through the host's fallback. Both answer from the same recorded search and a hand-written lyric.

const STORED = { source: 'qq' as const, songId: '0039MnYb0qxYhV' };
const exactMatch = () => autoMatchBestLyric('晴天', '周杰伦', 269_000, {
    album: '叶惠美',
    metadataCandidate: STORED,
    exactMatchOnly: true,
});

/** The method of a musicu call, from the body the source or the fallback sends. */
const methodOf = (body: unknown): string => {
    const parsed = (typeof body === 'string' ? JSON.parse(body) : body) as Record<string, { method?: string } | undefined>;
    return Object.values(parsed).find(value => typeof value === 'object' && value?.method)?.method ?? '';
};
const answerOf = (method: string) => (method === 'GetPlayLyricInfo' ? lyricAnswer : searchAnswer);

const realClock = {
    now: () => Date.now(),
    schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
    },
};

const undo: Array<() => void> = [];

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    setSourceStates({}, { sourcesOnboarding: false });
    undo.push(setLyricSourceFallbackPolicy(createLyricFallbackPolicy({
        gate: createLyricFallbackGate({ clock: realClock }),
        buildPlatforms: ['qq'],
        switchOn: () => true,
        onboardingOwed: () => false,
        sourceDisabled: () => false,
    })));
});

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
    setSourceStates({}, { sourcesOnboarding: false });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the exact match of a local song stored with its QQ songmid', () => {
    it('finds the song through the QQ source', async () => {
        const backend = answerQqBackend();
        undo.push(backend.off);
        backend.musicu.mockImplementation(payload => answerOf(methodOf(payload)));
        const fetchMock = vi.fn<typeof fetch>(async (_input, init) => new Response(JSON.stringify(answerOf(methodOf(init?.body)))));
        vi.stubGlobal('fetch', fetchMock);
        expect(participantRoute('lyrics', 'qq')).toBe('source');

        const result = await exactMatch();
        expect(result).toMatchObject({ source: 'qq', id: '97773' });
    });

    it('finds the song through the fallback, with no QQ source', async () => {
        const qq = getOnlineMusicProvider('qq')!;
        unregisterOnlineMusicProvider('qq');
        undo.push(() => registerOnlineMusicProvider(qq));
        const request = vi.fn<FallbackEnv['request']>(async sent => ({ status: 200, text: JSON.stringify(answerOf(methodOf(sent.body))) }));
        undo.push(registerLyricFallbackPlatforms({ platforms: ['qq'], request }));
        expect(participantRoute('lyrics', 'qq')).toBe('fallback');

        const result = await exactMatch();
        expect(result).toMatchObject({ source: 'qq', id: '97773' });
        expect(request.mock.calls.map(([sent]) => methodOf(sent.body))).toEqual(['DoSearchForQQMusicLite', 'GetPlayLyricInfo']);
    });
});
