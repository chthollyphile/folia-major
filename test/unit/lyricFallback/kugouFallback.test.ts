// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FallbackError, type FallbackRequest } from '@folia/lyric-fallback';
import { createFallback } from '../../../packages/lyric-fallback/src/kugou';
import { md5 } from '../../../packages/lyric-fallback/src/kugou/md5';
import { findLyricFallbackRule, lyricFallbackBody, lyricFallbackUpstreamHeaders } from '../../../shared/lyricRelay.mjs';
import { lyricFallbackFailureOf } from '@/services/lyricFallback/gate';
import { fallbackAccessOf } from '@/services/lyricFallback/register';
import { toFallbackSong, toHostFallbackSong, toProviderResult } from '@/services/lyricFallback/toProviderResult';
import { isPureMusicLyricText } from '@/utils/lyrics/pureMusic';
import searchAnswer from './fixtures/kugou/search.json';
import searchRefused from './fixtures/kugou/search-refused.json';
import searchRisk from './fixtures/kugou/search-risk.json';
import backupAnswer from './fixtures/kugou/search-backup.json';
import candidatesAnswer from './fixtures/kugou/lyric-candidates.json';
import candidatesNone from './fixtures/kugou/lyric-candidates-none.json';
import lyricAnswer from './fixtures/kugou/lyric.json';
import chorusAnswer from './fixtures/kugou/chorus.json';
import chorusNone from './fixtures/kugou/chorus-none.json';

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

// test/unit/lyricFallback/kugouFallback.test.ts
// KuGou's anonymous fallback (packages/lyric-fallback/src/kugou/) against answers KuGou gave an anonymous client: the
// signed search, the backup search, the signed search's refusal of a wrong signature, the lyric search (a candidate, and
// none), the climax (a chorus, and none). Kept as recorded but for what no reading here needs: the lyric search's
// credits of the song's people and the uploader's name and id are emptied, its access key is made up. The lyric
// download is KuGou's answer with its content swapped for a hand-written KRC (with a translation and a romanization in
// its [language:] tag) encrypted as KuGou's are; the risk-control refusal is hand-written (it cannot be had on purpose).
// No song's lyrics or other written text of KuGou's are kept here. Each request is put through the relay's own check of
// the fallback's table (shared/lyricRelay.mjs), as the relay will: the fallback asks only what the relay lets through,
// and its headers go on to KuGou as it sent them. No network: the requests go to a fake.

const HASH = 'B3A52A7A958BF0AED0EBFBA2E9A818B7';

type Answers = Partial<Record<string, unknown>>;

const addressOf = (url: string) => {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
};

const SIGNED_SEARCH = 'http://complexsearch.kugou.com/v2/search/song';
const BACKUP_SEARCH = 'http://mobilecdn.kugou.com/api/v3/search/song';
const LYRIC_SEARCH = 'https://krcs.kugou.com/search';
const LYRIC_DOWNLOAD = 'https://lyrics.kugou.com/download';
const CLIMAX = 'https://expendablekmr.kugou.com/v1/audio_climax/audio';

/** KuGou's fallback over a fake `env.request` that answers by address, and the requests it was given. */
const fakeKugou = (answers: Answers, isPureMusicText?: (text: string) => boolean) => {
    const requests: FallbackRequest[] = [];
    const request = vi.fn(async (sent: FallbackRequest) => {
        requests.push(sent);
        const address = addressOf(sent.url);
        if (!(address in answers)) throw new Error(`no answer for ${address}`);
        const answer = answers[address];
        return { status: 200, text: typeof answer === 'string' ? answer : JSON.stringify(answer) };
    });
    return { kugou: createFallback({ request, ...(isPureMusicText ? { isPureMusicText } : {}) }), requests, request };
};

const queryOf = (request: FallbackRequest) => Object.fromEntries(new URL(request.url).searchParams);

/** What the relay does with the request: refuses it, or sends it on with these headers. */
const throughRelay = (request: FallbackRequest) => {
    const method = request.method ?? 'GET';
    const rule = findLyricFallbackRule(request.url, method, ['kugou']);
    if (!rule) return { ok: false as const, reason: 'no rule' };
    const body = lyricFallbackBody(rule, request.body);
    if (!body.ok) return body;
    const sent = Object.entries(request.headers ?? {});
    const read = (name: string) => sent.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
    return { ok: true as const, headers: lyricFallbackUpstreamHeaders(rule, read, method) as Record<string, string>, fixed: rule.headers as Record<string, string> };
};

const LYRIC_ANSWERS: Answers = {
    [SIGNED_SEARCH]: searchAnswer,
    [LYRIC_SEARCH]: candidatesAnswer,
    [LYRIC_DOWNLOAD]: lyricAnswer,
    [CLIMAX]: chorusAnswer,
};

describe('the KuGou fallback', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('signs its search as the Android client, and the relay sends it on with the very headers it gave', async () => {
        const { kugou, requests } = fakeKugou({ [SIGNED_SEARCH]: searchAnswer });
        await kugou.search('  晴天 - 周杰伦  ', 3);

        expect(requests).toHaveLength(1);
        const [sent] = requests;
        expect(addressOf(sent.url)).toBe(SIGNED_SEARCH);
        const query = queryOf(sent);
        // The title part of the query, a page of 3, as the anonymous Android client without an account.
        expect(query).toMatchObject({ keyword: '晴天', page: '1', pagesize: '3', userid: '0', token: '', appid: '3116', clientver: '11070' });
        // The signature: MD5 of the salt, the sorted parameters and the salt, by the same rule as KuGou's.
        const { signature, ...signed } = query;
        const salt = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
        const source = Object.keys(signed).sort().map(key => `${key}=${signed[key]}`).join('');
        expect(signature).toBe(createHash('md5').update(`${salt}${source}${salt}`).digest('hex'));
        expect(sent.headers).toMatchObject({ 'KG-CLIENTTIMEMS': expect.stringMatching(/^\d+$/), mid: query.mid });

        const relayed = throughRelay(sent);
        expect(relayed.ok).toBe(true);
        // Every header the fallback gave goes on as it gave it: passed by the table, or the table's own of the same value.
        expect(relayed.ok && relayed.headers).toEqual(sent.headers);
    });

    it('reads the search\'s songs as the KuGou source writes them', async () => {
        const songs = await fakeKugou({ [SIGNED_SEARCH]: searchAnswer }).kugou.search('晴天', 50);
        expect(songs.map(song => [song.id, song.title, song.data?.originalName])).toEqual([
            [HASH, '晴天', undefined],
            ['EB2CD30DD7258994F008E6DBDCE79024', '晴天 (Live)', '晴天'],
            ['76096C059B26EBAA16B482F921A07BE0', '晴天 (Live)', '晴天'],
        ]);
        expect(songs[0]).toEqual({
            id: HASH,
            title: '晴天',
            artists: [{ id: 'kugou-artist-0', name: '周杰伦', ref: false }],
            album: {
                id: '966846',
                name: '叶惠美',
                coverUrl: 'https://imge.kugou.com/stdmusic/1024/20230920/20230920142503632013.jpg',
            },
            durationMs: 269_000,
            lyricIds: { kugou: HASH },
            data: { hash: HASH, mixSongId: '32100650', catalogLookupId: '32100650', albumId: '966846' },
        });
    });

    it('takes the signed search\'s songs where its code is 0, 200 or none, whatever its status, as the KuGou source does', async () => {
        const { status: _status, error_code: _code, ...bare } = searchAnswer;
        for (const answer of [{ ...searchAnswer, status: 0, error_code: 200 }, bare]) {
            const { kugou, requests } = fakeKugou({ [SIGNED_SEARCH]: answer, [BACKUP_SEARCH]: backupAnswer });
            const songs = await kugou.search('晴天', 3);
            expect(songs.map(song => song.id)).toEqual([HASH, 'EB2CD30DD7258994F008E6DBDCE79024', '76096C059B26EBAA16B482F921A07BE0']);
            expect(requests).toHaveLength(1);
        }
    });

    it('caps a page at 100 and a keyword at 200 characters, and asks nothing for an empty query', async () => {
        const { kugou, requests } = fakeKugou({ [SIGNED_SEARCH]: searchAnswer });
        await expect(kugou.search('   ', 10)).resolves.toEqual([]);
        expect(requests).toHaveLength(0);
        await kugou.search('x'.repeat(300), 500);
        expect(queryOf(requests[0])).toMatchObject({ keyword: 'x'.repeat(200), pagesize: '100' });
    });

    it('asks the backup search where the signed one refuses or answers what is not one, and reads its songs alike', async () => {
        for (const refusal of [searchRefused, '<html></html>', { status: 1, error_code: 0, data: {} }]) {
            const { kugou, requests } = fakeKugou({ [SIGNED_SEARCH]: refusal, [BACKUP_SEARCH]: backupAnswer });
            const songs = await kugou.search('晴天 - 周杰伦', 2);
            expect(requests.map(request => addressOf(request.url))).toEqual([SIGNED_SEARCH, BACKUP_SEARCH]);
            expect(queryOf(requests[1])).toMatchObject({ keyword: '晴天', page: '1', pagesize: '2' });
            const relayed = throughRelay(requests[1]);
            expect(relayed.ok).toBe(true);
            expect(relayed.ok && relayed.headers).toEqual(relayed.ok && relayed.fixed);
            // KuGou gave three for two asked: two are kept.
            expect(songs.map(song => song.id)).toEqual([HASH, 'EB2CD30DD7258994F008E6DBDCE79024']);
        }
        const [song] = await fakeKugou({ [SIGNED_SEARCH]: searchRefused, [BACKUP_SEARCH]: backupAnswer }).kugou.search('晴天', 3);
        expect(song).toEqual({
            id: HASH,
            title: '晴天',
            artists: [{ id: 'kugou-artist-0-周杰伦', name: '周杰伦', ref: false }],
            album: {
                id: '966846',
                name: '叶惠美',
                coverUrl: 'https://imge.kugou.com/stdmusic/1024/20230920/20230920142503632013.jpg',
            },
            durationMs: 269_000,
            lyricIds: { kugou: HASH },
            data: { hash: HASH, albumAudioId: 32100650, catalogLookupId: 32100650, albumId: '966846' },
        });
    });

    it('throws a refusal by risk control as rate-limited, which the gate pauses the platform for, without the backup', async () => {
        const { kugou, requests } = fakeKugou({ [SIGNED_SEARCH]: searchRisk, [BACKUP_SEARCH]: backupAnswer });
        const refused = await kugou.search('晴天', 20).then(() => null, (error: unknown) => error);
        expect(refused).toBeInstanceOf(FallbackError);
        expect(refused).toMatchObject({ kind: 'rate-limited', code: 20028 });
        expect(lyricFallbackFailureOf(refused)).toBe('rate-limited');
        expect(requests).toHaveLength(1);
        // Said by its text alone, it is the same.
        const byText = await fakeKugou({ [SIGNED_SEARCH]: { status: 0, errcode: 1, errmsg: '本次请求需要验证' } }).kugou.search('a', 1)
            .catch((error: unknown) => error);
        expect(byText).toMatchObject({ kind: 'rate-limited' });
    });

    it('throws a backup answer that is not one as invalid, which the gate does not pause for', async () => {
        const broken = await fakeKugou({ [SIGNED_SEARCH]: searchRefused, [BACKUP_SEARCH]: { status: 0, errcode: 500 } }).kugou.search('a', 1)
            .catch((error: unknown) => error);
        expect(broken).toMatchObject({ kind: 'invalid-response', code: 500 });
        expect(lyricFallbackFailureOf(broken)).toBe('other');
        const notJson = await fakeKugou({ [SIGNED_SEARCH]: '', [BACKUP_SEARCH]: '<html>' }).kugou.search('a', 1).catch((error: unknown) => error);
        expect(notJson).toMatchObject({ kind: 'invalid-response' });
    });

    it('fetches a song\'s KRC by its hash, which the host parses word by word with its translation, romanization and chorus', async () => {
        const { kugou, requests } = fakeKugou(LYRIC_ANSWERS);
        const [song] = await kugou.search('晴天', 3);
        const lyrics = await kugou.lyrics(song);

        expect(requests.map(request => addressOf(request.url))).toEqual([SIGNED_SEARCH, LYRIC_SEARCH, LYRIC_DOWNLOAD, CLIMAX]);
        // The best candidate for the hash, narrowed by the song's length and catalogue id as the source asks it.
        expect(queryOf(requests[1])).toEqual({ ver: '1', man: 'no', client: 'mobi', hash: HASH, duration: '269000', album_audio_id: '32100650' });
        expect(queryOf(requests[2])).toEqual({
            ver: '1', client: 'pc', id: '274944371', accesskey: '0123456789ABCDEF0123456789ABCDEF', fmt: 'krc', charset: 'utf8',
        });
        expect(queryOf(requests[3])).toEqual({ data: JSON.stringify([{ hash: HASH }]) });
        requests.slice(1).forEach((request) => {
            const relayed = throughRelay(request);
            expect(relayed.ok).toBe(true);
            expect(relayed.ok && relayed.headers).toEqual(relayed.ok && relayed.fixed);
        });

        expect(lyrics?.main).toMatchObject({ format: 'krc' });
        expect(lyrics?.wordByWord).toBe(lyrics?.main);
        expect(lyrics?.wordByWord?.text).toContain('[1000,2000]<0,1000,0>Hello <1000,1000,0>world');
        // KuGou's climax, in seconds.
        expect(lyrics?.chorusRanges).toEqual([{ startTime: 84.17, endTime: 142.17 }]);

        const result = await toProviderResult(lyrics, 'kugou fallback');
        expect(result.lyrics?.isWordByWord).toBe(true);
        // (The host puts an interlude mark of its own into the long gap before the chorus.)
        const sung = result.lyrics?.lines.filter(line => /\w/.test(line.fullText)) ?? [];
        expect(sung.map(line => [line.startTime, line.fullText, line.translation, line.romanization])).toEqual([
            [1, 'Hello world', '你好，世界', 'he lo'],
            [3, 'Second line', '第二行', 'se kon'],
            [85, 'Chorus line', '副歌这一行', 'ko ra'],
        ]);
        expect(result.chorusRanges).toEqual([{ startTime: 84.17, endTime: 142.17 }]);
    });

    it('fetches the lyrics of a host song it found, or one the KuGou source found, by the hash it keeps', async () => {
        const { kugou, requests } = fakeKugou(LYRIC_ANSWERS);
        const [found] = await kugou.search('晴天', 3);
        await kugou.lyrics(toFallbackSong(toHostFallbackSong('kugou', found)));
        expect(queryOf(requests[1])).toMatchObject({ hash: HASH, album_audio_id: '32100650' });
    });

    it('answers a pure-music notice as pure music, by the host\'s rule, without a chorus', async () => {
        const notice = '[0,5000]<0,5000,0>纯音乐，请欣赏\n';
        const pure = { ...lyricAnswer, contenttype: 2, content: btoa(String.fromCharCode(...new TextEncoder().encode(notice))) };
        const { kugou, requests } = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: pure }, text => isPureMusicLyricText(text));
        const lyrics = await kugou.lyrics({ id: HASH, title: '晴天', artists: [] });
        expect(lyrics).toEqual({ main: { format: 'krc', text: notice }, wordByWord: { format: 'krc', text: notice }, isPureMusic: true });
        // The climax was asked beside the download; a notice goes without it.
        expect(requests.map(request => addressOf(request.url))).toEqual([LYRIC_SEARCH, LYRIC_DOWNLOAD, CLIMAX]);
        // Without the host's rule, it is a lyric like any other.
        const { kugou: ruleless } = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: pure });
        expect((await ruleless.lyrics({ id: HASH, title: '晴天', artists: [] }))?.isPureMusic).toBeUndefined();
    });

    it('answers none for a candidate the relay would not let the download of through, without asking it', async () => {
        const [candidate] = candidatesAnswer.candidates;
        for (const odd of [{ id: '27494x371' }, { id: '1'.repeat(21) }, { accesskey: '0123-4567' }, { accesskey: 'A'.repeat(65) }]) {
            const { kugou, requests } = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_SEARCH]: { ...candidatesAnswer, candidates: [{ ...candidate, ...odd }] } });
            await expect(kugou.lyrics({ id: HASH, title: '晴天', artists: [] })).resolves.toBeNull();
            expect(requests.map(request => addressOf(request.url))).toEqual([LYRIC_SEARCH]);
        }
    });

    it('leaves out of the lyric search a catalogue id that is not a number, and a length under a millisecond', async () => {
        const { kugou, requests } = fakeKugou({ [LYRIC_SEARCH]: candidatesNone });
        await kugou.lyrics({ id: HASH, title: '晴天', artists: [], durationMs: 0.4, data: { albumAudioId: '1 or 1' } });
        expect(queryOf(requests[0])).toEqual({ ver: '1', man: 'no', client: 'mobi', hash: HASH });
        expect(throughRelay(requests[0]).ok).toBe(true);
    });

    it('answers none where KuGou has no lyric, or the song has no hash to ask by', async () => {
        const none = fakeKugou({ [LYRIC_SEARCH]: candidatesNone });
        await expect(none.kugou.lyrics({ id: HASH, title: '晴天', artists: [] })).resolves.toBeNull();
        await expect(none.kugou.lyrics({ id: 'not a hash', title: '晴天', artists: [] })).resolves.toBeNull();
        expect(none.requests).toHaveLength(1);
        // No `duration` or catalogue id where the song has none.
        expect(queryOf(none.requests[0])).toEqual({ ver: '1', man: 'no', client: 'mobi', hash: HASH });

        const empty = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: { ...lyricAnswer, content: '' } });
        await expect(empty.kugou.lyrics({ id: HASH, title: '晴天', artists: [] })).resolves.toBeNull();
        // Tags only, no timed line: nothing the host could parse (the climax asked beside the download goes unused).
        const tags = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: { ...lyricAnswer, contenttype: 2, content: btoa('[ti:x]\n[ar:y]\n') } });
        await expect(tags.kugou.lyrics({ id: HASH, title: '晴天', artists: [] })).resolves.toBeNull();
        expect(tags.requests.map(request => addressOf(request.url))).toEqual([LYRIC_SEARCH, LYRIC_DOWNLOAD, CLIMAX]);
    });

    it('takes a lyric KuGou gives as plain LRC as a line-timed one', async () => {
        const lrc = '[00:01.00]Hello world\n[00:03.00]Second line\n';
        const { kugou } = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: { ...lyricAnswer, contenttype: 2, content: btoa(lrc) } });
        await expect(kugou.lyrics({ id: HASH, title: '晴天', artists: [] })).resolves.toEqual({ main: { format: 'lrc', text: lrc } });
    });

    it('asks the climax beside the download, and waits for it 1.5 s at most once the lyric is in hand', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            const requests: string[] = [];
            // A KRC given as plain text: no decryption to wait for, only the answers.
            const plainKrc = { ...lyricAnswer, contenttype: 2, content: btoa('[1000,2000]<0,1000,0>Hello <1000,1000,0>world\n') };
            const answers: Answers = { ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: plainKrc };
            const answered = (answer: unknown) => Promise.resolve({ status: 200, text: JSON.stringify(answer) });
            // The climax never answers.
            const kugou = createFallback({
                request: (sent) => {
                    const address = addressOf(sent.url);
                    requests.push(address);
                    return address === CLIMAX ? new Promise(() => {}) : answered(answers[address]);
                },
            });
            let lyrics: Awaited<ReturnType<typeof kugou.lyrics>> | undefined;
            void kugou.lyrics({ id: HASH, title: '晴天', artists: [] }).then((value) => { lyrics = value; });
            await vi.advanceTimersByTimeAsync(1_499);
            expect(requests).toEqual([LYRIC_SEARCH, LYRIC_DOWNLOAD, CLIMAX]);
            expect(lyrics).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(lyrics?.wordByWord).toMatchObject({ format: 'krc' });
            expect(lyrics?.chorusRanges).toBeUndefined();

            // A climax that answers within the time is taken.
            const late = createFallback({
                request: (sent) => {
                    const address = addressOf(sent.url);
                    if (address !== CLIMAX) return answered(answers[address]);
                    return new Promise(resolve => setTimeout(() => resolve({ status: 200, text: JSON.stringify(chorusAnswer) }), 1_000));
                },
            });
            let withChorus: Awaited<ReturnType<typeof late.lyrics>> | undefined;
            void late.lyrics({ id: HASH, title: '晴天', artists: [] }).then((value) => { withChorus = value; });
            await vi.advanceTimersByTimeAsync(1_000);
            expect(withChorus?.chorusRanges).toEqual([{ startTime: 84.17, endTime: 142.17 }]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the lyric where only its chorus fails, and throws a lyric that does not decrypt as invalid', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const noChorus = fakeKugou({ ...LYRIC_ANSWERS, [CLIMAX]: searchRisk });
        const lyrics = await noChorus.kugou.lyrics({ id: HASH, title: '晴天', artists: [] });
        expect(lyrics?.wordByWord).toMatchObject({ format: 'krc' });
        expect(lyrics?.chorusRanges).toBeUndefined();

        const broken = fakeKugou({ ...LYRIC_ANSWERS, [LYRIC_DOWNLOAD]: { ...lyricAnswer, content: btoa('krc1 not a lyric') } });
        const error = await broken.kugou.lyrics({ id: HASH, title: '晴天', artists: [] }).catch((thrown: unknown) => thrown);
        expect(error).toMatchObject({ kind: 'invalid-response' });
        const refused = await fakeKugou({ [LYRIC_SEARCH]: { status: 400, errcode: 400 } }).kugou.lyrics({ id: HASH, title: '晴天', artists: [] })
            .catch((thrown: unknown) => thrown);
        expect(refused).toMatchObject({ kind: 'invalid-response', code: 400 });
    });

    it('reads a song\'s chorus from KuGou\'s climax by its hash, none where it has none, and lends it to a source asked after it', async () => {
        const { kugou, requests } = fakeKugou({ [CLIMAX]: chorusAnswer });
        await expect(kugou.chorus(HASH.toLowerCase())).resolves.toEqual([{ startTime: 84.17, endTime: 142.17 }]);
        expect(queryOf(requests[0])).toEqual({ data: JSON.stringify([{ hash: HASH }]) });
        await expect(fakeKugou({ [CLIMAX]: chorusNone }).kugou.chorus(HASH)).resolves.toEqual([]);
        await expect(kugou.chorus('not a hash')).resolves.toEqual([]);
        expect(requests).toHaveLength(1);
        const rateLimited = await fakeKugou({ [CLIMAX]: searchRisk }).kugou.chorus(HASH).catch((error: unknown) => error);
        expect(rateLimited).toMatchObject({ kind: 'rate-limited' });

        expect(kugou.sharesChorusRanges).toBe(true);
        expect(fallbackAccessOf(kugou).sharesChorusRanges).toBe(true);
    });

    it('has no song lookup by id, and asks nothing for it', async () => {
        const { kugou, request } = fakeKugou({});
        await expect(kugou.detail(HASH)).resolves.toBeNull();
        expect(request).not.toHaveBeenCalled();
    });

    it('signs with an MD5 of the text\'s UTF-8 bytes', () => {
        for (const text of ['', 'a', 'abc', '晴天 周杰伦', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'ü'.repeat(200)]) {
            expect(md5(text)).toBe(createHash('md5').update(text, 'utf8').digest('hex'));
        }
    });
});
