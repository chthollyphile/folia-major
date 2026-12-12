// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FallbackError, type FallbackRequest } from '@folia/lyric-fallback';
import { createFallback } from '../../../packages/lyric-fallback/src/netease';
import { findLyricFallbackRule, lyricFallbackBody, lyricFallbackUpstreamHeaders } from '../../../shared/lyricRelay.mjs';
import { lyricFallbackFailureOf } from '@/services/lyricFallback/gate';
import { fallbackAccessOf } from '@/services/lyricFallback/register';
import { toFallbackSong, toHostFallbackSong, toProviderResult } from '@/services/lyricFallback/toProviderResult';
import { isPureMusicLyricText } from '@/utils/lyrics/pureMusic';
import searchAnswer from './fixtures/netease/search.json';
import searchRisk from './fixtures/netease/search-risk.json';
import searchEncrypted from './fixtures/netease/search-encrypted.json';
import lyricAnswer from './fixtures/netease/lyric.json';
import lyricNone from './fixtures/netease/lyric-none.json';
import detailAnswer from './fixtures/netease/detail.json';
import detailNone from './fixtures/netease/detail-none.json';
import chorusAnswer from './fixtures/netease/chorus.json';
import chorusNone from './fixtures/netease/chorus-none.json';

// The host parses a fallback's tracks in the lyrics worker; run the same parser inline.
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

// test/unit/lyricFallback/neteaseFallback.test.ts
// NetEase's anonymous fallback (packages/lyric-fallback/src/netease/) against answers NetEase gave an anonymous client:
// the song search, the song detail (found, and none), the chorus (a range, and none) and the lyric of a song it has no
// lyric for. The search answer is the recorded one with a song put first, assembled from the recorded detail of that song
// (the recording's exit listed only covers of it). The lyric answer is NetEase's shape with every lyric text swapped
// for hand-written LRC / YRC (and a translation, a romanization), its uploader (`lyricUser`) dropped; the risk-control
// refusal and the ciphertext search answer are hand-written (they cannot be had on purpose). No song's lyrics or other
// written text of NetEase's are kept here. Each request is put through the relay's own check of the fallback's table
// (shared/lyricRelay.mjs), as the relay will: the fallback asks only what the relay lets through, with no header of its
// own. No network: the requests go to a fake.

const ID = '186016';

const SEARCH = 'https://music.163.com/api/cloudsearch/pc';
const LYRIC = 'https://music.163.com/api/song/lyric/v1';
const DETAIL = 'https://music.163.com/api/song/detail/';
const CHORUS = 'https://music.163.com/api/song/chorus';

type Answers = Partial<Record<string, unknown>>;

const addressOf = (url: string) => {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
};

/** NetEase's fallback over a fake `env.request` that answers by address, and the requests it was given. */
const fakeNetease = (answers: Answers, isPureMusicText?: (text: string) => boolean) => {
    const requests: FallbackRequest[] = [];
    const request = vi.fn(async (sent: FallbackRequest) => {
        requests.push(sent);
        const address = addressOf(sent.url);
        if (!(address in answers)) throw new Error(`no answer for ${address}`);
        const answer = answers[address];
        return { status: 200, text: typeof answer === 'string' ? answer : JSON.stringify(answer) };
    });
    return { netease: createFallback({ request, ...(isPureMusicText ? { isPureMusicText } : {}) }), requests, request };
};

const queryOf = (request: FallbackRequest) => Object.fromEntries(new URL(request.url).searchParams);

/** What the relay does with the request: refuses it, or sends it on with these headers. */
const throughRelay = (request: FallbackRequest) => {
    const method = request.method ?? 'GET';
    const rule = findLyricFallbackRule(request.url, method, ['netease']);
    if (!rule) return { ok: false as const, reason: 'no rule' };
    const body = lyricFallbackBody(rule, request.body);
    if (!body.ok) return body;
    const sent = Object.entries(request.headers ?? {});
    const read = (name: string) => sent.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
    return { ok: true as const, headers: lyricFallbackUpstreamHeaders(rule, read, method) as Record<string, string> };
};

const BROWSER_HEADERS = {
    Referer: 'https://music.163.com/',
    'User-Agent': expect.stringMatching(/^Mozilla\/5\.0 .* Chrome\/[\d.]+ Safari\/[\d.]+$/),
};

const expectRelayed = (request: FallbackRequest) => {
    const relayed = throughRelay(request);
    expect(relayed.ok, request.url).toBe(true);
    // The table's fixed headers only: a browser's User-Agent and NetEase's Referer, nothing of the fallback's own.
    expect(relayed.ok && relayed.headers).toEqual(BROWSER_HEADERS);
    expect(request.headers).toBeUndefined();
    expect(request.body).toBeUndefined();
};

describe('the NetEase fallback', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('searches NetEase\'s plain-text web search, and the relay sends it on with the table\'s headers only', async () => {
        const { netease, requests } = fakeNetease({ [SEARCH]: searchAnswer });
        await netease.search('  晴天 周杰伦  ', 3);

        expect(requests).toHaveLength(1);
        expect(addressOf(requests[0].url)).toBe(SEARCH);
        expect(queryOf(requests[0])).toEqual({ s: '晴天 周杰伦', type: '1', limit: '3', offset: '0' });
        expectRelayed(requests[0]);
    });

    it('reads the search\'s songs with NetEase\'s id as decimal text', async () => {
        const songs = await fakeNetease({ [SEARCH]: searchAnswer }).netease.search('晴天', 30);
        expect(songs.map(song => [song.id, song.title])).toEqual([
            [ID, '晴天'],
            ['2668397359', '晴天 (原唱 周杰伦)'],
            ['2653714443', '晴天 (女声版))'],
        ]);
        expect(songs[0]).toEqual({
            id: ID,
            title: '晴天',
            artists: [{ id: '6452', name: '周杰伦' }],
            album: { id: '18905', name: '叶惠美', coverUrl: 'https://p2.music.126.net/ZGffiDQZrGj5s_hnR1CNbg==/109951165566379710.jpg' },
            durationMs: 269_000,
            aliases: ['Sunny Day'],
        });
        // As the host keeps it: no other id beside NetEase's, which is the song's id and its media id.
        expect(toHostFallbackSong('netease', songs[0])).toMatchObject({
            id: ID,
            name: '晴天',
            aliases: ['Sunny Day'],
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: ID },
        });
    });

    it('caps a page at 100 and a query at 200 characters, and asks nothing for an empty query', async () => {
        const { netease, requests } = fakeNetease({ [SEARCH]: searchAnswer });
        await expect(netease.search('   ', 10)).resolves.toEqual([]);
        expect(requests).toHaveLength(0);
        await netease.search('x'.repeat(300), 500);
        expect(queryOf(requests[0])).toMatchObject({ s: 'x'.repeat(200), limit: '100' });
    });

    it('answers no songs where NetEase found none', async () => {
        const { netease } = fakeNetease({ [SEARCH]: { result: { songCount: 0 }, code: 200 } });
        await expect(netease.search('nothing at all', 5)).resolves.toEqual([]);
    });

    it.each([
        ['-460 (Cheating)', searchRisk, -460],
        ['-462 (a verification)', { code: -462, message: 'verify' }, -462],
        ['405 (asked too often)', { code: 405, message: 'busy' }, 405],
        ['429', { code: 429 }, 429],
    ])('throws a refusal by risk control, %s, as rate-limited, which the gate pauses the platform for', async (_name, answer, code) => {
        const refused = await fakeNetease({ [SEARCH]: answer }).netease.search('晴天', 5).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(FallbackError);
        expect(refused).toMatchObject({ kind: 'rate-limited', code });
        expect(lyricFallbackFailureOf(refused)).toBe('rate-limited');
    });

    it('throws an answer it cannot read (ciphertext, not JSON, another code) as invalid, which the gate does not pause for', async () => {
        for (const answer of [searchEncrypted, '<html></html>', { code: 301 }, { result: { songs: [] } }]) {
            const broken = await fakeNetease({ [SEARCH]: answer }).netease.search('晴天', 5).catch((error: unknown) => error);
            expect(broken).toMatchObject({ kind: 'invalid-response' });
            expect(lyricFallbackFailureOf(broken)).toBe('other');
        }
    });

    it('fetches a song\'s lyrics by its id, every track, with its chorus beside them, which the host parses word by word', async () => {
        const { netease, requests } = fakeNetease({ [SEARCH]: searchAnswer, [LYRIC]: lyricAnswer, [CHORUS]: chorusAnswer });
        const [song] = await netease.search('晴天', 3);
        const lyrics = await netease.lyrics(song);

        expect(requests.map(request => addressOf(request.url))).toEqual([SEARCH, LYRIC, CHORUS]);
        expect(queryOf(requests[1])).toEqual({ id: ID, lv: '-1', kv: '-1', tv: '-1', rv: '-1', yv: '1' });
        expect(queryOf(requests[2])).toEqual({ ids: `[${ID}]` });
        requests.slice(1).forEach(expectRelayed);

        expect(lyrics).toEqual({
            main: {
                format: 'lrc',
                text: lyricAnswer.lrc.lyric.trim(),
                translationText: lyricAnswer.tlyric.lyric.trim(),
                romanizationText: lyricAnswer.romalrc.lyric.trim(),
            },
            wordByWord: { format: 'yrc', text: lyricAnswer.yrc.lyric.trim(), translationText: lyricAnswer.ytlrc.lyric.trim() },
            // NetEase's chorus, in seconds.
            chorusRanges: [{ startTime: 84.498, endTime: 142.301 }],
        });

        const result = await toProviderResult(lyrics, 'netease fallback');
        expect(result.lyrics?.isWordByWord).toBe(true);
        // (The host puts an interlude mark of its own into the long gap before the chorus.)
        const sung = result.lyrics?.lines.filter(line => /\w/.test(line.fullText)) ?? [];
        // The word-timed track's own translation; the line-timed track's romanization, lent to it by the host.
        expect(sung.map(line => [line.startTime, line.fullText, line.translation, line.romanization])).toEqual([
            [1, 'Hello world', '你好，世界（逐字）', 'he lo'],
            [3, 'Second line', '第二行（逐字）', 'se kon'],
            [85, 'Chorus line', '副歌这一行（逐字）', 'ko ra'],
        ]);
        expect(result.chorusRanges).toEqual([{ startTime: 84.498, endTime: 142.301 }]);
    });

    it('takes the line-timed track alone where NetEase has no word-timed one, an enhanced LRC as one', async () => {
        const { yrc: _yrc, ytlrc: _ytlrc, ...lrcOnly } = lyricAnswer;
        const { netease } = fakeNetease({ [LYRIC]: lrcOnly, [CHORUS]: chorusNone });
        await expect(netease.lyrics({ id: ID, title: '晴天', artists: [] })).resolves.toEqual({
            main: {
                format: 'lrc',
                text: lyricAnswer.lrc.lyric.trim(),
                translationText: lyricAnswer.tlyric.lyric.trim(),
                romanizationText: lyricAnswer.romalrc.lyric.trim(),
            },
        });
        const enhanced = '[00:01.000]<00:01.000>Hello <00:02.000>world';
        const { netease: withEnhanced } = fakeNetease({ [LYRIC]: { code: 200, lrc: { lyric: enhanced } }, [CHORUS]: chorusNone });
        await expect(withEnhanced.lyrics({ id: ID, title: '晴天', artists: [] })).resolves.toEqual({ main: { format: 'enhanced-lrc', text: enhanced } });
    });

    it('fetches the lyrics of a host song it found, or one the host kept, by NetEase\'s id', async () => {
        const { netease, requests } = fakeNetease({ [SEARCH]: searchAnswer, [LYRIC]: lyricNone, [CHORUS]: chorusNone });
        const [found] = await netease.search('晴天', 3);
        await netease.lyrics(toFallbackSong(toHostFallbackSong('netease', found)));
        // A song an older build kept, its id a number.
        await netease.lyrics(toFallbackSong({ id: 186016, name: '晴天', artists: [], album: { id: 0, name: '' }, durationMs: 0 } as never));
        expect(requests.filter(request => addressOf(request.url) === LYRIC).map(request => queryOf(request).id)).toEqual([ID, ID]);
    });

    it('answers none where NetEase has no lyric, or the song has no id it takes, without asking for the latter', async () => {
        const none = fakeNetease({ [LYRIC]: lyricNone, [CHORUS]: chorusNone });
        await expect(none.netease.lyrics({ id: ID, title: '晴天', artists: [] })).resolves.toBeNull();
        await expect(none.netease.lyrics({ id: ID, title: '晴天', artists: [] })).resolves.toBeNull();
        expect(none.requests.map(request => addressOf(request.url))).toEqual([LYRIC, CHORUS, LYRIC, CHORUS]);
        for (const id of ['', 'abc', '0', '-1', '1.5', '0039MnYb0qxYhV', '99999999999999999999']) {
            await expect(none.netease.lyrics({ id, title: '晴天', artists: [] })).resolves.toBeNull();
        }
        expect(none.requests).toHaveLength(4);
        const nolyric = fakeNetease({ [LYRIC]: { nolyric: true, code: 200 }, [CHORUS]: chorusNone });
        await expect(nolyric.netease.lyrics({ id: ID, title: '晴天', artists: [] })).resolves.toBeNull();
        const empty = fakeNetease({ [LYRIC]: { code: 200, lrc: { lyric: '' } }, [CHORUS]: chorusNone });
        await expect(empty.netease.lyrics({ id: ID, title: '晴天', artists: [] })).resolves.toBeNull();
    });

    it('answers an instrumental as pure music with no tracks, by NetEase\'s flag or the host\'s rule, without a chorus', async () => {
        const notice = '[00:00.000]纯音乐，请欣赏';
        const flagged = fakeNetease({ [LYRIC]: { code: 200, pureMusic: true, lrc: { lyric: notice } }, [CHORUS]: chorusAnswer });
        await expect(flagged.netease.lyrics({ id: ID, title: 'x', artists: [] })).resolves.toEqual({ isPureMusic: true });
        const byText = fakeNetease({ [LYRIC]: { code: 200, lrc: { lyric: notice } }, [CHORUS]: chorusAnswer }, text => isPureMusicLyricText(text));
        await expect(byText.netease.lyrics({ id: ID, title: 'x', artists: [] })).resolves.toEqual({ isPureMusic: true });
        // Without the host's rule, it is a lyric like any other.
        const ruleless = fakeNetease({ [LYRIC]: { code: 200, lrc: { lyric: notice } }, [CHORUS]: chorusNone });
        expect((await ruleless.netease.lyrics({ id: ID, title: 'x', artists: [] }))?.isPureMusic).toBeUndefined();
        // Pure music is read before "none": flagged so, it is pure music beside `nolyric` too; `nolyric` alone is none,
        // and so is the "none yet" placeholder under the host's rule.
        const flaggedNone = fakeNetease({ [LYRIC]: { code: 200, nolyric: true, pureMusic: true }, [CHORUS]: chorusNone });
        await expect(flaggedNone.netease.lyrics({ id: ID, title: 'x', artists: [] })).resolves.toEqual({ isPureMusic: true });
        const placeholder = fakeNetease({ [LYRIC]: lyricNone, [CHORUS]: chorusNone }, text => isPureMusicLyricText(text));
        await expect(placeholder.netease.lyrics({ id: ID, title: 'x', artists: [] })).resolves.toBeNull();
    });

    it('keeps the lyric where only its chorus fails, and throws NetEase\'s risk control on the lyric itself', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const noChorus = fakeNetease({ [LYRIC]: lyricAnswer, [CHORUS]: searchRisk });
        const lyrics = await noChorus.netease.lyrics({ id: ID, title: '晴天', artists: [] });
        expect(lyrics?.wordByWord).toMatchObject({ format: 'yrc' });
        expect(lyrics?.chorusRanges).toBeUndefined();

        const refused = await fakeNetease({ [LYRIC]: searchRisk, [CHORUS]: chorusAnswer }).netease.lyrics({ id: ID, title: '晴天', artists: [] })
            .catch((error: unknown) => error);
        expect(refused).toMatchObject({ kind: 'rate-limited', code: -460 });
    });

    it('waits for the chorus 1.5 s at most once the lyric is in hand', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            const answered = (answer: unknown) => Promise.resolve({ status: 200, text: JSON.stringify(answer) });
            const netease = createFallback({
                request: sent => (addressOf(sent.url) === CHORUS ? new Promise(() => {}) : answered(lyricAnswer)),
            });
            let lyrics: Awaited<ReturnType<typeof netease.lyrics>> | undefined;
            void netease.lyrics({ id: ID, title: '晴天', artists: [] }).then((value) => { lyrics = value; });
            await vi.advanceTimersByTimeAsync(1_499);
            expect(lyrics).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(lyrics?.wordByWord).toMatchObject({ format: 'yrc' });
            expect(lyrics?.chorusRanges).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it('waits for the chorus only as long as the call has left under the gate\'s limit, where the lyric was slow', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            // The lyric answers after 4 s: 0.5 s of the 4.5 s the call keeps for itself are left for the chorus.
            const slowLyric = () => new Promise<{ status: number; text: string }>((resolve) => {
                setTimeout(() => resolve({ status: 200, text: JSON.stringify(lyricAnswer) }), 4_000);
            });
            const netease = createFallback({
                request: sent => (addressOf(sent.url) === CHORUS ? new Promise(() => {}) : slowLyric()),
            });
            let lyrics: Awaited<ReturnType<typeof netease.lyrics>> | undefined;
            void netease.lyrics({ id: ID, title: '晴天', artists: [] }).then((value) => { lyrics = value; });
            await vi.advanceTimersByTimeAsync(4_499);
            expect(lyrics).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(lyrics?.wordByWord).toMatchObject({ format: 'yrc' });
            expect(lyrics?.chorusRanges).toBeUndefined();

            // A lyric later than that does not wait at all.
            const slower = createFallback({
                request: sent => (addressOf(sent.url) === CHORUS ? new Promise(() => {}) : new Promise((resolve) => {
                    setTimeout(() => resolve({ status: 200, text: JSON.stringify(lyricAnswer) }), 4_800);
                })),
            });
            let late: Awaited<ReturnType<typeof slower.lyrics>> | undefined;
            void slower.lyrics({ id: ID, title: '晴天', artists: [] }).then((value) => { late = value; });
            await vi.advanceTimersByTimeAsync(4_800);
            // Its wait is 0 ms (a timer of 0 ms fires after 1 ms), not the 1.5 s grace.
            await vi.advanceTimersByTimeAsync(1);
            expect(late?.wordByWord).toMatchObject({ format: 'yrc' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('reads a song\'s details by its id, none where NetEase has none, asking nothing for an id it cannot take', async () => {
        const { netease, requests } = fakeNetease({ [DETAIL]: detailAnswer });
        await expect(netease.detail(` ${ID} `)).resolves.toEqual({
            id: ID,
            title: '晴天',
            artists: [{ id: '6452', name: '周杰伦' }],
            album: { id: '18905', name: '叶惠美', coverUrl: 'https://p2.music.126.net/ZGffiDQZrGj5s_hnR1CNbg==/109951165566379710.jpg' },
            durationMs: 269_000,
            aliases: ['Sunny Day'],
        });
        expect(queryOf(requests[0])).toEqual({ ids: `[${ID}]` });
        expectRelayed(requests[0]);
        await expect(netease.detail('0039MnYb0qxYhV')).resolves.toBeNull();
        expect(requests).toHaveLength(1);
        await expect(fakeNetease({ [DETAIL]: detailNone }).netease.detail('1')).resolves.toBeNull();
    });

    it('reads a song\'s chorus by its id, none where it has none, and lends it to a source asked after it', async () => {
        const { netease, requests } = fakeNetease({ [CHORUS]: chorusAnswer });
        await expect(netease.chorus(ID)).resolves.toEqual([{ startTime: 84.498, endTime: 142.301 }]);
        expect(queryOf(requests[0])).toEqual({ ids: `[${ID}]` });
        expectRelayed(requests[0]);
        await expect(fakeNetease({ [CHORUS]: chorusNone }).netease.chorus(ID)).resolves.toEqual([]);
        await expect(netease.chorus('not an id')).resolves.toEqual([]);
        expect(requests).toHaveLength(1);
        const rateLimited = await fakeNetease({ [CHORUS]: searchRisk }).netease.chorus(ID).catch((error: unknown) => error);
        expect(rateLimited).toMatchObject({ kind: 'rate-limited' });

        expect(netease.sharesChorusRanges).toBe(true);
        expect(fallbackAccessOf(netease).sharesChorusRanges).toBe(true);
    });
});
