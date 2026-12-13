// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import vercelLyricProxy from '../../../api-ts/lyric-proxy';
import builtLyricProxy from '../../../api/lyric-proxy.js';
import { handleLyricProxy } from '../../../worker/lyric-proxy';
import {
    LYRIC_RELAY_TABLE,
    findLyricFallbackRule,
    lyricFallbackBody,
    lyricFallbackQuery,
    lyricFallbackRelayPlatforms,
    relayLyricFallbackRequest,
} from '../../../shared/lyricRelay.mjs';
import { lyricFallbackPlatformsModuleCode, resolveLyricFallbackPlatforms } from '../../../dev/build/lyricFallbackPlatforms.mjs';
import { signedSearchRequest } from '../../../packages/lyric-fallback/src/kugou/requests';

// test/unit/services/lyricFallbackRelay.test.ts
// The lyric relay's fallback use (shared/lyricRelay.mjs, the table shared/lyricFallbackHosts.mjs) as each web relay runs
// it: Vercel's source in api-ts/, the file built from it in api/ (Vercel and the Docker backend), Cloudflare's in worker/.
// They let the same requests through, send only the table's headers on, and drop the page's credentials in either use.
// The dev server's relay (dev/lyricRelay/devLyricProxyPlugin.mjs) calls the same shared function and is loaded in
// test/unit/services/lyricProxyRelays.test.ts (the unmarked use); the desktop's has its own test
// (test/unit/electron/lyricFallbackRelay.test.ts). A fake fetch records what would leave; nothing does.

const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const call = (module: string, method: string) => ({ module, method, param: {} });
const musicuBody = (...calls: Array<ReturnType<typeof call>>) => JSON.stringify({
    comm: { ct: 11, tmeAppID: 'qqmusiclight', uid: '0' },
    ...Object.fromEntries(calls.map((one, index) => [index === 0 ? 'request' : `req_${index}`, one])),
});
const QQ_SEARCH = musicuBody(call('music.search.SearchCgiService', 'DoSearchForQQMusicLite'));
const QQ_VKEY = musicuBody(call('music.vkey.GetVkey', 'UrlGetVkey'));
const KRC_SEARCH = 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi&hash=ABC';
const COMPLEX_SEARCH = signedSearchRequest('晴天', 1, 10, 1_700_000_000_000).url;
const NETEASE_LYRIC = 'https://music.163.com/api/song/lyric/v1?id=186016&lv=-1&kv=-1&tv=-1&rv=-1&yv=1';
const NETEASE_SEARCH = 'https://music.163.com/api/cloudsearch/pc';
const searchOf = (query: string) => `${NETEASE_SEARCH}?${query}`;

type Recorded = { url: string; init: RequestInit };

const recordFetch = (answer: () => Response = () => new Response('{"code":0}', {
    status: 200,
    headers: { 'content-type': 'text/html', 'set-cookie': 'platform=1' },
})) => {
    const requests: Recorded[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), init: init ?? {} });
        return answer();
    });
    vi.stubGlobal('fetch', fetchMock);
    return { requests, fetchMock };
};

const recordingResponse = () => {
    const recorded: { headers: Record<string, string>; status?: number; sent?: unknown } = { headers: {} };
    const res = {
        setHeader: (key: string, value: string) => { recorded.headers[key.toLowerCase()] = value; },
        status: (code: number) => { recorded.status = code; return res; },
        send: (value: unknown) => { recorded.sent = value; return res; },
        json: (value: unknown) => { recorded.sent = value; return res; },
        end: () => res,
    };
    return { res, recorded };
};

const lower = (headers: RequestInit['headers']) => Object.fromEntries(Object.entries(headers as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]));

type Relayed = {
    status: number;
    relay: string | null;
    sentHeaders: Record<string, string> | null;
    fetched: number;
    fetchedUrl: string | null;
    fetchedBody: unknown;
    answerHeaders: Record<string, string>;
};

/** One request through a relay, as the page sends it: method, target, the page's headers and body; `use` marks the fallback. */
type RelayRunner = (request: { method: string; target: string; headers: Record<string, string>; body?: string; use?: string }) => Promise<Relayed>;

const vercel = (handler: (req: any, res: any) => Promise<unknown>): RelayRunner => async ({ method, target, headers, body, use }) => {
    const { requests } = recordFetch();
    const { res, recorded } = recordingResponse();
    await handler({
        method,
        query: { url: target, ...(use ? { use } : {}) },
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])),
        body: body === undefined ? undefined : JSON.parse(body),
    }, res);
    return {
        status: recorded.status ?? 0,
        relay: recorded.headers['x-folia-relay'] ?? null,
        sentHeaders: requests[0] ? lower(requests[0].init.headers) : null,
        fetched: requests.length,
        fetchedUrl: requests[0]?.url ?? null,
        fetchedBody: requests[0]?.init.body,
        answerHeaders: recorded.headers,
    };
};

const cloudflare: RelayRunner = async ({ method, target, headers, body, use }) => {
    const { requests } = recordFetch();
    const query = `url=${encodeURIComponent(target)}${use ? `&use=${use}` : ''}`;
    const response = await handleLyricProxy(new Request(`https://folia.example/api/lyric-proxy?${query}`, { method, headers, body }));
    const sent = requests[0]?.init.headers;
    return {
        status: response.status,
        relay: response.headers.get('x-folia-relay'),
        sentHeaders: sent ? (sent instanceof Headers ? Object.fromEntries(sent.entries()) : lower(sent)) : null,
        fetched: requests.length,
        fetchedUrl: requests[0]?.url ?? null,
        fetchedBody: requests[0]?.init.body,
        answerHeaders: Object.fromEntries(response.headers.entries()),
    };
};

const RELAYS: Array<[string, RelayRunner]> = [
    ['api-ts/lyric-proxy.ts', vercel(vercelLyricProxy)],
    ['api/lyric-proxy.js', vercel(builtLyricProxy)],
    ['worker/lyric-proxy.ts', cloudflare],
];

const PAGE_HEADERS = {
    'Content-Type': 'application/json',
    Cookie: 'site=secret',
    Authorization: 'Bearer secret',
    'X-Vercel-Protection-Bypass': 'secret',
    'User-Agent': 'the page',
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the fallback table', () => {
    const ALL = ['netease', 'qq', 'kugou'];
    it.each([
        ['POST', MUSICU, true],
        ['GET', MUSICU, false],
        ['POST', 'https://u.y.qq.com/cgi-bin/musicu.fcg/../vkey', false],
        ['POST', 'https://u.y.qq.com/cgi-bin/musicu.fcgX', false],
        ['POST', `${MUSICU}?data=x`, false],
        ['POST', 'http://u.y.qq.com/cgi-bin/musicu.fcg', false],
        ['POST', 'https://user:pass@u.y.qq.com/cgi-bin/musicu.fcg', false],
        ['GET', KRC_SEARCH, true],
        ['GET', 'https://krcs.kugou.com/searchx', false],
        ['GET', 'https://krcs.kugou.com/search/more', false],
        ['GET', COMPLEX_SEARCH, true],
        ['GET', COMPLEX_SEARCH.replace('&clientver=11070', '&clientver=11070&clientver=1'), false],
        ['GET', COMPLEX_SEARCH.replace('&appid=3116', '&appid=1005'), false],
        ['GET', COMPLEX_SEARCH.replace('&page=1', '&page=2'), false],
        ['GET', COMPLEX_SEARCH.replace(/&signature=[0-9a-f]+/, '&signature=x'), false],
        ['GET', `${COMPLEX_SEARCH}&callback=x`, false],
        ['GET', 'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&hash=ABC', false],
        ['GET', 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi&hash=abc', false],
        ['GET', 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi', false],
        ['GET', 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi&hash=ABC&duration=269000&album_audio_id=32100650', true],
        ['GET', 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi&hash=ABC&duration=0', false],
        ['GET', 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi&hash=ABC&album_audio_id=1%20or%201', false],
        ['GET', 'http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=x&page=1&pagesize=10&showtype=1', true],
        ['GET', 'http://mobilecdn.kugou.com/api/v3/search/song?format=jsonp&keyword=x&page=1&pagesize=10&showtype=1', false],
        ['GET', 'http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=x&page=2&pagesize=10&showtype=1', false],
        ['GET', 'https://lyrics.kugou.com/download?ver=1&client=pc&id=1&accesskey=ABC&fmt=krc&charset=utf8', true],
        ['GET', 'https://lyrics.kugou.com/download?ver=1&client=pc&id=1&accesskey=ABC&fmt=lrc&charset=utf8', false],
        ['GET', `https://expendablekmr.kugou.com/v1/audio_climax/audio?data=${encodeURIComponent('[{"hash":"ABC"}]')}`, true],
        ['GET', `https://expendablekmr.kugou.com/v1/audio_climax/audio?data=${encodeURIComponent('[{"hash":"ABC"},{"hash":"DEF"}]')}`, false],
        ['GET', 'https://complexsearch.kugou.com/v2/search/song', false],
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=abc', false],
        ['GET', 'https://y.gtimg.cn/music/photo_new/T002R300x300M000x.jpg', false],
        ['GET', NETEASE_LYRIC, true],
        ['GET', searchOf('s=x&type=1&limit=3&offset=0'), true],
        ['GET', 'https://music.163.com/api/song/detail/?ids=%5B186016%5D', true],
        ['GET', 'https://music.163.com/api/song/chorus?ids=%5B186016%5D', true],
        // NetEase's search only of songs, as the fallback asks it: no user, playlist or video search through a public relay.
        ['GET', searchOf('s=x&type=1002&limit=3&offset=0'), false],
        ['GET', searchOf('s=x&type=1000&limit=3&offset=0'), false],
        ['GET', searchOf('s=x&type=1&type=1002&limit=3&offset=0'), false],
        ['GET', searchOf('s=x&%74ype=1002&limit=3&offset=0'), false],
        ['GET', searchOf('s=x&limit=3&offset=0'), false],
        ['GET', searchOf('s=x&type=1&limit=3&offset=0&csrf_token=1'), false],
        ['GET', searchOf('s=x&type=1&limit=0&offset=0'), false],
        ['GET', searchOf('s=x&type=1&limit=101&offset=0'), false],
        ['GET', searchOf('s=x&type=1&limit=03&offset=0'), false],
        ['GET', searchOf('s=x&type=1&limit=3&offset=-1'), false],
        ['GET', searchOf('s=x&type=1&limit=3&offset=30'), false],
        ['GET', searchOf(`s=${'字'.repeat(200)}&type=1&limit=3&offset=0`), true],
        ['GET', searchOf(`s=${'字'.repeat(201)}&type=1&limit=3&offset=0`), false],
        ['GET', 'https://music.163.com/api/song/detail/?ids=%5B186016%2C1%5D', false],
        ['GET', `https://music.163.com/api/song/detail/?ids=%5B${'1'.repeat(21)}%5D`, false],
        ['GET', 'https://music.163.com/api/song/chorus?ids=186016', false],
        ['GET', 'https://music.163.com/api/song/lyric/v1?id=abc&lv=-1&kv=-1&tv=-1&rv=-1&yv=1', false],
        ['GET', 'https://music.163.com/api/song/lyric/v1?id=1e3&lv=-1&kv=-1&tv=-1&rv=-1&yv=1', false],
        ['GET', 'https://music.163.com/api/song/lyric/v1?id=186016&lv=0&kv=-1&tv=-1&rv=-1&yv=1', false],
        ['GET', 'https://music.163.com/api/song/lyric/v1?id=186016', false],
        ['POST', NETEASE_LYRIC, false],
        ['GET', 'http://music.163.com/api/song/lyric/v1?id=1', false],
        ['GET', 'https://interface.music.163.com/api/song/lyric/v1?id=1', false],
        ['GET', 'https://music.163.com/api/song/detail?ids=%5B1%5D', false],
        ['GET', 'https://music.163.com/api/song/lyric?id=1', false],
        ['GET', 'https://music.163.com/api/song/enhance/player/url?ids=%5B1%5D', false],
        ['GET', 'https://music.163.com/weapi/cloudsearch/get/web', false],
        ['GET', 'https://music.163.com/api/search/get/web?s=x', false],
        // An escape in the path, which a gateway may decode into another path: none passes, whatever it spells.
        ['POST', 'https://u.y.qq.com/cgi-bin/musicu.fcg/..%2f..%2fapp/x', false],
        ['GET', 'https://lyrics.kugou.com/download/..%2F..%2Fsecret', false],
        ['GET', 'https://krcs.kugou.com/search/..%5C..%5Cadmin', false],
        ['GET', 'https://krcs.kugou.com/search/%2e%2e/admin', false],
        ['GET', 'https://krcs.kugou.com/%73earch', false],
        ['GET', 'not a url', false],
    ])('%s %s: let through %s', (method, url, allowed) => {
        // The URL parser folds `..` away before the path is matched: what goes out is what was matched.
        expect(findLyricFallbackRule(url, method, ALL) !== null).toBe(allowed);
    });

    it('lets through musicu only the calls the QQ fallback makes', () => {
        const rule = findLyricFallbackRule(MUSICU, 'POST', ALL)!;
        const refused = (text: string | undefined) => !lyricFallbackBody(rule, text).ok;
        expect(refused(QQ_SEARCH)).toBe(false);
        expect(refused(musicuBody(
            call('music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo'),
            call('music.pf_song_detail_svr', 'get_song_detail_yqq'),
        ))).toBe(false);
        expect(refused(QQ_VKEY)).toBe(true);
        expect(refused(musicuBody(call('music.search.SearchCgiService', 'DoSearchForQQMusicLite'), call('music.vkey.GetVkey', 'UrlGetVkey')))).toBe(true);
        expect(refused(JSON.stringify({ comm: {} }))).toBe(true);
        expect(refused(JSON.stringify({ request: { ...call('music.search.SearchCgiService', 'DoSearchForQQMusicLite'), url: 'x' } }))).toBe(true);
        expect(refused('[1]')).toBe(true);
        expect(refused('data=1')).toBe(true);
        expect(refused(undefined)).toBe(true);
        expect(lyricFallbackBody(findLyricFallbackRule(KRC_SEARCH, 'GET', ALL)!, undefined)).toEqual({ ok: true, body: undefined });
    });

    it('sends the musicu body as it read it, written out again: a key given twice or spelled with escapes cannot differ there', () => {
        const rule = findLyricFallbackRule(MUSICU, 'POST', ALL)!;
        const search = JSON.stringify(call('music.search.SearchCgiService', 'DoSearchForQQMusicLite'));
        const vkey = JSON.stringify(call('music.vkey.GetVkey', 'UrlGetVkey'));
        // The last of two equal keys is the one read and the one sent; the vkey call never goes on.
        const twice = lyricFallbackBody(rule, `{"req":${vkey},"req":${search}}`);
        expect(twice).toEqual({ ok: true, body: `{"req":${search}}` });
        // A vkey call given second wins the read, and is refused.
        expect(lyricFallbackBody(rule, `{"req":${search},"req":${vkey}}`).ok).toBe(false);
        // Nested twice: the module read is the one checked and the one sent.
        const nested = lyricFallbackBody(rule, '{"req":{"module":"music.vkey.GetVkey","module":"music.search.SearchCgiService","method":"DoSearchForQQMusicLite"}}');
        expect(nested).toEqual({ ok: true, body: '{"req":{"module":"music.search.SearchCgiService","method":"DoSearchForQQMusicLite"}}' });
        // Escaped names are read as what they spell, and go on spelled plainly.
        const escaped = lyricFallbackBody(rule, '{"\\u0072eq":{"\\u006dodule":"music.search.SearchCgiService","method":"DoSearchForQQMusicLite"}}');
        expect(escaped).toEqual({ ok: true, body: '{"req":{"module":"music.search.SearchCgiService","method":"DoSearchForQQMusicLite"}}' });
    });

    it('keeps of musicu\'s comm only the anonymous lite client\'s keys, and its ids only as 0', () => {
        const rule = findLyricFallbackRule(MUSICU, 'POST', ALL)!;
        const checked = lyricFallbackBody(rule, JSON.stringify({
            comm: { ct: 11, cv: '1003006', tmeAppID: 'qqmusiclight', uid: '0', udid: '12345', authst: 'secret', qq: '10001', uin: '10001', psrf_qqaccess_token: 't' },
            request: call('music.search.SearchCgiService', 'DoSearchForQQMusicLite'),
        }));
        expect(checked.ok).toBe(true);
        const sent = JSON.parse((checked as { body: string }).body) as { comm: Record<string, unknown> };
        expect(sent.comm).toEqual({ ct: 11, cv: '1003006', tmeAppID: 'qqmusiclight', uid: '0' });
    });

    it('lets a platform through only while the deployment carries it', () => {
        expect(findLyricFallbackRule(MUSICU, 'POST', ['kugou'])).toBeNull();
        expect(findLyricFallbackRule(KRC_SEARCH, 'GET', ['kugou'])).not.toBeNull();
    });

    it('bounds every query parameter a rule takes: a known constraint at least, a pattern without a position kept', () => {
        for (const rule of LYRIC_RELAY_TABLE.rules) {
            for (const [name, spec] of Object.entries(rule.query ?? {})) {
                expect(Object.keys(spec).filter(key => !['values', 'int', 'pattern', 'maxLength', 'optional'].includes(key)), name).toEqual([]);
                expect(Boolean(spec.values || spec.int || spec.pattern || spec.maxLength !== undefined), name).toBe(true);
                if (spec.pattern) expect([spec.pattern.global, spec.pattern.sticky], name).toEqual([false, false]);
            }
        }
    });

    it('matches a pattern against the whole value, however it is anchored, and refuses one with g or y', () => {
        const passes = (pattern: RegExp, value: string) => lyricFallbackQuery(
            { platform: 'x', origin: 'https://x.example', paths: ['/'], methods: ['GET'], query: { a: { pattern } } },
            new URL(`https://x.example/?a=${encodeURIComponent(value)}`),
        ).ok;
        expect(passes(/\d+/, '123')).toBe(true);
        expect(passes(/\d+/, '123x')).toBe(false);
        expect(passes(/\d+/, 'x123')).toBe(false);
        expect(passes(/^\d+|x/, '1x')).toBe(false);
        expect(passes(/\d+/g, '123')).toBe(false);
        expect(passes(/\d+/y, '123')).toBe(false);
    });

    it('names in every rule a platform the table knows, an origin and upper-case methods', () => {
        for (const rule of LYRIC_RELAY_TABLE.rules) {
            expect(LYRIC_RELAY_TABLE.platforms).toContain(rule.platform);
            expect(new URL(rule.origin).origin).toBe(rule.origin);
            rule.methods.forEach(method => expect(method).toBe(method.toUpperCase()));
        }
    });
});

describe.each(RELAYS)('the relay %s', (_file, relay) => {
    it('lets a fallback request in the table through with the table\'s headers and the page\'s Content-Type only', async () => {
        const answer = await relay({ method: 'POST', target: MUSICU, headers: PAGE_HEADERS, body: QQ_SEARCH, use: 'fallback' });

        expect(answer.status).toBe(200);
        expect(answer.relay).toBeNull();
        expect(answer.fetchedUrl).toBe(MUSICU);
        expect(answer.sentHeaders).toEqual({
            'content-type': 'application/json',
            referer: 'https://y.qq.com/',
            'user-agent': LYRIC_RELAY_TABLE.rules[0].headers?.['User-Agent'],
        });
    });

    it('passes on the headers a rule lists from the page (a signed search), and nothing else of the page\'s', async () => {
        const answer = await relay({
            method: 'GET',
            target: COMPLEX_SEARCH,
            headers: { mid: 'm1', 'KG-CLIENTTIMEMS': '123', Cookie: 'site=secret', 'X-Other': 'no' },
            use: 'fallback',
        });

        expect(answer.sentHeaders).toMatchObject({ mid: 'm1', 'kg-clienttimems': '123', 'x-router': 'complexsearch.kugou.com' });
        expect(answer.sentHeaders).not.toHaveProperty('cookie');
        expect(answer.sentHeaders).not.toHaveProperty('x-other');
    });

    it('answers the platform\'s body as plain text, not to be sniffed, without the platform\'s cookie', async () => {
        const answer = await relay({ method: 'GET', target: KRC_SEARCH, headers: {}, use: 'fallback' });

        expect(answer.answerHeaders['content-type']).toBe('text/plain; charset=utf-8');
        expect(answer.answerHeaders['x-content-type-options']).toBe('nosniff');
        expect(answer.answerHeaders).not.toHaveProperty('set-cookie');
    });

    // A page on another origin reads the relay's outcome only where it is exposed.
    it('exposes its own outcome header, on an answer of the platform\'s and on a refusal', async () => {
        const passed = await relay({ method: 'GET', target: KRC_SEARCH, headers: {}, use: 'fallback' });
        const refused = await relay({ method: 'GET', target: NETEASE_LYRIC, headers: {}, use: 'fallback' });

        expect(passed.answerHeaders['access-control-expose-headers']).toBe('X-Folia-Relay');
        expect([refused.relay, refused.answerHeaders['access-control-expose-headers']]).toEqual(['refused', 'X-Folia-Relay']);
    });

    it('sends the address as parsed, its query written out again from the values read, not the text the page gave', async () => {
        const answer = await relay({ method: 'GET', target: 'HTTPS://KRCS.KUGOU.COM:443/search?v%65r=1&man=n%6F&client=mobi&hash=ABC#x', headers: {}, use: 'fallback' });

        expect(answer.fetchedUrl).toBe(KRC_SEARCH);
    });

    it('sends a signed search\'s query as the page made it, its signature with it', async () => {
        const answer = await relay({ method: 'GET', target: COMPLEX_SEARCH, headers: {}, use: 'fallback' });

        expect([answer.status, answer.fetchedUrl]).toEqual([200, COMPLEX_SEARCH]);
    });

    it.each([
        `${COMPLEX_SEARCH}&callback=x`,
        'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&hash=ABC',
        `https://expendablekmr.kugou.com/v1/audio_climax/audio?data=${encodeURIComponent('[{"hash":"ABC"},{"hash":"DEF"}]')}`,
    ])('refuses %s, a query outside the table, without fetching', async (target) => {
        const answer = await relay({ method: 'GET', target, headers: {}, use: 'fallback' });

        expect([answer.status, answer.relay, answer.fetched]).toEqual([403, 'refused', 0]);
    });

    it('refuses a musicu call the table does not list (a play address\'s vkey), without fetching', async () => {
        const answer = await relay({ method: 'POST', target: MUSICU, headers: { 'Content-Type': 'application/json' }, body: QQ_VKEY, use: 'fallback' });

        expect([answer.status, answer.relay, answer.fetched]).toEqual([403, 'refused', 0]);
    });

    it.each([
        'https://u.y.qq.com/cgi-bin/musicu.fcg/..%2f..%2fapp/x',
        'https://lyrics.kugou.com/download/..%2F..%2Fsecret',
        'https://krcs.kugou.com/search/..%5C..%5Cadmin',
        'https://krcs.kugou.com/search/%2E%2E/admin',
    ])('refuses %s, an escape in the path, without fetching', async (target) => {
        const answer = await relay({ method: target.includes('musicu') ? 'POST' : 'GET', target, headers: { 'Content-Type': 'application/json' }, body: target.includes('musicu') ? QQ_SEARCH : undefined, use: 'fallback' });

        expect([answer.status, answer.relay, answer.fetched]).toEqual([403, 'refused', 0]);
    });

    it.each([
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=abc'],
        ['GET', MUSICU],
        ['GET', 'https://example.com/'],
    ])('refuses a fallback %s %s outside the table, marked as its own answer, without fetching', async (method, target) => {
        const answer = await relay({ method, target, headers: {}, use: 'fallback' });

        expect(answer.status).toBe(403);
        expect(answer.relay).toBe('refused');
        expect(answer.fetched).toBe(0);
    });

    it('refuses NetEase on the public web site (the default where nothing says otherwise), without fetching', async () => {
        const answer = await relay({ method: 'GET', target: NETEASE_LYRIC, headers: {}, use: 'fallback' });

        expect([answer.status, answer.relay, answer.fetched]).toEqual([403, 'refused', 0]);
    });

    it('refuses NetEase unmarked too: its host is not on the relay\'s own list', async () => {
        const answer = await relay({ method: 'GET', target: NETEASE_LYRIC, headers: {} });

        expect(answer.status).toBe(403);
        expect(answer.fetched).toBe(0);
    });

    it('drops the page\'s credentials from a request that is not the fallback\'s too', async () => {
        const answer = await relay({ method: 'GET', target: 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=ABC', headers: PAGE_HEADERS });

        expect(answer.status).toBe(200);
        expect(answer.sentHeaders).not.toHaveProperty('cookie');
        expect(answer.sentHeaders).not.toHaveProperty('authorization');
        expect(answer.sentHeaders).not.toHaveProperty('x-vercel-protection-bypass');
    });
});

describe.each(RELAYS.slice(0, 2))('the relay %s in the Docker backend', (_file, relay) => {
    it('lets NetEase through with the table\'s headers only (a browser\'s User-Agent, NetEase\'s Referer)', async () => {
        vi.stubEnv('APP_RELEASE_CHANNEL', 'docker');
        try {
            const answer = await relay({ method: 'GET', target: NETEASE_LYRIC, headers: PAGE_HEADERS, use: 'fallback' });

            expect([answer.status, answer.relay, answer.fetchedUrl]).toEqual([200, null, NETEASE_LYRIC]);
            expect(answer.sentHeaders).toEqual({
                referer: 'https://music.163.com/',
                'user-agent': LYRIC_RELAY_TABLE.rules.find(rule => rule.platform === 'netease')?.headers?.['User-Agent'],
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    // A self-hosted relay is public: it must not answer NetEase's user, playlist or video searches, nor any address the
    // fallback does not make.
    it.each([
        searchOf('s=x&type=1002&limit=10&offset=0'),
        searchOf('s=x&type=1&limit=10&offset=0&csrf_token=1'),
        searchOf(`s=${'x'.repeat(201)}&type=1&limit=10&offset=0`),
        `https://music.163.com/api/song/detail/?ids=${encodeURIComponent(`[${Array.from({ length: 1000 }, (_, index) => index + 1).join(',')}]`)}`,
        'https://music.163.com/api/song/lyric/v1?id=abc&lv=-1&kv=-1&tv=-1&rv=-1&yv=1',
    ])('refuses %s, a NetEase query outside the table, without fetching', async (target) => {
        vi.stubEnv('APP_RELEASE_CHANNEL', 'docker');
        try {
            const answer = await relay({ method: 'GET', target, headers: {}, use: 'fallback' });

            expect([answer.status, answer.relay, answer.fetched]).toEqual([403, 'refused', 0]);
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('the relays\' bodies', () => {
    it('refuses in fallback use a body parsed from anything but JSON, rather than send it re-serialised', async () => {
        const { requests } = recordFetch();
        const { res, recorded } = recordingResponse();
        await vercelLyricProxy({
            method: 'POST',
            query: { url: MUSICU, use: 'fallback' },
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: { request: 'x' },
        }, res);

        expect([recorded.status, recorded.headers['x-folia-relay'], requests.length]).toEqual([415, 'refused', 0]);
    });

    it('sends musicu as JSON, the body as it re-wrote it, whatever Content-Type the page gave (a raw body: Cloudflare)', async () => {
        const answer = await cloudflare({ method: 'POST', target: MUSICU, headers: { 'Content-Type': 'text/plain' }, body: ` ${QQ_SEARCH}`, use: 'fallback' });

        expect(answer.sentHeaders?.['content-type']).toBe('application/json');
        expect(answer.fetchedBody).toBe(QQ_SEARCH);
    });

    it('refuses in fallback use a form body that came as text, without fetching', async () => {
        const answer = await cloudflare({
            method: 'POST',
            target: MUSICU,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'data=%7B%22req%22%3A1%7D',
            use: 'fallback',
        });

        expect([answer.status, answer.relay, answer.fetched]).toEqual([403, 'refused', 0]);
    });

    it('takes a JSON body as JSON, and a raw one as it came', async () => {
        const { requests } = recordFetch();
        const { res } = recordingResponse();
        await vercelLyricProxy({
            method: 'POST',
            query: { url: MUSICU, use: 'fallback' },
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.parse(QQ_SEARCH) as unknown,
        }, res);
        await vercelLyricProxy({
            method: 'POST',
            query: { url: MUSICU, use: 'fallback' },
            headers: { 'content-type': 'application/octet-stream' },
            body: Buffer.from(QQ_SEARCH),
        }, recordingResponse().res);

        expect(requests.map(request => request.init.body)).toEqual([QQ_SEARCH, QQ_SEARCH]);
    });
});

describe('relayLyricFallbackRequest', () => {
    const request = (fetchImpl: typeof fetch) => relayLyricFallbackRequest({
        targetUrl: KRC_SEARCH,
        method: 'GET',
        readHeader: () => undefined,
        platforms: ['kugou'],
        fetchImpl,
    });

    it('follows no redirect and has the table\'s time limit', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example/' } }));

        const answer = await request(fetchImpl);

        expect(answer.status).toBe(302);
        expect(answer.relay).toBeNull();
        const init = fetchImpl.mock.calls[0][1];
        expect(init?.redirect).toBe('manual');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('answers itself as failed when the platform is not reached, or answers too much', async () => {
        const unreachable = await request((async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch);
        expect([unreachable.status, unreachable.relay]).toEqual([502, 'failed']);

        const timedOut = await request((async () => { throw new DOMException('timed out', 'TimeoutError'); }) as unknown as typeof fetch);
        expect([timedOut.status, timedOut.relay]).toEqual([504, 'failed']);

        const huge = new Uint8Array(LYRIC_RELAY_TABLE.maxResponseBytes + 1);
        const tooLarge = await request((async () => new Response(huge, { status: 200 })) as unknown as typeof fetch);
        expect([tooLarge.status, tooLarge.relay]).toEqual([502, 'failed']);
    });

    it('refuses too large a request body', async () => {
        const fetchImpl = vi.fn();
        const answer = await relayLyricFallbackRequest({
            targetUrl: MUSICU,
            method: 'POST',
            readHeader: () => 'application/json',
            body: ' '.repeat(LYRIC_RELAY_TABLE.maxRequestBytes + 1),
            platforms: ['qq'],
            fetchImpl: fetchImpl as unknown as typeof fetch,
        });

        expect([answer.status, answer.relay]).toEqual([413, 'refused']);
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});

describe('FOLIA_LYRIC_FALLBACK_PLATFORMS', () => {
    it('defaults by where the build goes: every platform on the desktop and in Docker, the public site\'s on the web', () => {
        expect(resolveLyricFallbackPlatforms({ ELECTRON: 'true' })).toEqual(LYRIC_RELAY_TABLE.defaults.desktop);
        expect(resolveLyricFallbackPlatforms({ ELECTRON_DEV: 'true' })).toEqual(LYRIC_RELAY_TABLE.defaults.desktop);
        expect(resolveLyricFallbackPlatforms({ APP_RELEASE_CHANNEL: 'docker' })).toEqual(LYRIC_RELAY_TABLE.defaults.docker);
        expect(resolveLyricFallbackPlatforms({})).toEqual(LYRIC_RELAY_TABLE.defaults.web);
        expect(LYRIC_RELAY_TABLE.defaults.web).not.toContain('netease');
    });

    it('bundles none of NetEase\'s fallback in the public web site\'s build, and it in the desktop\'s and Docker\'s', () => {
        const bundled = (env: Record<string, string>) => lyricFallbackPlatformsModuleCode(resolveLyricFallbackPlatforms(env));
        expect(bundled({})).not.toMatch(/\/netease\//);
        expect(bundled({})).toMatch(/\/qq\/index\.ts/);
        expect(bundled({ ELECTRON: 'true' })).toMatch(/\/netease\/index\.ts/);
        expect(bundled({ APP_RELEASE_CHANNEL: 'docker' })).toMatch(/\/netease\/index\.ts/);
    });

    it('lets a relay through by its own environment: the variable where set, else where it runs', () => {
        expect(lyricFallbackRelayPlatforms({})).toEqual(LYRIC_RELAY_TABLE.defaults.web);
        expect(lyricFallbackRelayPlatforms({ APP_RELEASE_CHANNEL: 'docker' })).toEqual(LYRIC_RELAY_TABLE.defaults.docker);
        expect(lyricFallbackRelayPlatforms({ APP_RELEASE_CHANNEL: 'docker', FOLIA_LYRIC_FALLBACK_PLATFORMS: 'qq' })).toEqual(['qq']);
        expect(lyricFallbackRelayPlatforms({ FOLIA_LYRIC_FALLBACK_PLATFORMS: 'qq,kuwo' })).toEqual(['qq']);
    });

    it('takes what it is set to, empty as none, and refuses an id it does not know', () => {
        expect(resolveLyricFallbackPlatforms({ ELECTRON: 'true', FOLIA_LYRIC_FALLBACK_PLATFORMS: 'kugou, qq' })).toEqual(['qq', 'kugou']);
        expect(resolveLyricFallbackPlatforms({ FOLIA_LYRIC_FALLBACK_PLATFORMS: '' })).toEqual([]);
        expect(() => resolveLyricFallbackPlatforms({ FOLIA_LYRIC_FALLBACK_PLATFORMS: 'qq,kuwo' })).toThrow(/kuwo/);
    });
});
