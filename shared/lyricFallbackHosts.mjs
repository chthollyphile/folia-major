// shared/lyricFallbackHosts.mjs
// The table of the lyric relay's fallback use (shared/lyricRelay.mjs): what the host's anonymous lyric fallback may ask
// through the app's own relay, and the defaults of which platforms a deployment carries. A plain module rather than a
// .json file: every runtime that reads it (Electron's main process from app.asar, the Vercel functions as traced, the
// Docker backend, the Cloudflare Worker as bundled, the dev server) already loads shared/*.mjs, and none of them needs
// a JSON import attribute or a file read for it (a Worker has neither readFileSync nor createRequire).
//
// Each rule is one endpoint: an exact origin, an exact path (no path under it: a platform's gateway may decode an
// encoded slash a URL parser keeps), its methods, the fixed headers sent with it, the headers the page may pass
// (`pass`), the query it takes (`query`, below), and for a generic RPC entry the calls its JSON body may hold
// (`bodyCalls`) and the keys of its client description (`bodyComm`).
//
// `query` lists by name every parameter the endpoint takes from the fallback, each with what its value may be; a rule
// without one takes no query string. A name not listed, or given twice, is refused, and a listed one must be there
// unless `optional`. A value must meet every constraint its entry gives: one of `values`; an integer within
// `int: [min, max]` (max left out: any), written as JavaScript writes it (no '+', no leading zero); matching `pattern`
// as a whole (no `g` or `y` flag); at most `maxLength` characters (UTF-16 units, as the fallback cuts its keywords). The constraints are what the
// fallback's requests send (packages/lyric-fallback/src/<id>/requests.ts) and no wider: a public relay must not become
// an anonymous proxy for the rest of an endpoint (NetEase's search answers user and playlist searches by `type` too).

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QQ_HEADERS = Object.freeze({ Referer: 'https://y.qq.com/', 'User-Agent': BROWSER_UA });
export const BROWSER_HEADERS = Object.freeze({ 'User-Agent': BROWSER_UA });
const NETEASE_HEADERS = Object.freeze({ Referer: 'https://music.163.com/', 'User-Agent': BROWSER_UA });

// A rule's `query` (above), frozen through.
export const query = params => Object.freeze(Object.fromEntries(Object.entries(params).map(([name, spec]) => [name, Object.freeze(
    Object.fromEntries(Object.entries(spec).map(([key, value]) => [key, Array.isArray(value) ? Object.freeze([...value]) : value])),
)])));
export const fixed = (...values) => ({ values });
// A search keyword, at most what the fallback cuts its keywords to.
export const KEYWORD = { maxLength: 200 };
// A song's numeric id, of NetEase's or KuGou's catalogue.
const NUMERIC_ID = { pattern: /^\d{1,20}$/ };
// A KuGou track hash as the fallback asks by it (packages/lyric-fallback/src/kugou/songs.ts).
const KUGOU_HASH = { pattern: /^[0-9A-Z]{1,64}$/ };
// An MD5 digest as KuGou's signed search sends it (its `mid`, its signature).
export const MD5_HEX = { pattern: /^[0-9a-f]{32}$/ };
// A JSON list of one NetEase song id.
const NETEASE_ID_LIST = { pattern: /^\[\d{1,20}\]$/ };

// musicu's client description (`comm`) as the QQ source's anonymous calls give it (sources/qq/core/qqLyricProvider.ts
// requestQQ, the lite client; qqTransport.ts requestQqMusicu, `{ ct, cv }`); its ids only as 0. Anything else (authst,
// uin, a key: a sign-in) is dropped. The relay's other use (shared/lyricProxyHosts.mjs) takes the same.
export const QQ_MUSICU_COMM = Object.freeze({
    keys: Object.freeze(['ct', 'cv', 'v', 'os_ver', 'phonetype', 'rom', 'tmeAppID', 'nettype', 'udid', 'uid']),
    zero: Object.freeze(['udid', 'uid']),
});

// KuGou's signed search (sources/kugou/core/kugouRequests.ts buildKugouAnonymousSearch): its signature headers are the
// page's to make (the signature covers the query). Its query is checked, not re-ordered: the signature is over the values
// as read, sorted by name, so the query as the relay writes it out again verifies as the page's did. `page` is the
// rule's own (the fallback asks for the first page, the source's search pages on).
export const KUGOU_SIGNED_SEARCH = Object.freeze({
    platform: 'kugou',
    origin: 'http://complexsearch.kugou.com',
    paths: Object.freeze(['/v2/search/song']),
    methods: Object.freeze(['GET']),
    headers: Object.freeze({ 'User-Agent': 'Android14-1070-11070-201-0-SearchSong-wifi', 'x-router': 'complexsearch.kugou.com' }),
    pass: Object.freeze(['KG-Rec', 'KG-RC', 'KG-CLIENTTIMEMS', 'mid']),
});
export const KUGOU_SIGNED_SEARCH_QUERY = Object.freeze({
    sorttype: fixed('0'),
    keyword: KEYWORD,
    pagesize: { int: [1, 100] },
    userid: fixed('0'),
    appid: fixed('3116'),
    token: fixed(''),
    clienttime: { int: [0] },
    iscorrection: fixed('1'),
    uuid: fixed('-'),
    mid: MD5_HEX,
    dfid: fixed('-'),
    clientver: fixed('11070'),
    platform: fixed('AndroidFilter'),
    signature: MD5_HEX,
});

export default Object.freeze({
    timeoutMs: 5000,
    maxRequestBytes: 65536,
    maxResponseBytes: 2097152,
    credentialHeaders: Object.freeze([
        'cookie',
        'authorization',
        'proxy-authorization',
        'x-vercel-protection-bypass',
        'cf-access-jwt-assertion',
        'cf-access-client-id',
        'cf-access-client-secret',
    ]),
    platforms: Object.freeze(['netease', 'qq', 'kugou']),
    defaults: Object.freeze({
        desktop: Object.freeze(['netease', 'qq', 'kugou']),
        docker: Object.freeze(['netease', 'qq', 'kugou']),
        web: Object.freeze(['qq', 'kugou']),
    }),
    rules: Object.freeze([
        // musicu is QQ Music's generic RPC entry: what it does is the body's module and method. Only the lite client's
        // search, lyric and song detail calls go through, the three the QQ fallback makes; any other module (a play
        // address's vkey among them) is refused.
        Object.freeze({
            platform: 'qq',
            origin: 'https://u.y.qq.com',
            paths: Object.freeze(['/cgi-bin/musicu.fcg']),
            methods: Object.freeze(['POST']),
            // The body goes on as the relay re-wrote it, JSON whatever the page said it was.
            headers: Object.freeze({ ...QQ_HEADERS, 'Content-Type': 'application/json' }),
            // No query string: such an entry may read a call from it too.
            bodyCalls: Object.freeze([
                Object.freeze({ module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicLite' }),
                Object.freeze({ module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo' }),
                Object.freeze({ module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq' }),
            ]),
            bodyComm: QQ_MUSICU_COMM,
        }),
        Object.freeze({
            ...KUGOU_SIGNED_SEARCH,
            // The fallback asks for the first page only.
            query: query({ ...KUGOU_SIGNED_SEARCH_QUERY, page: fixed('1') }),
        }),
        Object.freeze({
            platform: 'kugou',
            origin: 'http://mobilecdn.kugou.com',
            paths: Object.freeze(['/api/v3/search/song']),
            methods: Object.freeze(['GET']),
            headers: BROWSER_HEADERS,
            query: query({ format: fixed('json'), keyword: KEYWORD, page: fixed('1'), pagesize: { int: [1, 100] }, showtype: fixed('1') }),
        }),
        Object.freeze({
            platform: 'kugou',
            origin: 'https://krcs.kugou.com',
            paths: Object.freeze(['/search']),
            methods: Object.freeze(['GET']),
            headers: BROWSER_HEADERS,
            query: query({
                ver: fixed('1'),
                man: fixed('no'),
                client: fixed('mobi'),
                hash: KUGOU_HASH,
                duration: { int: [1], optional: true },
                album_audio_id: { ...NUMERIC_ID, optional: true },
            }),
        }),
        Object.freeze({
            platform: 'kugou',
            origin: 'https://lyrics.kugou.com',
            paths: Object.freeze(['/download']),
            methods: Object.freeze(['GET']),
            headers: BROWSER_HEADERS,
            query: query({
                ver: fixed('1'),
                client: fixed('pc'),
                id: NUMERIC_ID,
                accesskey: { pattern: /^[0-9A-Za-z]{1,64}$/ },
                fmt: fixed('krc'),
                charset: fixed('utf8'),
            }),
        }),
        Object.freeze({
            platform: 'kugou',
            origin: 'https://expendablekmr.kugou.com',
            paths: Object.freeze(['/v1/audio_climax/audio']),
            methods: Object.freeze(['GET']),
            headers: BROWSER_HEADERS,
            // One hash, as a JSON list of one object.
            query: query({ data: { pattern: /^\[\{"hash":"[0-9A-Z]{1,64}"\}\]$/ } }),
        }),
        // NetEase's plain-text web API: the song search, a song's lyrics, details and chorus (no weapi / eapi). Not in
        // the public web site's defaults: only the desktop and Docker carry it. The search only of songs (`type` 1).
        Object.freeze({
            platform: 'netease',
            origin: 'https://music.163.com',
            paths: Object.freeze(['/api/cloudsearch/pc']),
            methods: Object.freeze(['GET']),
            headers: NETEASE_HEADERS,
            query: query({ s: KEYWORD, type: fixed('1'), limit: { int: [1, 100] }, offset: fixed('0') }),
        }),
        Object.freeze({
            platform: 'netease',
            origin: 'https://music.163.com',
            paths: Object.freeze(['/api/song/lyric/v1']),
            methods: Object.freeze(['GET']),
            headers: NETEASE_HEADERS,
            query: query({ id: NUMERIC_ID, lv: fixed('-1'), kv: fixed('-1'), tv: fixed('-1'), rv: fixed('-1'), yv: fixed('1') }),
        }),
        Object.freeze({
            platform: 'netease',
            origin: 'https://music.163.com',
            paths: Object.freeze(['/api/song/detail/']),
            methods: Object.freeze(['GET']),
            headers: NETEASE_HEADERS,
            query: query({ ids: NETEASE_ID_LIST }),
        }),
        Object.freeze({
            platform: 'netease',
            origin: 'https://music.163.com',
            paths: Object.freeze(['/api/song/chorus']),
            methods: Object.freeze(['GET']),
            headers: NETEASE_HEADERS,
            query: query({ ids: NETEASE_ID_LIST }),
        }),
    ]),
});
