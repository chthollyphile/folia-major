// shared/lyricFallbackHosts.mjs
// The table of the lyric relay's fallback use (shared/lyricRelay.mjs): what the host's anonymous lyric fallback may ask
// through the app's own relay, and the defaults of which platforms a deployment carries. A plain module rather than a
// .json file: every runtime that reads it (Electron's main process from app.asar, the Vercel functions as traced, the
// Docker backend, the Cloudflare Worker as bundled, the dev server) already loads shared/*.mjs, and none of them needs
// a JSON import attribute or a file read for it (a Worker has neither readFileSync nor createRequire).
//
// Each rule is one endpoint: an exact origin, an exact path (no path under it: a platform's gateway may decode an
// encoded slash a URL parser keeps), its methods, the fixed headers sent with it, the headers the page may pass
// (`pass`), and for a generic RPC entry the calls its JSON body may hold (`bodyCalls`, with `query: false`: no query
// string, which such an entry may read a call from too) and the keys of its client description (`bodyComm`).

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QQ_HEADERS = Object.freeze({ Referer: 'https://y.qq.com/', 'User-Agent': BROWSER_UA });
const BROWSER_HEADERS = Object.freeze({ 'User-Agent': BROWSER_UA });
const NETEASE_HEADERS = Object.freeze({ Referer: 'https://music.163.com/', 'User-Agent': BROWSER_UA });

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
            query: false,
            bodyCalls: Object.freeze([
                Object.freeze({ module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicLite' }),
                Object.freeze({ module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo' }),
                Object.freeze({ module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq' }),
            ]),
            // The lite client's description as the QQ source's anonymous calls give it (sources/qq/core/
            // qqLyricProvider.ts requestQQ); its ids only as 0. Anything else (authst, uin, a key: a sign-in) is dropped.
            bodyComm: Object.freeze({
                keys: Object.freeze(['ct', 'cv', 'v', 'os_ver', 'phonetype', 'rom', 'tmeAppID', 'nettype', 'udid', 'uid']),
                zero: Object.freeze(['udid', 'uid']),
            }),
        }),
        // The signed search: its signature headers are the page's to make (the signature covers the query).
        Object.freeze({
            platform: 'kugou',
            origin: 'http://complexsearch.kugou.com',
            paths: Object.freeze(['/v2/search/song']),
            methods: Object.freeze(['GET']),
            headers: Object.freeze({ 'User-Agent': 'Android14-1070-11070-201-0-SearchSong-wifi', 'x-router': 'complexsearch.kugou.com' }),
            pass: Object.freeze(['KG-Rec', 'KG-RC', 'KG-CLIENTTIMEMS', 'mid']),
        }),
        Object.freeze({ platform: 'kugou', origin: 'http://mobilecdn.kugou.com', paths: Object.freeze(['/api/v3/search/song']), methods: Object.freeze(['GET']), headers: BROWSER_HEADERS }),
        Object.freeze({ platform: 'kugou', origin: 'https://krcs.kugou.com', paths: Object.freeze(['/search']), methods: Object.freeze(['GET']), headers: BROWSER_HEADERS }),
        Object.freeze({ platform: 'kugou', origin: 'https://lyrics.kugou.com', paths: Object.freeze(['/download']), methods: Object.freeze(['GET']), headers: BROWSER_HEADERS }),
        Object.freeze({ platform: 'kugou', origin: 'https://expendablekmr.kugou.com', paths: Object.freeze(['/v1/audio_climax/audio']), methods: Object.freeze(['GET']), headers: BROWSER_HEADERS }),
        // NetEase's plain-text web API: the song search, a song's lyrics, details and chorus (no weapi / eapi). Not in
        // the public web site's defaults: only the desktop and Docker carry it.
        Object.freeze({
            platform: 'netease',
            origin: 'https://music.163.com',
            paths: Object.freeze(['/api/cloudsearch/pc', '/api/song/lyric/v1', '/api/song/detail/', '/api/song/chorus']),
            methods: Object.freeze(['GET']),
            headers: NETEASE_HEADERS,
        }),
    ]),
});
