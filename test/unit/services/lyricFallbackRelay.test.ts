// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import vercelLyricProxy from '../../../api-ts/lyric-proxy';
import builtLyricProxy from '../../../api/lyric-proxy.js';
import { handleLyricProxy } from '../../../worker/lyric-proxy';
import {
    LYRIC_RELAY_TABLE,
    findLyricFallbackRule,
    relayLyricFallbackRequest,
} from '../../../shared/lyricRelay.mjs';
import { resolveLyricFallbackPlatforms } from '../../../dev/build/lyricFallbackPlatforms.mjs';

// test/unit/services/lyricFallbackRelay.test.ts
// The lyric relay's fallback use (shared/lyricRelay.mjs, the table shared/lyricFallbackHosts.json) as each web relay runs
// it: Vercel's source in api-ts/, the file built from it in api/ (Vercel and the Docker backend), Cloudflare's in worker/.
// They let the same requests through, send only the table's headers on, and drop the page's credentials in either use.
// The dev server's relay and the desktop's (vite.config.ts, electron/main.cjs) call the same shared function and are
// not loaded here. A fake fetch records what would leave; nothing does.

const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const KRC_SEARCH = 'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&hash=abc';
const COMPLEX_SEARCH = 'http://complexsearch.kugou.com/v2/search/song?keyword=x';

type Recorded = { url: string; init: RequestInit };

const recordFetch = (answer: () => Response = () => new Response('{"code":0}', { status: 200, headers: { 'content-type': 'application/json' } })) => {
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

type Relayed = { status: number; relay: string | null; sentHeaders: Record<string, string> | null; fetched: number };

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
        ['POST', 'http://u.y.qq.com/cgi-bin/musicu.fcg', false],
        ['POST', 'https://user:pass@u.y.qq.com/cgi-bin/musicu.fcg', false],
        ['GET', KRC_SEARCH, true],
        ['GET', 'https://krcs.kugou.com/searchx', false],
        ['GET', COMPLEX_SEARCH, true],
        ['GET', 'https://complexsearch.kugou.com/v2/search/song', false],
        ['GET', 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=abc', false],
        ['GET', 'https://y.gtimg.cn/music/photo_new/T002R300x300M000x.jpg', false],
        ['GET', 'not a url', false],
    ])('%s %s: let through %s', (method, url, allowed) => {
        // The URL parser folds `..` away before the path is matched: what goes out is what was matched.
        expect(findLyricFallbackRule(url, method, ALL) !== null).toBe(allowed);
    });

    it('lets a platform through only while the deployment carries it', () => {
        expect(findLyricFallbackRule(MUSICU, 'POST', ['kugou'])).toBeNull();
        expect(findLyricFallbackRule(KRC_SEARCH, 'GET', ['kugou'])).not.toBeNull();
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
        const answer = await relay({ method: 'POST', target: MUSICU, headers: PAGE_HEADERS, body: '{"q":1}', use: 'fallback' });

        expect(answer.status).toBe(200);
        expect(answer.relay).toBeNull();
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

        expect(answer.sentHeaders).toMatchObject({ mid: 'm1', 'kg-clienttimems': '123' });
        expect(answer.sentHeaders).not.toHaveProperty('cookie');
        expect(answer.sentHeaders).not.toHaveProperty('x-other');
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

    it('drops the page\'s credentials from a request that is not the fallback\'s too', async () => {
        const answer = await relay({ method: 'GET', target: 'https://c.y.qq.com/some/path', headers: PAGE_HEADERS });

        expect(answer.status).toBe(200);
        expect(answer.sentHeaders).not.toHaveProperty('cookie');
        expect(answer.sentHeaders).not.toHaveProperty('authorization');
        expect(answer.sentHeaders).not.toHaveProperty('x-vercel-protection-bypass');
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
            body: 'x'.repeat(LYRIC_RELAY_TABLE.maxRequestBytes + 1),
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

    it('takes what it is set to, empty as none, and refuses an id it does not know', () => {
        expect(resolveLyricFallbackPlatforms({ ELECTRON: 'true', FOLIA_LYRIC_FALLBACK_PLATFORMS: 'kugou, qq' })).toEqual(['qq', 'kugou']);
        expect(resolveLyricFallbackPlatforms({ FOLIA_LYRIC_FALLBACK_PLATFORMS: '' })).toEqual([]);
        expect(() => resolveLyricFallbackPlatforms({ FOLIA_LYRIC_FALLBACK_PLATFORMS: 'qq,kuwo' })).toThrow(/kuwo/);
    });
});
