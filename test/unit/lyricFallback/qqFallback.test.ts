// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FallbackError, type FallbackRequest } from '@folia/lyric-fallback';
import { createFallback } from '../../../packages/lyric-fallback/src/qq';
import { findLyricFallbackRule, lyricFallbackBody } from '../../../shared/lyricRelay.mjs';
import { lyricFallbackFailureOf } from '@/services/lyricFallback/gate';
import { toFallbackSong, toHostFallbackSong, toProviderResult } from '@/services/lyricFallback/toProviderResult';
import searchAnswer from './fixtures/qq/search.json';
import searchRefused from './fixtures/qq/search-risk.json';
import detailAnswer from './fixtures/qq/detail.json';
import detailNone from './fixtures/qq/detail-none.json';
import lyricAnswer from './fixtures/qq/lyric.json';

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

// test/unit/lyricFallback/qqFallback.test.ts
// QQ's anonymous fallback (packages/lyric-fallback/src/qq/) against answers QQ gave: the lite search, the song detail
// (found, and the empty shell of none) and the risk-control refusal were recorded from an anonymous lite client, with the
// text no reading here needs emptied: the search items' `content` (the song's lyrics and credits) and the detail's
// editorial blurb. The lyric answer is QQ's as recorded with its three hex fields swapped for hand-written QRC / LRC
// encrypted with the QRC key. No song's lyrics or other written text of QQ's are kept here. Each request is put through the relay's own check of the
// fallback's table (shared/lyricRelay.mjs), as the relay will: the fallback has to ask only what the relay lets through,
// with nothing in its client description the relay would drop. No network: the requests go to a fake.

const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

type Answers = Partial<Record<string, unknown>>;

/** QQ's fallback over a fake `env.request` that answers by the call's method, and the requests it was given. */
const fakeQq = (answers: Answers) => {
    const requests: FallbackRequest[] = [];
    const request = vi.fn(async (sent: FallbackRequest) => {
        requests.push(sent);
        const method = (JSON.parse(sent.body ?? '{}') as { request?: { method?: string } }).request?.method ?? '';
        if (!(method in answers)) throw new Error(`no answer for ${method}`);
        return { status: 200, text: JSON.stringify(answers[method]) };
    });
    return { qq: createFallback({ request }), requests, request };
};

const bodyOf = (request: FallbackRequest) => JSON.parse(request.body ?? '{}') as {
    comm: Record<string, unknown>;
    request: { module: string; method: string; param: Record<string, unknown> };
};

/** What the relay does with the request: refuses it, or sends this body on. */
const throughRelay = (request: FallbackRequest) => {
    const rule = findLyricFallbackRule(request.url, request.method ?? 'GET', ['qq']);
    if (!rule) return { ok: false as const, reason: 'no rule' };
    return lyricFallbackBody(rule, request.body);
};

describe('the QQ fallback', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('searches as the lite client, and every request fits the relay as it is sent', async () => {
        const { qq, requests } = fakeQq({ DoSearchForQQMusicLite: searchAnswer });
        const songs = await qq.search('  晴天  ', 50);

        expect(requests).toHaveLength(1);
        const [sent] = requests;
        expect(sent).toMatchObject({ url: MUSICU, method: 'POST', headers: { 'Content-Type': 'application/json' } });
        const body = bodyOf(sent);
        expect(body.request).toMatchObject({ module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicLite' });
        // Songs (7), one page of at most 20, the query trimmed.
        expect(body.request.param).toMatchObject({ query: '晴天', search_type: 7, num_per_page: 20, page_num: 1 });
        expect(body.comm).toMatchObject({ ct: 11, tmeAppID: 'qqmusiclight', uid: '0', udid: '0' });
        // The relay drops nothing of it: the body it sends on is the one sent.
        const relayed = throughRelay(sent);
        expect(relayed.ok).toBe(true);
        expect(relayed.ok && JSON.parse(relayed.body ?? '')).toEqual(body);

        expect(songs.map(song => [song.id, song.publicId, song.title])).toEqual([
            ['0039MnYb0qxYhV', '97773', '晴天'],
            ['0042rlGx2WHBrG', '548046023', '晴天 (深情版)'],
            ['0027oMO61wWi55', '718475', '发如雪'],
        ]);
        expect(songs[0]).toEqual({
            id: '0039MnYb0qxYhV',
            publicId: '97773',
            title: '晴天',
            artists: [{ id: '0025NhlN2yWrP4', name: '周杰伦' }],
            album: {
                id: '000MkMni19ClKG',
                name: '叶惠美',
                coverUrl: 'https://y.gtimg.cn/music/photo_new/T002R300x300M000000MkMni19ClKG.jpg?max_age=2592000',
            },
            durationMs: 269_000,
            lyricIds: { qq: '0039MnYb0qxYhV' },
            data: { songId: 97773, songMid: '0039MnYb0qxYhV', albumMid: '000MkMni19ClKG' },
        });
        // The plain name beside a title with a version in brackets is kept, as the QQ source keeps it.
        expect(songs[1].data).toMatchObject({ originalName: '晴天' });
    });

    it('asks nothing for an empty query, and caps the query at 60 characters', async () => {
        const { qq, requests } = fakeQq({ DoSearchForQQMusicLite: searchAnswer });
        await expect(qq.search('   ', 10)).resolves.toEqual([]);
        expect(requests).toHaveLength(0);
        await qq.search('x'.repeat(80), 5);
        expect(bodyOf(requests[0]).request.param).toMatchObject({ query: 'x'.repeat(60), num_per_page: 5 });
    });

    it('throws a refusal by risk control as rate-limited, which the gate pauses the platform for', async () => {
        const { qq } = fakeQq({ DoSearchForQQMusicLite: searchRefused });
        const refused = await qq.search('晴天 周杰伦', 20).then(() => null, (error: unknown) => error);
        expect(refused).toBeInstanceOf(FallbackError);
        expect(refused).toMatchObject({ kind: 'rate-limited', code: 2001 });
        expect(lyricFallbackFailureOf(refused)).toBe('rate-limited');
    });

    it('throws an answer that is not musicu\'s, or another code, as invalid, which the gate does not pause for', async () => {
        const notMusicu = await fakeQq({ DoSearchForQQMusicLite: '<html></html>' }).qq.search('a', 1).catch((error: unknown) => error);
        expect(notMusicu).toMatchObject({ kind: 'invalid-response' });
        const other = await fakeQq({ DoSearchForQQMusicLite: { code: 0, request: { code: 500001 } } }).qq.search('a', 1).catch((error: unknown) => error);
        expect(other).toMatchObject({ kind: 'invalid-response', code: 500001 });
        expect(lyricFallbackFailureOf(other)).toBe('other');
        const outer = await fakeQq({ DoSearchForQQMusicLite: { code: 2001, request: { code: 0 } } }).qq.search('a', 1).catch((error: unknown) => error);
        expect(outer).toMatchObject({ kind: 'rate-limited', code: 2001 });
        // The whole answer refused by risk control, with no call's answer in it: rate-limited still.
        const bare = await fakeQq({ DoSearchForQQMusicLite: { code: 2001 } }).qq.search('a', 1).catch((error: unknown) => error);
        expect(bare).toMatchObject({ kind: 'rate-limited', code: 2001 });
        expect(lyricFallbackFailureOf(bare)).toBe('rate-limited');
    });

    it('leaves out a search item with neither a songmid nor a songid', async () => {
        const items = (searchAnswer.request.data.body.item_song as unknown[]).slice(0, 1);
        const answer = { ...searchAnswer, request: { ...searchAnswer.request, data: { ...searchAnswer.request.data, body: {
            ...searchAnswer.request.data.body, item_song: [{ name: 'No ids', singer: [] }, ...items],
        } } } };
        const songs = await fakeQq({ DoSearchForQQMusicLite: answer }).qq.search('晴天', 20);
        expect(songs.map(song => song.id)).toEqual(['0039MnYb0qxYhV']);
    });

    it('reads a song by its numeric songid or its songmid, and none from the empty shell', async () => {
        const found = fakeQq({ get_song_detail_yqq: detailAnswer });
        const byId = await found.qq.detail('97773');
        expect(byId).toMatchObject({ id: '0039MnYb0qxYhV', publicId: '97773', title: '晴天', durationMs: 269_000 });
        await found.qq.detail('0039MnYb0qxYhV');
        expect(found.requests.map(request => bodyOf(request).request.param)).toEqual([
            { song_type: 0, song_id: 97773 },
            { song_type: 0, song_mid: '0039MnYb0qxYhV' },
        ]);
        found.requests.forEach(request => expect(throughRelay(request).ok).toBe(true));

        const none = fakeQq({ get_song_detail_yqq: detailNone });
        await expect(none.qq.detail('00000000000000')).resolves.toBeNull();
        await expect(none.qq.detail('  ')).resolves.toBeNull();
        expect(none.requests).toHaveLength(1);
    });

    it('fetches a song\'s QRC with its translation and romanization, which the host parses word by word', async () => {
        const { qq, requests } = fakeQq({ DoSearchForQQMusicLite: searchAnswer, GetPlayLyricInfo: lyricAnswer });
        const [song] = await qq.search('晴天', 3);
        const lyrics = await qq.lyrics(song);

        const param = bodyOf(requests[1]).request.param;
        expect(bodyOf(requests[1]).request).toMatchObject({ module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo' });
        expect(param).toMatchObject({ songID: 97773, qrc: 1, trans: 1, roma: 1, crypt: 1, interval: 269 });
        expect(atob(String(param.songName))).toBe(String.fromCharCode(...new TextEncoder().encode('晴天')));
        expect(throughRelay(requests[1]).ok).toBe(true);

        expect(lyrics?.main).toBeUndefined();
        expect(lyrics?.wordByWord).toMatchObject({ format: 'qrc' });
        expect(lyrics?.wordByWord?.text).toContain('[1000,2000]Hello (1000,1000)world(2000,1000)');
        expect(lyrics?.wordByWord?.translationText).toContain('[00:01.00]你好，世界');
        expect(lyrics?.wordByWord?.romanizationText).toContain('[3000,2000]se (3000,1000)kon(4000,1000)');

        const result = await toProviderResult(lyrics, 'qq fallback');
        expect(result.lyrics?.isWordByWord).toBe(true);
        expect(result.lyrics?.lines.map(line => [line.startTime, line.fullText, line.translation, line.romanization])).toEqual([
            [1, 'Hello world', '你好，世界', 'he lo'],
            [3, 'Second line', '第二行', 'se kon'],
        ]);
        // QQ gives no chorus ranges: the host finds the chorus from the text.
        expect(result.chorusRanges).toBeUndefined();
    });

    it('fetches the lyrics of a host song it found, or one the QQ source found, by the songid in its data', async () => {
        const { qq, requests } = fakeQq({ DoSearchForQQMusicLite: searchAnswer, GetPlayLyricInfo: lyricAnswer });
        const [found] = await qq.search('晴天', 3);
        await qq.lyrics(toFallbackSong(toHostFallbackSong('qq', found)));
        expect(bodyOf(requests[1]).request.param.songID).toBe(97773);
    });

    it('answers none where QQ has no lyric, or the song has no songid to ask by', async () => {
        const empty = { ...lyricAnswer, request: { ...lyricAnswer.request, data: { ...lyricAnswer.request.data, lyric: '', trans: '', roma: '' } } };
        const { qq, requests } = fakeQq({ GetPlayLyricInfo: empty });
        await expect(qq.lyrics({ id: '0039MnYb0qxYhV', title: '晴天', artists: [], data: { songId: 97773 } })).resolves.toBeNull();
        await expect(qq.lyrics({ id: '0039MnYb0qxYhV', title: '晴天', artists: [] })).resolves.toBeNull();
        expect(requests).toHaveLength(1);
        expect(await toProviderResult(null, 'qq fallback')).toMatchObject({ lyrics: null, isPureMusic: false });
    });

    it('throws a lyric that does not decrypt as invalid', async () => {
        const broken = { ...lyricAnswer, request: { ...lyricAnswer.request, data: { ...lyricAnswer.request.data, lyric: 'ABCD' } } };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const error = await fakeQq({ GetPlayLyricInfo: broken }).qq.lyrics({ id: 'm', title: 't', artists: [], data: { songId: 1 } })
            .catch((thrown: unknown) => thrown);
        expect(error).toMatchObject({ kind: 'invalid-response' });
    });

    it('has no chorus data, and asks nothing for it', async () => {
        const { qq, request } = fakeQq({});
        await expect(qq.chorus('97773')).resolves.toEqual([]);
        expect(request).not.toHaveBeenCalled();
        expect(qq.sharesChorusRanges).toBeUndefined();
    });
});
