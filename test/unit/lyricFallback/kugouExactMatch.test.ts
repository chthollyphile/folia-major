// @vitest-environment jsdom
// @builtin-sources
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { krcDecrypt } from '@folia/folium-source-kit';
import type { FallbackEnv } from '@folia/lyric-fallback';
import { createLyricFallbackGate } from '@/services/lyricFallback/gate';
import { createLyricFallbackPolicy } from '@/services/lyricFallback/policy';
import { registerLyricFallbackPlatforms } from '@/services/lyricFallback/register';
import { getOnlineMusicProvider, registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { participantRoute } from '@/services/onlineMusic/crossSource';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { setLyricSourceFallbackPolicy } from '@/utils/lyrics/lyricSources';
import { answerKugouRequests, signInKugouHint } from '../helpers/kugouSource';
import searchAnswer from './fixtures/kugou/search.json';
import candidatesAnswer from './fixtures/kugou/lyric-candidates.json';
import lyricAnswer from './fixtures/kugou/lyric.json';
import chorusAnswer from './fixtures/kugou/chorus.json';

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

// test/unit/lyricFallback/kugouExactMatch.test.ts
// A local song whose details were matched on KuGou keeps its KuGou identity as the metadata match stored it, the track
// hash (onlineMetadataSearchService.ts normalizeOnlineMetadataCandidate). Without "best lyric" only that song's lyrics
// are taken (exactMatchOnly): the song KuGou's search answers has to be recognised as the stored one, whether KuGou is
// asked through its source or through the host's fallback. Both answer from the same recorded search, the hand-written
// KRC of the fallback's fixture, and KuGou's recorded climax, whose range marks the lyric's chorus either way: the
// fallback hands its chorus with its lyric, which the host lays onto the lines it took (autoMatchBestLyric.ts).

const HASH = 'B3A52A7A958BF0AED0EBFBA2E9A818B7';
const STORED = { source: 'kugou' as const, songId: HASH };
const exactMatch = () => autoMatchBestLyric('晴天', '周杰伦', 269_000, {
    album: '叶惠美',
    metadataCandidate: STORED,
    exactMatchOnly: true,
});

const realClock = {
    now: () => Date.now(),
    schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
    },
};

/** The sung lines of a match: their text and whether they are the chorus (the host's interlude marks left out). */
const chorusOf = (result: Awaited<ReturnType<typeof exactMatch>>) => (
    (result && 'lyrics' in result ? result.lyrics?.lines ?? [] : [])
        .filter(line => /\w/.test(line.fullText))
        .map(line => [line.fullText, Boolean(line.isChorus)])
);

const CHORUS_MARKED = [['Hello world', false], ['Second line', false], ['Chorus line', true]];

const undo: Array<() => void> = [];

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    signInKugouHint(null);
    setSourceStates({}, { sourcesOnboarding: false });
    undo.push(setLyricSourceFallbackPolicy(createLyricFallbackPolicy({
        gate: createLyricFallbackGate({ clock: realClock }),
        buildPlatforms: ['kugou'],
        switchOn: () => true,
        onboardingOwed: () => false,
        sourceDisabled: () => false,
    })));
});

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
    setSourceStates({}, { sourcesOnboarding: false });
    vi.restoreAllMocks();
});

describe('the exact match of a local song stored with its KuGou hash', () => {
    it('finds the song through the KuGou source', async () => {
        const kugou = answerKugouRequests();
        undo.push(kugou.off);
        kugou.anonymousSearch.mockResolvedValue(searchAnswer);
        // The source's API decrypts the lyric itself (`decodeContent`).
        const decoded = await krcDecrypt(Uint8Array.from(atob(lyricAnswer.content), char => char.charCodeAt(0)));
        kugou.request.mockImplementation(async (operation: string) => (
            operation === 'search_lyric' ? candidatesAnswer
                : operation === 'lyric' ? { ...lyricAnswer, decodeContent: decoded }
                    : operation === 'song_climax' ? chorusAnswer
                        : Promise.reject(new Error(`not asked: ${operation}`))
        ));
        expect(participantRoute('lyrics', 'kugou')).toBe('source');

        const result = await exactMatch();
        expect(result).toMatchObject({ source: 'kugou', id: HASH, kgHash: HASH });
        expect(chorusOf(result)).toEqual(CHORUS_MARKED);
    });

    it('finds the song through the fallback, with no KuGou source', async () => {
        const kugou = getOnlineMusicProvider('kugou')!;
        unregisterOnlineMusicProvider('kugou');
        undo.push(() => registerOnlineMusicProvider(kugou));
        const answers: Record<string, unknown> = {
            'http://complexsearch.kugou.com/v2/search/song': searchAnswer,
            'https://krcs.kugou.com/search': candidatesAnswer,
            'https://lyrics.kugou.com/download': lyricAnswer,
            'https://expendablekmr.kugou.com/v1/audio_climax/audio': chorusAnswer,
        };
        const addressOf = (url: string) => `${new URL(url).origin}${new URL(url).pathname}`;
        const request = vi.fn<FallbackEnv['request']>(async sent => ({ status: 200, text: JSON.stringify(answers[addressOf(sent.url)]) }));
        undo.push(registerLyricFallbackPlatforms({ platforms: ['kugou'], request }));
        expect(participantRoute('lyrics', 'kugou')).toBe('fallback');

        const result = await exactMatch();
        expect(result).toMatchObject({ source: 'kugou', id: HASH, kgHash: HASH });
        expect(chorusOf(result)).toEqual(CHORUS_MARKED);
        expect(request.mock.calls.map(([sent]) => addressOf(sent.url))).toEqual(Object.keys(answers));
    });
});
