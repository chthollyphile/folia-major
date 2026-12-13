import {
    BROWSER_HEADERS,
    KUGOU_SIGNED_SEARCH,
    KUGOU_SIGNED_SEARCH_QUERY,
    QQ_MUSICU_COMM,
    fixed,
    query,
} from './lyricFallbackHosts.mjs';

// shared/lyricProxyHosts.mjs
// The table of the lyric relay's other use (shared/lyricProxyRelay.mjs): what the web build's own sources ask through
// /api/lyric-proxy without `use=fallback`. Every endpoint here is one a caller in this repository makes, and the
// constraints are what it sends and no wider; a public relay must not be an anonymous proxy for the rest of a platform:
// - QQ's musicu (sources/qq/core/qqTransport.ts sendQqMusicuPayload): the calls of sources/qq/core/qqMusicuCalls.ts, the
//   lite search and the lyrics (qqLyricProvider.ts), the song details by id (qqSongDetail.ts), a playlist's page
//   (qqMusicuPlaylist.ts), singers' aliases (qqArtistAliases.ts); test/unit/services/lyricProxyRelays.test.ts holds the
//   two lists to each other;
// - KuGou's signed search and its old mobile play info (sources/kugou/core/kugouRequests.ts, kugouTransport.ts);
// - the cover pictures the web build caches (src/services/coverCache.ts fetchCoverBlob), for the hosts the QQ and KuGou
//   sources register as `proxiedCoverHosts`: a picture's address comes from the platform's answers, so a cover rule
//   takes a host pattern and a path prefix rather than one exact path, and answers only a picture.
//
// A rule is as in shared/lyricFallbackHosts.mjs (`origin`, `paths`, `methods`, `headers`, `pass`, `query`, `bodyCalls`,
// `bodyComm`), and further:
// - `bodyCalls[].param`: the parameters a call takes, by name, each a constraint on the JSON value: one of `values`; an
//   integer within `int: [min, max]`; a string (`text`) of at most `maxLength` UTF-16 units, matching `pattern` as a
//   whole; an array (`list: { min, max, of }`) of `min` to `max` items, each meeting `of`. A name not listed is refused,
//   a listed one must be there unless `optional`;
// - `maxBodyCalls`: the most calls one body may hold;
// - `hosts` (exact names, or `*.` and a domain for any name under it), `schemes` and `pathPrefixes`, in place of
//   `origin` and `paths`: no port, no `%` escape in the path;
// - `anyQuery: { maxLength }`: whatever query the address has, written out again, at most that long;
// - `answer: 'image'`: the answer goes back only when it is one of the table's `imageTypes` (never SVG: it is a
//   document that runs script), with that type; any other rule's goes back as plain text;
// - `maxResponseBytes`, `timeoutMs`: the rule's own caps, in place of the table's;
// - `followRedirects` (a GET): the most redirects followed, each to an address this table lets through by the same rule
//   (a CDN's http-to-https 301); any other redirect goes back as its status alone.

const OPTIONAL = { optional: true };
const is = (...values) => Object.freeze({ values: Object.freeze(values) });
const int = (min, max, extra = {}) => Object.freeze({ int: Object.freeze([min, max]), ...extra });
const text = (constraints = {}) => Object.freeze({ text: true, ...constraints });
const params = table => Object.freeze({ ...table });
const list = (min, max, of) => Object.freeze({ list: Object.freeze({ min, max, of }) });

// The UTF-8 Base64 QQ wants the names of a song's lyrics by.
const BASE64 = text({ pattern: /^[A-Za-z0-9+/]*={0,2}$/, maxLength: 8192 });
const MIB = 1024 * 1024;
// The slow ones get longer than the table's 8 s: musicu (a playlist page of 1000 songs, 2.0 MB, took 2.8 s on
// 2026-12-13) and covers (up to 10 MiB, and a redirect or two). musicu stays under the QQ source's own 20 s
// (qqTransport.ts), so the relay's reason reaches the page before the page gives up.
const SLOW_TIMEOUT_MS = 18_000;
const COVER_TIMEOUT_MS = 15_000;
const COVER_REDIRECTS = 2;

export default Object.freeze({
    timeoutMs: 8000,
    maxRequestBytes: 65536,
    // A playlist page of 1000 songs, the largest answer here, measured 2.0 MB (2026-12-13); musicu's rule allows 8 MiB.
    maxResponseBytes: 4 * MIB,
    imageTypes: Object.freeze(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif']),
    rules: Object.freeze([
        Object.freeze({
            platform: 'qq',
            origin: 'https://u.y.qq.com',
            paths: Object.freeze(['/cgi-bin/musicu.fcg']),
            methods: Object.freeze(['POST']),
            // The body goes on as the relay re-wrote it, JSON whatever the page said it was; as the lite client, not
            // signed in.
            headers: Object.freeze({ Cookie: 'tmeLoginType=-1;', 'User-Agent': 'okhttp/3.14.9', 'Content-Type': 'application/json' }),
            bodyComm: QQ_MUSICU_COMM,
            // qqSongDetail.ts asks 25 at a time; QQ refuses a body of more than 30 as a whole.
            maxBodyCalls: 30,
            maxResponseBytes: 8 * MIB,
            timeoutMs: SLOW_TIMEOUT_MS,
            bodyCalls: Object.freeze([
                Object.freeze({
                    module: 'music.search.SearchCgiService',
                    method: 'DoSearchForQQMusicLite',
                    param: params({
                        search_id: text({ pattern: /^\d{1,20}$/ }),
                        remoteplace: is('search.android.keyboard'),
                        // qqSearch.ts cuts a keyword at 60, and pages 20 at a time at most.
                        query: text({ maxLength: 60 }),
                        search_type: is(7),
                        num_per_page: int(1, 20),
                        page_num: int(1, 10000),
                        highlight: is(0),
                        nqc_flag: is(0),
                        page_id: is(1),
                        grp: is(1),
                    }),
                }),
                Object.freeze({
                    module: 'music.musichallSong.PlayLyricInfo',
                    method: 'GetPlayLyricInfo',
                    param: params({
                        albumName: BASE64,
                        crypt: is(1),
                        ct: is(19),
                        cv: is(2111),
                        interval: int(0, 10_000_000),
                        lrc_t: is(0),
                        qrc: is(1),
                        qrc_t: is(0),
                        roma: is(1),
                        roma_t: is(0),
                        singerName: BASE64,
                        songID: int(1, Number.MAX_SAFE_INTEGER),
                        songName: BASE64,
                        trans: is(1),
                        trans_t: is(0),
                        type: is(0),
                    }),
                }),
                Object.freeze({
                    module: 'music.pf_song_detail_svr',
                    method: 'get_song_detail_yqq',
                    // A numeric songid (QQ reads it as int32) or a songmid, whichever the song has.
                    param: params({
                        song_type: is(0),
                        song_id: int(1, 2_147_483_647, OPTIONAL),
                        song_mid: text({ pattern: /^[0-9A-Za-z]{1,64}$/, ...OPTIONAL }),
                    }),
                }),
                Object.freeze({
                    module: 'music.srfDissInfo.aiDissInfo',
                    method: 'uniform_get_Dissinfo',
                    param: params({
                        disstid: int(1, Number.MAX_SAFE_INTEGER),
                        song_begin: int(0, 1_000_000),
                        song_num: int(1, 1000),
                        userinfo: is(1),
                        tag: is(1),
                        orderlist: is(1),
                        onlysonglist: is(0),
                        enc_host_uin: is(''),
                    }),
                }),
                Object.freeze({
                    module: 'music.musichallSinger.SingerInfoInter',
                    method: 'GetSingerDetail',
                    // qqArtistAliases.ts asks 40 singers by mid in one call, for their names only.
                    param: params({
                        singer_mids: list(1, 40, text({ pattern: /^[0-9A-Za-z]{1,32}$/ })),
                        ex_singer: is(1),
                        wiki_singer: is(0),
                        group_singer: is(0),
                        pic: is(0),
                        photos: is(0),
                    }),
                }),
            ]),
        }),
        Object.freeze({
            ...KUGOU_SIGNED_SEARCH,
            // The source's search pages on (sources/kugou/main/index.ts takes at most page 10000) and cuts its keyword at 200.
            query: query({ ...KUGOU_SIGNED_SEARCH_QUERY, page: { int: [1, 10000] } }),
        }),
        // The last resort for a track's play address (kugouProvider.ts): one hash, nothing else.
        Object.freeze({
            platform: 'kugou',
            origin: 'https://m.kugou.com',
            paths: Object.freeze(['/app/i/getSongInfo.php']),
            methods: Object.freeze(['GET']),
            headers: Object.freeze({
                'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
            }),
            query: query({ cmd: fixed('playInfo'), hash: { pattern: /^[0-9a-zA-Z]{1,64}$/ } }),
            maxResponseBytes: MIB,
        }),
        // Covers. QQ's album covers and singer pictures are under /music/photo_new/ (sources/qq/core/qqCovers.ts; a
        // playlist search answered them with `?n=1`), older ones under /music/photo/.
        Object.freeze({
            platform: 'qq',
            hosts: Object.freeze(['y.gtimg.cn']),
            schemes: Object.freeze(['http:', 'https:']),
            pathPrefixes: Object.freeze(['/music/photo_new/', '/music/photo/']),
            methods: Object.freeze(['GET']),
            headers: BROWSER_HEADERS,
            anyQuery: Object.freeze({ maxLength: 256 }),
            answer: 'image',
            maxResponseBytes: 10 * MIB,
            timeoutMs: COVER_TIMEOUT_MS,
            followRedirects: COVER_REDIRECTS,
        }),
        // KuGou's: song and album covers under /stdmusic/ (imge.kugou.com, c1.kgimg.com), playlist covers under
        // /soft/collection/ and /custom/, singers under /uploadpic/softhead/ (singerimg.kugou.com, a search's
        // union_cover), users under /kugouicon/ (sources/kugou/core/kugouCovers.ts, kugouProvider.ts coverOf).
        Object.freeze({
            platform: 'kugou',
            hosts: Object.freeze(['kugou.com', '*.kugou.com', 'kgimg.com', '*.kgimg.com']),
            schemes: Object.freeze(['http:', 'https:']),
            pathPrefixes: Object.freeze(['/stdmusic/', '/soft/collection/', '/custom/', '/uploadpic/softhead/', '/kugouicon/']),
            methods: Object.freeze(['GET']),
            headers: BROWSER_HEADERS,
            anyQuery: Object.freeze({ maxLength: 256 }),
            answer: 'image',
            maxResponseBytes: 10 * MIB,
            timeoutMs: COVER_TIMEOUT_MS,
            followRedirects: COVER_REDIRECTS,
        }),
    ]),
});
