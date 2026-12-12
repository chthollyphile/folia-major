import table from './lyricFallbackHosts.json' with { type: 'json' };

// shared/lyricRelay.mjs
// The rules of the app's lyric relay (/api/lyric-proxy on the web, IPC lyric-proxy-fetch on the desktop) that every side
// shares: api-ts/lyric-proxy.ts (Vercel, and the Docker backend through api/), worker/lyric-proxy.ts (Cloudflare), the dev
// server's relay (vite.config.ts) and proxyLyricRequest in electron/main.cjs all call this file, so they let the same
// requests through and send the same headers on.
//
// The relay has two uses:
// - the host's anonymous lyric fallback (src/services/lyricFallback/transport.ts), marked `use=fallback` on the web
//   address and `use: 'fallback'` in the desktop request. Only what shared/lyricFallbackHosts.json lists goes through:
//   an exact origin, a path under one of its prefixes, one of its methods, for a platform this deployment carries. The
//   page's headers are dropped except Content-Type and the rule's `pass` list; the rule's fixed headers go over them.
//   No redirect is followed (it could lead past the table), the request and the answer have a size cap, and the request
//   a time limit. That a play address cannot go through is structural: no rule lists one.
// - everything else (the web sources' relays, covers), unmarked: each relay keeps its own host list for it, and drops
//   only the credential headers below on the way (the same-origin cookie a page sends to its own relay is the site's,
//   never the platform's).
// A refusal or failure of the relay itself in fallback use carries the header RELAY_OUTCOME_HEADER, so that the caller
// does not take it for the platform's answer (a 403 of the relay is not a 403 of the platform).

/** The table as it is in shared/lyricFallbackHosts.json. */
export const LYRIC_RELAY_TABLE = table;

/** The value of `use` (web query, desktop init) that marks a request of the lyric fallback. */
export const LYRIC_FALLBACK_RELAY_USE = 'fallback';

/** The header on an answer of the relay itself in fallback use: 'refused' (not let through) or 'failed' (not reached). */
export const RELAY_OUTCOME_HEADER = 'X-Folia-Relay';

/** The platforms the fallback knows, each with rules in the table or to have them. */
export const LYRIC_FALLBACK_PLATFORMS = Object.freeze([...table.platforms]);

/**
 * The platforms a deployment carries from the text of FOLIA_LYRIC_FALLBACK_PLATFORMS: comma separated short ids; not set
 * (undefined, null) is `defaults`; set to empty is none. Ids the table does not know are left out here; the build checks
 * them (dev/build/lyricFallbackPlatforms.mjs).
 * @param {string | null | undefined} value
 * @param {readonly string[]} defaults
 * @returns {string[]}
 */
export const parseLyricFallbackPlatforms = (value, defaults) => {
    if (value === undefined || value === null) return [...defaults];
    return String(value).split(',').map(id => id.trim()).filter(id => LYRIC_FALLBACK_PLATFORMS.includes(id));
};

const pathUnder = (pathname, prefix) => (
    pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)
);

/**
 * The rule that lets `method` to `targetUrl` through in fallback use, for one of `platforms`; null when none does.
 * @param {string} targetUrl
 * @param {string} method
 * @param {readonly string[]} platforms
 */
export const findLyricFallbackRule = (targetUrl, method, platforms) => {
    let url;
    try {
        url = new URL(targetUrl);
    } catch {
        return null;
    }
    if (url.username || url.password) return null;
    const verb = String(method || 'GET').toUpperCase();
    return table.rules.find(rule => (
        platforms.includes(rule.platform)
        && rule.origin === url.origin
        && rule.methods.includes(verb)
        && rule.paths.some(prefix => pathUnder(url.pathname, prefix))
    )) ?? null;
};

/** Whether a header the page sends its relay is a credential, never passed on (either use). */
export const isLyricRelayCredentialHeader = (name) => {
    const lower = String(name).toLowerCase();
    return table.credentialHeaders.includes(lower) || lower.startsWith('x-vercel-');
};

/**
 * The headers a fallback request goes on with: the page's Content-Type (for a method with a body) and the headers the
 * rule lets pass, then the rule's fixed ones over them. `readHeader` reads one of the page's, by any case.
 * @param {{ headers?: Record<string, string>, pass?: string[] }} rule
 * @param {(name: string) => string | null | undefined} readHeader
 * @param {string} method
 */
export const lyricFallbackUpstreamHeaders = (rule, readHeader, method) => {
    /** @type {Record<string, string>} */
    const headers = {};
    const verb = String(method || 'GET').toUpperCase();
    const passed = [...(verb === 'GET' || verb === 'HEAD' ? [] : ['Content-Type']), ...(rule.pass ?? [])];
    passed.forEach((name) => {
        const value = readHeader(name);
        if (typeof value === 'string' && value) headers[name] = value;
    });
    Object.entries(rule.headers ?? {}).forEach(([name, value]) => {
        Object.keys(headers).forEach((known) => { if (known.toLowerCase() === name.toLowerCase()) delete headers[known]; });
        headers[name] = value;
    });
    return headers;
};

const byteLength = (body) => (typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength);

// Reads the answer, `cap` bytes at most: null when it is longer.
const readCapped = async (response, cap) => {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > cap) {
        await response.body?.cancel().catch(() => undefined);
        return null;
    }
    if (!response.body) return new Uint8Array(0);
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > cap) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    chunks.forEach((chunk) => { bytes.set(chunk, at); at += chunk.byteLength; });
    return bytes;
};

/**
 * @typedef {object} LyricFallbackRelayAnswer
 * @property {number} status The platform's status, or the relay's own (with `relay` set).
 * @property {'refused' | 'failed' | null} relay Set when the relay answers itself: refused (not in the table, too
 *   large a request) or failed (not reached, no answer in time, too large an answer).
 * @property {string} reason What the relay's own answer is about; empty for the platform's.
 * @property {string} contentType
 * @property {string | null} retryAfter
 * @property {Uint8Array<ArrayBuffer>} body
 */

/**
 * One request of the lyric fallback, as every relay makes it (the top of this file).
 * @param {{ targetUrl: string, method?: string, readHeader: (name: string) => string | null | undefined,
 *   body?: string | Uint8Array | null, platforms: readonly string[], fetchImpl?: typeof fetch }} request
 * @returns {Promise<LyricFallbackRelayAnswer>}
 */
export const relayLyricFallbackRequest = async ({ targetUrl, method = 'GET', readHeader, body, platforms, fetchImpl = fetch }) => {
    const own = (relay, status, reason) => ({ status, relay, reason, contentType: 'application/json', retryAfter: null, body: new TextEncoder().encode(JSON.stringify({ error: reason })) });
    const rule = findLyricFallbackRule(targetUrl, method, platforms);
    if (!rule) return own('refused', 403, 'not in the lyric fallback table');
    const verb = method.toUpperCase();
    const sendsBody = verb !== 'GET' && verb !== 'HEAD' && body !== undefined && body !== null;
    if (sendsBody && byteLength(body) > table.maxRequestBytes) return own('refused', 413, 'request body too large');
    let response;
    try {
        response = await fetchImpl(targetUrl, {
            method: verb,
            headers: lyricFallbackUpstreamHeaders(rule, readHeader, verb),
            ...(sendsBody ? { body } : {}),
            redirect: 'manual',
            signal: AbortSignal.timeout(table.timeoutMs),
        });
    } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        return own('failed', timedOut ? 504 : 502, timedOut ? 'no answer in time' : 'not reached');
    }
    let bytes;
    try {
        bytes = await readCapped(response, table.maxResponseBytes);
    } catch {
        return own('failed', 502, 'answer cut off');
    }
    if (bytes === null) return own('failed', 502, 'answer too large');
    return {
        status: response.status,
        relay: null,
        reason: '',
        contentType: response.headers.get('content-type') ?? '',
        retryAfter: response.headers.get('retry-after'),
        body: bytes,
    };
};
