// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import md5 from 'blueimp-md5';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import vercelLyricProxy from '../../../api-ts/lyric-proxy';
import builtLyricProxy from '../../../api/lyric-proxy.js';
import { handleLyricProxy } from '../../../worker/lyric-proxy';
import { handleDevLyricProxy } from '../../../dev/lyricRelay/devLyricProxyPlugin.mjs';
import { LYRIC_PROXY_TABLE, lyricProxyTarget, relayLyricProxyRequest } from '../../../shared/lyricProxyRelay.mjs';
import { createFoliumSourceError } from '@/mods/folium/sources/errors';
import { lyricProxyWebUrl } from '@/services/lyricProxy';
import { createWebKugouTransport } from '../../../sources/kugou/core/kugouTransport';
import { normalizeKugouSong } from '../../../sources/kugou/core/kugouProvider';
import { sizedKugouCover } from '../../../sources/kugou/core/kugouCovers';
import { normalizeQqSong } from '../../../sources/qq/core/qqNormalize';
import { originalQqCover, qqCovers } from '../../../sources/qq/core/qqCovers';
import { QQ_MUSICU_CALLS } from '../../../sources/qq/core/qqMusicuCalls';
import { createQqCore } from '../helpers/qqSource';

// test/unit/services/lyricProxyRelays.test.ts
// The web relays' unmarked use (no `use=fallback`, the table shared/lyricProxyHosts.mjs) as each one runs it: Vercel's
// source in api-ts/, the file built from it in api/ (Vercel and the Docker backend), Cloudflare's in worker/, the dev
// server's in dev/lyricRelay/. The requests that must pass are the ones the real callers make: the QQ source's musicu
// calls, the KuGou source's signed search and old play info, and covers as the sources' normalizers write them; each is
// recorded from the caller's own fetch, then sent through every relay. A fake fetch stands in for the platforms; no
// request leaves the test.

type PageRequest = { method: string; target: string; headers: Record<string, string>; body?: string; use?: string };
type Sent = { url: string; method?: string; headers: Record<string, string>; body?: string; redirect?: RequestRedirect };
type Relayed = { status: number; headers: Record<string, string>; body: Uint8Array; sent: Sent[] };
type Upstream = () => Response;
type Runner = (request: PageRequest, upstream?: Upstream) => Promise<Relayed>;

const lower = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
const textOf = (body: unknown): string | undefined => (body === undefined ? undefined : typeof body === 'string' ? body : new TextDecoder().decode(body as Uint8Array));

const JSON_ANSWER = '{"code":0,"request":{"code":0,"data":{}}}';
// How a platform answers: its own type (text/html where it says so) and a cookie, neither of which may come back.
const platformAnswer = (): Response => new Response(JSON_ANSWER, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'platform=1', 'x-platform': 'yes' },
});

const recordUpstream = (upstream: Upstream) => {
    const sent: Sent[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        sent.push({
            url: String(url),
            method: init?.method,
            headers: lower((init?.headers ?? {}) as Record<string, string>),
            body: textOf(init?.body),
            redirect: init?.redirect,
        });
        return upstream();
    }));
    return sent;
};

const relayPath = ({ target, use }: PageRequest) => `/api/lyric-proxy?url=${encodeURIComponent(target)}${use ? `&use=${use}` : ''}`;

const vercel = (handler: (req: any, res: any) => Promise<unknown>): Runner => async (request, upstream = platformAnswer) => {
    const sent = recordUpstream(upstream);
    const headers: Record<string, string> = {};
    let status = 0;
    let body: Uint8Array = new Uint8Array(0);
    const res = {
        setHeader: (key: string, value: string) => { headers[key.toLowerCase()] = value; },
        status: (code: number) => { status = code; return res; },
        send: (value: Buffer) => { body = new Uint8Array(value); return res; },
        end: () => res,
    };
    const pageHeaders = lower(request.headers);
    // Vercel and Express hand a JSON body over parsed.
    const parsed = request.body !== undefined && /json/.test(pageHeaders['content-type'] ?? '') ? JSON.parse(request.body) : request.body;
    await handler({
        method: request.method,
        query: { url: request.target, ...(request.use ? { use: request.use } : {}) },
        headers: pageHeaders,
        body: parsed,
    }, res);
    return { status, headers, body, sent };
};

const cloudflare: Runner = async (request, upstream = platformAnswer) => {
    const sent = recordUpstream(upstream);
    const response = await handleLyricProxy(new Request(`https://folia.example${relayPath(request)}`, {
        method: request.method,
        headers: request.headers,
        body: request.body,
    }));
    return {
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: new Uint8Array(await response.arrayBuffer()),
        sent,
    };
};

const devServer: Runner = async (request, upstream = platformAnswer) => {
    const sent = recordUpstream(upstream);
    const req = Object.assign(Readable.from(request.body === undefined ? [] : [Buffer.from(request.body)]), {
        url: relayPath(request),
        method: request.method,
        headers: lower(request.headers),
    });
    const headers: Record<string, string> = {};
    let body: Uint8Array = new Uint8Array(0);
    const res = {
        statusCode: 0,
        setHeader: (key: string, value: string) => { headers[key.toLowerCase()] = value; },
        end: (value?: Buffer) => { if (value) body = new Uint8Array(value); },
    };
    await handleDevLyricProxy(req as never, res as never, () => undefined);
    return { status: res.statusCode, headers, body, sent };
};

const RELAYS: Array<[string, Runner]> = [
    ['api-ts/lyric-proxy.ts', vercel(vercelLyricProxy)],
    ['api/lyric-proxy.js', vercel(builtLyricProxy)],
    ['worker/lyric-proxy.ts', cloudflare],
    ['dev/lyricRelay/devLyricProxyPlugin.mjs', devServer],
];

/** The page's requests to its relay while `run` runs, as the relay is asked them. */
const pageRequestsOf = async (run: () => Promise<unknown>): Promise<PageRequest[]> => {
    const asked: PageRequest[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const relayed = new URL(String(input), 'https://folia.example');
        asked.push({
            method: init?.method ?? 'GET',
            target: relayed.searchParams.get('url') ?? '',
            headers: (init?.headers ?? {}) as Record<string, string>,
            ...(init?.body === undefined ? {} : { body: String(init.body) }),
        });
        return platformAnswer();
    }));
    try {
        await run().catch(() => undefined);
    } finally {
        vi.unstubAllGlobals();
    }
    return asked;
};

const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const SUNNY = { id: 97773, mid: '0039MnYb0qxYhV', name: '晴天', singer: [{ name: '周杰伦' }], album: { mid: '000MkMni19ClKG', name: '叶惠美' }, interval: 269 };
const storage = new Map<string, string>();

// 41 singers: one call of 40 and one of 1 (qqArtistAliases.ts); a 42nd whose id is no mid is not asked.
const SINGERS = Array.from({ length: 41 }, (_, index) => ({ id: `00${index}Mid${'x'.repeat(index % 9)}`, name: `singer ${index}` }));

// Every request the QQ source sends its relay on the web: the lite search (a long keyword, a large limit, a later
// page), the lyrics (a length the relay would not take, clamped), 25 song details at once (and with an id that is none),
// a playlist page of 1000, the aliases of 41 singers. Together they make every call of qqMusicuCalls.ts.
const qqRequests = async (): Promise<Array<[string, PageRequest]>> => {
    vi.stubEnv('VITE_QQ_API_BASE', '');
    await createQqCore();
    const [{ searchQqSongs }, { fetchQQLyrics }, { getQqSongDetails }, { readQqMusicuPlaylistPage }, { getQqArtistAliases }] = await Promise.all([
        import('../../../sources/qq/core/qqSearch'),
        import('../../../sources/qq/core/qqLyricProvider'),
        import('../../../sources/qq/core/qqSongDetail'),
        import('../../../sources/qq/core/qqMusicuPlaylist'),
        import('../../../sources/qq/core/qqArtistAliases'),
    ]);
    const ids = [97773, '0039MnYb0qxYhV', ...Array.from({ length: 23 }, (_, index) => 100000 + index)];
    const runs: Array<[string, () => Promise<unknown>]> = [
        ['the lite search', () => searchQqSongs('晴天 周杰伦', 100, 0)],
        ['the lite search of a long keyword, a later page', () => searchQqSongs(`  ${'夜'.repeat(90)}  `, 20, 40)],
        ['the lyrics', () => fetchQQLyrics(normalizeQqSong(SUNNY))],
        ['the lyrics of a song stored with an odd length', () => fetchQQLyrics({ ...normalizeQqSong(SUNNY), durationMs: 1e15 })],
        ['25 song details', () => getQqSongDetails(ids)],
        ['25 song details, one id none', () => getQqSongDetails(['../not an id', ...ids.slice(1)])],
        ['a playlist page of 1000', () => readQqMusicuPlaylistPage(9111242384, 5000, 1000)],
        ['the aliases of 41 singers', () => getQqArtistAliases([{ ...normalizeQqSong(SUNNY), artists: [...SINGERS, { id: 'not a mid', name: 'x' }] }])],
    ];
    const made: Array<[string, PageRequest]> = [];
    for (const [label, run] of runs) {
        // The search reads the page store (localStorage) for a session; there is none.
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        });
        const asked = await pageRequestsOf(run);
        expect(asked, label).toHaveLength(1);
        made.push([label, asked[0]]);
    }
    vi.unstubAllEnvs();
    return made;
};

const kugouWeb = () => createWebKugouTransport(
    { call: () => Promise.reject(new Error('no main entry on the web')), error: createFoliumSourceError, pageStore: () => ({ get: () => null, set: () => undefined, keys: () => [] }) },
    { apiBase: '', md5: text => md5(text), relayUrl: lyricProxyWebUrl },
);

const kugouRequests = async (): Promise<Array<[string, PageRequest]>> => {
    const runs: Array<[string, () => Promise<unknown>]> = [
        ['the signed search', () => kugouWeb().anonymousSearch('晴天', 1, 30)],
        ['the signed search of a later page, a long keyword cut', () => kugouWeb().anonymousSearch(`${'长'.repeat(151)}${'😀'.repeat(60)}`, 7, 100)],
        ['the old play info', () => kugouWeb().legacyPlayInfo('B18B946D9B510FC72AB848FA17D06AFB')],
    ];
    const made: Array<[string, PageRequest]> = [];
    for (const [label, run] of runs) {
        const asked = await pageRequestsOf(run);
        expect(asked, label).toHaveLength(1);
        made.push([label, asked[0]]);
    }
    return made;
};

// Covers as the sources write them: the QQ normalizer's album cover, sized and original, and one a playlist search
// answered with a query (2026-12-13); KuGou's from its normalizer (a search's sizable cover, the canonical one built from
// a file name, a singer's from union_cover), a playlist's sized, a user's.
const coverTargets = (): string[] => {
    const qq = normalizeQqSong(SUNNY).album?.coverUrl ?? '';
    const kugou = (raw: object) => normalizeKugouSong({ hash: 'B18B946D9B510FC72AB848FA17D06AFB', songname: 'x', ...raw }).album?.coverUrl ?? '';
    return [
        qq,
        qqCovers.sized(new URL(qq), 800) ?? '',
        originalQqCover(qq),
        'http://y.gtimg.cn/music/photo_new/T002R300x300M000001u3ZRE0gepPu.jpg?n=1',
        kugou({ album_info: { sizable_cover: 'http://imge.kugou.com/stdmusic/{size}/20150718/20150718153823530143.jpg' } }),
        kugou({ Image: '20150718153823530143.jpg' }),
        kugou({ trans_param: { union_cover: 'http://singerimg.kugou.com/uploadpic/softhead/{size}/20260324/20260324203006202058.jpg' } }),
        sizedKugouCover('http://imge.kugou.com/soft/collection/150/20260414/20260414170554928435.png', 400),
        'https://imge.kugou.com/kugouicon/165/20200101/a.jpg',
    ];
};

let QQ: Array<[string, PageRequest]> = [];
let KUGOU: Array<[string, PageRequest]> = [];
beforeAll(async () => {
    QQ = await qqRequests();
    KUGOU = await kugouRequests();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

const answerHeadersOk = (headers: Record<string, string>) => {
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(headers['access-control-expose-headers']).toBe('X-Folia-Relay');
    expect(headers).not.toHaveProperty('set-cookie');
    expect(headers).not.toHaveProperty('x-platform');
};

describe('the callers\' requests', () => {
    it('are the ones the table is written for', () => {
        const qq = Object.fromEntries(QQ);
        expect(JSON.parse(qq['the lite search of a long keyword, a later page'].body ?? '').request.param)
            .toMatchObject({ query: '夜'.repeat(60), num_per_page: 20, page_num: 3 });
        expect(Object.keys(JSON.parse(qq['25 song details'].body ?? ''))).toHaveLength(26);
        // The id that is none is not asked (it is answered null; see below).
        expect(Object.keys(JSON.parse(qq['25 song details, one id none'].body ?? ''))).toEqual(['comm', ...Array.from({ length: 24 }, (_, index) => `q${index + 1}`)]);
        expect(JSON.parse(qq['the lyrics of a song stored with an odd length'].body ?? '').request.param.interval).toBe(10_000_000);
        const singers = JSON.parse(qq['the aliases of 41 singers'].body ?? '');
        expect([singers.singers.param.singer_mids.length, singers.singers1.param.singer_mids]).toEqual([40, [SINGERS[40].id]]);
        expect(JSON.parse(qq['a playlist page of 1000'].body ?? '').playlist.param).toMatchObject({ song_num: 1000, song_begin: 1000 });
        const kugou = new URL(Object.fromEntries(KUGOU)['the signed search of a later page, a long keyword cut'].target);
        // 151 + 24 whole pairs: the 25th would be cut in two at 200.
        expect([kugou.searchParams.get('page'), kugou.searchParams.get('keyword')?.length]).toEqual(['7', 199]);
        expect(coverTargets().every(Boolean)).toBe(true);
    });

    it('make every musicu call the QQ source registers, and the table lists exactly those', () => {
        const named = ({ module, method }: { module: string; method: string }) => `${module} ${method}`;
        const registered = Object.values(QQ_MUSICU_CALLS).map(named).sort();
        const musicu = LYRIC_PROXY_TABLE.rules.find(rule => rule.origin === 'https://u.y.qq.com');
        expect((musicu?.bodyCalls ?? []).map(named).sort()).toEqual(registered);
        const made = QQ.flatMap(([, request]) => Object.entries(JSON.parse(request.body ?? '{}') as Record<string, { module: string; method: string }>)
            .filter(([key]) => key !== 'comm')
            .map(([, call]) => named(call)));
        expect([...new Set(made)].sort()).toEqual(registered);
    });

    it('name a musicu module only in qqMusicuCalls.ts, so a new call is registered before it is made', () => {
        const root = join(import.meta.dirname, '../../../sources/qq');
        const named = readdirSync(root, { recursive: true, encoding: 'utf8' })
            .filter(file => /\.(ts|mts|mjs|js)$/.test(file) && !file.endsWith('qqMusicuCalls.ts'))
            .filter(file => /['"`]music\.[A-Za-z_]+(\.[A-Za-z_]+)*['"`]/.test(readFileSync(join(root, file), 'utf8')));
        expect(named).toEqual([]);
    });

    it('ask nothing for an id that is neither a songid nor a songmid, and answer null for it', async () => {
        vi.stubEnv('VITE_QQ_API_BASE', '');
        const { getQqSongDetails } = await import('../../../sources/qq/core/qqSongDetail');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(getQqSongDetails(['../x', 'a b', '', -1])).resolves.toEqual([null, null, null, null]);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe.each(RELAYS)('the relay %s, unmarked', (_file, relay) => {
    it('lets every musicu call of the QQ source through, its body byte for byte, with the lite client\'s headers only', async () => {
        for (const [label, request] of QQ) {
            const answer = await relay({ ...request, headers: { ...request.headers, Cookie: 'site=secret', Authorization: 'Bearer x' } });

            expect([label, answer.status, answer.headers['x-folia-relay']]).toEqual([label, 200, undefined]);
            expect(answer.sent).toEqual([{
                url: MUSICU,
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: 'tmeLoginType=-1;', 'user-agent': 'okhttp/3.14.9' },
                body: request.body,
                redirect: 'manual',
            }]);
            expect(new TextDecoder().decode(answer.body)).toBe(JSON_ANSWER);
            expect(answer.headers['content-type']).toBe('text/plain; charset=utf-8');
            answerHeadersOk(answer.headers);
        }
    });

    it('lets the KuGou source\'s signed search and old play info through as the page made them, its KuGou headers with them', async () => {
        for (const [label, request] of KUGOU) {
            const answer = await relay({ ...request, headers: { ...request.headers, Cookie: 'site=secret', 'X-Other': 'no' } });

            expect([label, answer.status, answer.sent.length]).toEqual([label, 200, 1]);
            expect(answer.sent[0].url).toBe(request.target);
            expect(answer.sent[0].headers).not.toHaveProperty('cookie');
            expect(answer.sent[0].headers).not.toHaveProperty('x-other');
            expect(answer.headers['content-type']).toBe('text/plain; charset=utf-8');
            answerHeadersOk(answer.headers);
        }
        const [, search] = KUGOU[0];
        const answer = await relay(search);
        expect(answer.sent[0].headers).toEqual({
            'user-agent': 'Android14-1070-11070-201-0-SearchSong-wifi',
            'x-router': 'complexsearch.kugou.com',
            'kg-rec': '1',
            'kg-rc': '1',
            'kg-clienttimems': search.headers['KG-CLIENTTIMEMS'],
            mid: search.headers.mid,
        });
    });

    it('hands a cover back as the picture it is, its query written out again', async () => {
        const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
        for (const target of coverTargets()) {
            const answer = await relay(
                { method: 'GET', target, headers: { Accept: 'image/*', Cookie: 'site=secret' } },
                () => new Response(picture, { headers: { 'content-type': 'image/jpeg', 'set-cookie': 'cdn=1' } }),
            );

            expect([target, answer.status, answer.sent.length]).toEqual([target, 200, 1]);
            expect(answer.sent[0].url).toBe(new URL(target).href);
            expect(answer.sent[0].headers).not.toHaveProperty('cookie');
            expect(answer.headers['content-type']).toBe('image/jpeg');
            expect(answer.body).toEqual(picture);
            answerHeadersOk(answer.headers);
        }
    });

    it.each([
        ['PUT', MUSICU],
        ['DELETE', MUSICU],
        ['PATCH', MUSICU],
        ['GET', MUSICU],
        ['POST', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=ABC'],
        ['GET', 'https://c.y.qq.com/some/path'],
        ['GET', 'https://u.y.qq.com/cgi-bin/other.fcg'],
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=ABC&extra=1'],
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=other&hash=ABC'],
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=A-B'],
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=ABC&hash=DEF'],
        ['GET', 'https://www.kugou.com/yy/index.php?r=play/getdata'],
        ['GET', 'https://y.gtimg.cn/music/other/page.html'],
        ['GET', 'https://y.gtimg.cn:8443/music/photo_new/T002M000x.jpg'],
        ['GET', 'https://user:pass@y.gtimg.cn/music/photo_new/T002M000x.jpg'],
        ['GET', 'https://y.gtimg.cn/music/photo_new/..%2F..%2Fother'],
        ['GET', `https://y.gtimg.cn/music/photo_new/x.jpg?${'q'.repeat(300)}=1`],
        ['GET', 'ftp://imge.kugou.com/stdmusic/400/x.jpg'],
        ['GET', 'https://evilkugou.com/stdmusic/400/x.jpg'],
        ['GET', 'https://example.com/'],
        ['GET', 'not a url'],
    ])('refuses %s %s, without fetching', async (method, target) => {
        const answer = await relay({ method, target, headers: { 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: QQ[0][1].body }) });

        expect([answer.status, answer.headers['x-folia-relay'], answer.sent.length]).toEqual([403, 'refused', 0]);
        expect(answer.headers['content-type']).toBe('text/plain; charset=utf-8');
        answerHeadersOk(answer.headers);
    });

    it('refuses a signed search outside its bounds (a page past 10000, a keyword past 200), without fetching', async () => {
        const target = new URL(KUGOU[0][1].target);
        for (const [name, value] of [['page', '10001'], ['page', '0'], ['keyword', 'x'.repeat(201)], ['pagesize', '101']]) {
            const changed = new URL(target);
            changed.searchParams.set(name, value);
            const answer = await relay({ method: 'GET', target: changed.href, headers: {} });

            expect([name, value, answer.status, answer.headers['x-folia-relay'], answer.sent.length]).toEqual([name, value, 403, 'refused', 0]);
        }
    });

    it('refuses a musicu call the table does not list, or a listed one outside its bounds, without fetching', async () => {
        const base = JSON.parse(QQ.find(([label]) => label === 'a playlist page of 1000')?.[1].body ?? '');
        const bodies = [
            { ...base, playlist: { module: 'music.vkey.GetVkey', method: 'UrlGetVkey', param: {} } },
            { ...base, playlist: { ...base.playlist, param: { ...base.playlist.param, song_num: 1001 } } },
            { ...base, playlist: { ...base.playlist, param: { ...base.playlist.param, extra: 1 } } },
            { ...base, playlist: { ...base.playlist, param: { ...base.playlist.param, disstid: '9111242384' } } },
            { ...base, playlist: { module: base.playlist.module, method: base.playlist.method } },
            { ...base, ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`q${index}`, base.playlist])) },
        ];
        for (const body of bodies) {
            const answer = await relay({ method: 'POST', target: MUSICU, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

            expect([answer.status, answer.headers['x-folia-relay'], answer.sent.length]).toEqual([403, 'refused', 0]);
        }
    });

    it('sends musicu no sign-in the page put in its comm', async () => {
        const [, search] = QQ[0];
        const body = JSON.parse(search.body ?? '');
        const answer = await relay({ ...search, body: JSON.stringify({ ...body, comm: { ...body.comm, authst: 'secret', uin: '12345', uid: '12345' } }) });

        const { uid: _uid, ...anonymous } = body.comm;
        expect(answer.status).toBe(200);
        expect(JSON.parse(answer.sent[0].body ?? '')).toEqual({ ...body, comm: anonymous });
    });

    it.each([
        ['an HTML page', 'text/html; charset=utf-8'],
        ['an SVG (a document that runs script)', 'image/svg+xml'],
        ['no type', ''],
    ])('does not hand back %s answered for a cover', async (_label, type) => {
        const answer = await relay(
            { method: 'GET', target: coverTargets()[0], headers: {} },
            () => new Response('<script>alert(1)</script>', { headers: type ? { 'content-type': type } : {} }),
        );

        expect([answer.status, answer.headers['x-folia-relay']]).toEqual([502, 'refused']);
        expect(answer.headers['content-type']).toBe('text/plain; charset=utf-8');
        expect(new TextDecoder().decode(answer.body)).not.toContain('<script>');
    });

    it('keeps the status of a cover the platform refused, without its page', async () => {
        const answer = await relay(
            { method: 'GET', target: coverTargets()[0], headers: {} },
            () => new Response('<html>not found</html>', { status: 404, headers: { 'content-type': 'text/html' } }),
        );

        expect([answer.status, answer.headers['x-folia-relay'], answer.body.byteLength]).toEqual([404, undefined, 0]);
        expect(answer.headers['content-type']).toBe('text/plain; charset=utf-8');
    });

    it('hands on a 204 without a body', async () => {
        const answer = await relay(KUGOU[2][1], () => new Response(null, { status: 204 }));

        expect([answer.status, answer.body.byteLength, answer.headers['x-folia-relay']]).toEqual([204, 0, undefined]);
        answerHeadersOk(answer.headers);
    });

    it('follows a cover\'s redirect (http to https) to where the same rule lets it, without handing back where it led', async () => {
        const picture = new Uint8Array([0xff, 0xd8, 0xff]);
        const target = 'http://y.gtimg.cn/music/photo_new/T002R300x300M000001u3ZRE0gepPu.jpg?n=1';
        const steps = [
            () => new Response(null, { status: 301, headers: { location: target.replace('http:', 'https:') } }),
            () => new Response(null, { status: 302, headers: { location: '/music/photo/T002R300x300M000001u3ZRE0gepPu.jpg' } }),
            () => new Response(picture, { headers: { 'content-type': 'image/jpeg' } }),
        ];
        let step = 0;
        const answer = await relay({ method: 'GET', target, headers: {} }, () => steps[step++]());

        expect(answer.sent.map(sent => [sent.url, sent.redirect])).toEqual([
            [target, 'manual'],
            [target.replace('http:', 'https:'), 'manual'],
            ['https://y.gtimg.cn/music/photo/T002R300x300M000001u3ZRE0gepPu.jpg', 'manual'],
        ]);
        expect([answer.status, answer.headers['content-type'], answer.body]).toEqual([200, 'image/jpeg', picture]);
        expect(answer.headers).not.toHaveProperty('location');
    });

    it('follows at most 2 of a cover\'s redirects, and then hands back the status alone', async () => {
        const target = coverTargets()[0];
        const answer = await relay({ method: 'GET', target, headers: {} }, () => new Response(null, { status: 301, headers: { location: target } }));

        expect([answer.sent.length, answer.status, answer.body.byteLength, answer.headers['x-folia-relay']]).toEqual([3, 301, 0, undefined]);
        expect(answer.headers).not.toHaveProperty('location');
    });

    it.each([
        ['a host no rule lists', 'https://elsewhere.example/music/photo_new/x.jpg'],
        ['another rule (a KuGou cover from a QQ one)', 'https://imge.kugou.com/stdmusic/400/x.jpg'],
        ['a path the rule does not list', 'https://y.gtimg.cn/music/other/x.jpg'],
        ['a port', 'https://y.gtimg.cn:8443/music/photo_new/x.jpg'],
        ['no address at all', 'http://[bad'],
    ])('refuses a cover\'s redirect to %s, fetching nothing more', async (_label, location) => {
        const answer = await relay(
            { method: 'GET', target: coverTargets()[0], headers: {} },
            () => new Response(null, { status: 302, headers: { location } }),
        );

        expect([answer.sent.length, answer.status, answer.headers['x-folia-relay']]).toEqual([1, 502, 'refused']);
        expect(answer.headers).not.toHaveProperty('location');
    });

    it('follows no redirect: hands back the platform\'s 302 without where it leads', async () => {
        const answer = await relay(KUGOU[2][1], () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example/' } }));

        expect(answer.sent[0].redirect).toBe('manual');
        expect(answer.status).toBe(302);
        expect(answer.headers).not.toHaveProperty('location');
    });

    it('answers itself as failed for too large an answer', async () => {
        const huge = new Uint8Array(LYRIC_PROXY_TABLE.maxResponseBytes + 1);
        const answer = await relay(KUGOU[0][1], () => new Response(huge));

        expect([answer.status, answer.headers['x-folia-relay']]).toEqual([502, 'failed']);
        answerHeadersOk(answer.headers);
    });

    it('hands on the platform\'s Retry-After', async () => {
        const answer = await relay(QQ[0][1], () => new Response('', { status: 429, headers: { 'retry-after': '25' } }));

        expect([answer.status, answer.headers['retry-after'], answer.headers['x-folia-relay']]).toEqual([429, '25', undefined]);
    });

    it('refuses a request without a target, marked as its own', async () => {
        const answer = await relay({ method: 'GET', target: '', headers: {} });

        expect([answer.status, answer.headers['x-folia-relay'], answer.sent.length]).toEqual([400, 'refused', 0]);
        answerHeadersOk(answer.headers);
    });
});

describe('relayLyricProxyRequest', () => {
    const playInfo = 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=ABC';
    const capOf = (target: string, method = 'GET') => {
        const found = lyricProxyTarget(target, method);
        return found.ok ? found.rule.maxResponseBytes ?? LYRIC_PROXY_TABLE.maxResponseBytes : 0;
    };

    it('caps an answer by its rule: room for a playlist page of 1000 songs (2.0 MB measured) and an original cover', async () => {
        expect(capOf(MUSICU, 'POST')).toBeGreaterThanOrEqual(3 * 2_100_000);
        expect(capOf(coverTargets()[2])).toBeGreaterThanOrEqual(5 * 1024 * 1024);
        const tooLarge = await relayLyricProxyRequest({
            targetUrl: playInfo,
            readHeader: () => undefined,
            fetchImpl: (async () => new Response(new Uint8Array(capOf(playInfo) + 1))) as unknown as typeof fetch,
        });
        expect([tooLarge.status, tooLarge.relay]).toEqual([502, 'failed']);
    });

    it('has a time limit, and answers itself as failed when the platform is not reached or does not answer in time', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{}'));
        await relayLyricProxyRequest({ targetUrl: playInfo, readHeader: () => undefined, fetchImpl });
        expect(fetchImpl.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);

        const failing = (error: Error) => relayLyricProxyRequest({
            targetUrl: playInfo, readHeader: () => undefined, fetchImpl: (async () => { throw error; }) as unknown as typeof fetch,
        });
        const unreachable = await failing(new TypeError('fetch failed'));
        const timedOut = await failing(new DOMException('timed out', 'TimeoutError'));
        expect([unreachable.status, unreachable.relay, timedOut.status, timedOut.relay]).toEqual([502, 'failed', 504, 'failed']);
    });

    it('gives musicu and covers longer than the others: 20 s and 15 s, the rest the table\'s 8 s', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        const fetchImpl = (async () => new Response('{}')) as unknown as typeof fetch;
        await relayLyricProxyRequest({ targetUrl: MUSICU, method: 'POST', readHeader: () => 'application/json', body: QQ[0][1].body, fetchImpl });
        await relayLyricProxyRequest({ targetUrl: coverTargets()[0], readHeader: () => undefined, fetchImpl });
        await relayLyricProxyRequest({ targetUrl: playInfo, readHeader: () => undefined, fetchImpl });
        await relayLyricProxyRequest({ targetUrl: KUGOU[0][1].target, readHeader: () => undefined, fetchImpl });

        expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([20_000, 15_000, 8000, 8000]);
    });

    it('takes a list parameter only as an array of its bounds, each item as listed', async () => {
        const base = JSON.parse(QQ.find(([label]) => label === 'the aliases of 41 singers')?.[1].body ?? '');
        const withMids = (mids: unknown) => ({ ...base, singers: { ...base.singers, param: { ...base.singers.param, singer_mids: mids } } });
        const sent = async (body: unknown) => {
            const fetchImpl = vi.fn(async () => new Response('{}'));
            await relayLyricProxyRequest({
                targetUrl: MUSICU, method: 'POST', readHeader: () => 'application/json', body: JSON.stringify(body), fetchImpl: fetchImpl as unknown as typeof fetch,
            });
            return fetchImpl.mock.calls.length;
        };

        expect(await sent(withMids(['0025NhlN2yWrP4']))).toBe(1);
        for (const mids of [[], Array.from({ length: 41 }, () => 'a'), ['a-b'], ['x'.repeat(33)], [1], 'abc', { 0: 'a' }]) {
            expect([mids, await sent(withMids(mids))]).toEqual([mids, 0]);
        }
    });

    it('refuses too large a request body', async () => {
        const fetchImpl = vi.fn();
        const answer = await relayLyricProxyRequest({
            targetUrl: MUSICU,
            method: 'POST',
            readHeader: () => 'application/json',
            body: ' '.repeat(LYRIC_PROXY_TABLE.maxRequestBytes + 1),
            fetchImpl: fetchImpl as unknown as typeof fetch,
        });

        expect([answer.status, answer.relay]).toEqual([413, 'refused']);
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});

describe('the relays\' preflight', () => {
    it.each([
        ['api-ts/lyric-proxy.ts', vercelLyricProxy],
        ['api/lyric-proxy.js', builtLyricProxy],
    ])('%s allows GET and POST only and exposes the relay\'s outcome', async (_file, handler) => {
        const headers: Record<string, string> = {};
        const res = { setHeader: (key: string, value: string) => { headers[key] = value; }, status: () => ({ end: () => undefined }) };
        await (handler as (req: unknown, res: unknown) => Promise<unknown>)({ method: 'OPTIONS', query: {}, headers: {} }, res);

        expect(headers['Access-Control-Allow-Methods']).toBe('GET,POST,OPTIONS');
        expect(headers['Access-Control-Expose-Headers']).toBe('X-Folia-Relay');
    });

    it('worker/lyric-proxy.ts allows GET and POST only and exposes the relay\'s outcome', async () => {
        const response = await handleLyricProxy(new Request('https://folia.example/api/lyric-proxy', { method: 'OPTIONS' }));

        expect(response.headers.get('access-control-allow-methods')).toBe('GET,POST,OPTIONS');
        expect(response.headers.get('access-control-expose-headers')).toBe('X-Folia-Relay');
    });

    it('dev/lyricRelay/devLyricProxyPlugin.mjs allows GET and POST only and exposes the relay\'s outcome', async () => {
        const headers: Record<string, string> = {};
        const res = { statusCode: 0, setHeader: (key: string, value: string) => { headers[key] = value; }, end: () => undefined };
        await handleDevLyricProxy({ url: '/api/lyric-proxy', method: 'OPTIONS', headers: {} } as never, res as never, () => undefined);

        expect(headers['Access-Control-Allow-Methods']).toBe('GET,POST,OPTIONS');
        expect(headers['Access-Control-Expose-Headers']).toBe('X-Folia-Relay');
    });
});
