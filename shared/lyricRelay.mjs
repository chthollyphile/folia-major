import table from './lyricFallbackHosts.mjs';

// shared/lyricRelay.mjs
// The rules of the app's lyric relay (/api/lyric-proxy on the web, IPC lyric-proxy-fetch on the desktop) that every side
// shares: api-ts/lyric-proxy.ts (Vercel, and the Docker backend through api/), worker/lyric-proxy.ts (Cloudflare), the dev
// server's relay (dev/lyricRelay/devLyricProxyPlugin.mjs) and the desktop's (electron/lyricFallbackRelay.cjs) all call this
// file, so they let the same requests through and send the same headers on.
//
// The relay has two uses:
// - the host's anonymous lyric fallback (src/services/lyricFallback/transport.ts), marked `use=fallback` on the web
//   address and `use: 'fallback'` in the desktop request. What is guaranteed for it:
//   - only an endpoint shared/lyricFallbackHosts.mjs lists goes out: its exact origin and exact path (a path holding a
//     `%` escape is refused outright: a platform's gateway may decode an encoded slash or dot the URL parser keeps),
//     one of its methods, for a platform this deployment carries, sent as the parsed address, never the text the page
//     gave;
//   - only the query parameters the rule lists, each once and each value within the rule's constraints (no query at
//     all for a rule that lists none); what goes on is the query written out again from the values as read, in the
//     order given (never the page's text), so a parameter spelled with escapes is checked as what it is;
//   - for a generic RPC entry (QQ's musicu) only a JSON body whose every call is one the rule lists;
//     what goes on is the body as the relay read it, written out again (never the page's text), as JSON, its client
//     description cut down to the anonymous lite client's keys; so a play address (QQ's vkey module, or a URL no rule
//     lists) is not asked for through it, nor anything with a sign-in;
//   - the page's headers are dropped except Content-Type and the rule's `pass` list (never a credential); the rule's
//     fixed headers go over them; no cookie reaches the platform, so whatever is asked is asked anonymously;
//   - no redirect is followed (it could lead past the table), the request and the answer have a size cap, the request a
//     time limit; the answer goes back as plain text (nosniff), without the platform's other headers (Set-Cookie).
//   What it does not guarantee: what a listed endpoint answers is the platform's (a search may list any song).
// - everything else, unmarked: the web build's own sources (QQ's musicu, KuGou's signed search and old play info) and the
//   covers it caches. It goes by the other table, shared/lyricProxyHosts.mjs (shared/lyricProxyRelay.mjs), with the same
//   guarantees: an exact endpoint and its listed query and calls (a cover: a listed host and path prefix, its query
//   written out again), the rule's headers only (its fixed ones: QQ's lite client cookie `tmeLoginType=-1`, never the
//   page's), size and time caps, and the answer as plain text, or for a cover only a picture of a listed type (never
//   SVG), as that type. No redirect is followed but a cover's (`followRedirects`, a CDN's http-to-https one): at most
//   that many, each new address checked against the table again and let through only by the same rule; a redirect
//   that is not followed goes back without its Location.
// Either use answers with nothing of the platform's headers but Retry-After, under a Content-Security-Policy that lets
// nothing run or load should a browser open the answer as a page. A refusal or failure of the relay itself
// carries the header RELAY_OUTCOME_HEADER (exposed to other origins, LYRIC_RELAY_CORS_HEADERS), so that the caller does
// not take it for the platform's answer (a 403 of the relay is not a 403 of the platform).

/** The table as it is in shared/lyricFallbackHosts.mjs. */
export const LYRIC_RELAY_TABLE = table;

/** The value of `use` (web query, desktop init) that marks a request of the lyric fallback. */
export const LYRIC_FALLBACK_RELAY_USE = 'fallback';

/** The header on an answer of the relay itself (either use): 'refused' (not let through) or 'failed' (not reached). */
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

/**
 * The table's defaults for where a build or a server runs, by its environment: the desktop (ELECTRON, ELECTRON_DEV),
 * the Docker images (APP_RELEASE_CHANNEL=docker: the gateway's build and the backend), else the public web site.
 * @param {Record<string, string | undefined>} env
 * @returns {readonly string[]}
 */
export const lyricFallbackDefaultsFor = (env) => {
    if (env.ELECTRON === 'true' || env.ELECTRON_DEV === 'true') return table.defaults.desktop;
    if (env.APP_RELEASE_CHANNEL?.trim().toLowerCase() === 'docker') return table.defaults.docker;
    return table.defaults.web;
};

/**
 * The platforms a relay lets through for the fallback, by its environment: FOLIA_LYRIC_FALLBACK_PLATFORMS where set,
 * else the defaults for where it runs (lyricFallbackDefaultsFor).
 * @param {Record<string, string | undefined>} env
 */
export const lyricFallbackRelayPlatforms = (env) => (
    parseLyricFallbackPlatforms(env.FOLIA_LYRIC_FALLBACK_PLATFORMS, lyricFallbackDefaultsFor(env))
);

const parsedTarget = (targetUrl) => {
    try {
        return new URL(targetUrl);
    } catch {
        return null;
    }
};

// The rule of the endpoint `method` to `url` asks, its query not looked at yet.
const routeFor = (url, method, platforms) => {
    if (!url || url.username || url.password) return null;
    // An escape in the path is never one of the table's: refused before a gateway can decode it into another path.
    if (url.pathname.includes('%')) return null;
    const verb = String(method || 'GET').toUpperCase();
    return table.rules.find(rule => (
        platforms.includes(rule.platform)
        && rule.origin === url.origin
        && rule.methods.includes(verb)
        && rule.paths.includes(url.pathname)
    )) ?? null;
};

// Whether `value` meets a parameter's constraints (shared/lyricFallbackHosts.mjs, `query`).
const meets = (spec, value) => {
    if (spec.values && !spec.values.includes(value)) return false;
    if (spec.int) {
        const number = Number(value);
        const [min, max = Number.MAX_SAFE_INTEGER] = spec.int;
        if (!Number.isSafeInteger(number) || String(number) !== value || number < min || number > max) return false;
    }
    if (spec.pattern) {
        // The whole value, however the pattern is anchored; a `g` or `y` pattern keeps a position between calls: refused.
        if (spec.pattern.global || spec.pattern.sticky) return false;
        const match = spec.pattern.exec(value);
        if (!match || match.index !== 0 || match[0] !== value) return false;
    }
    return spec.maxLength === undefined || value.length <= spec.maxLength;
};

/**
 * The query that goes on with `rule` for `url`, or why none may: every parameter one the rule lists, given once, its
 * value within the rule's constraints, every one it requires there. What goes on is the query written out again from
 * the values as read, in the order given, never the page's text ('' for none).
 * @param {{ query?: Readonly<Record<string, { values?: readonly string[], int?: readonly number[], pattern?: RegExp,
 *   maxLength?: number, optional?: boolean }>> }} rule
 * @param {URL} url
 * @returns {{ ok: true, search: string } | { ok: false, reason: string }}
 */
export const lyricFallbackQuery = (rule, url) => {
    const specs = rule.query ?? {};
    const given = [...url.searchParams];
    const seen = new Set();
    for (const [name, value] of given) {
        // Named in the reason only when it is one the table knows: the rest is the page's text.
        if (!Object.hasOwn(specs, name)) return { ok: false, reason: 'a query parameter not in the table' };
        if (seen.has(name)) return { ok: false, reason: `query parameter ${name} given twice` };
        seen.add(name);
        if (!meets(specs[name], value)) return { ok: false, reason: `query parameter ${name} out of the table's bounds` };
    }
    const missing = Object.keys(specs).find(name => !specs[name].optional && !seen.has(name));
    if (missing) return { ok: false, reason: `query parameter ${missing} missing` };
    const search = new URLSearchParams(given).toString();
    return { ok: true, search: search ? `?${search}` : '' };
};

/**
 * What the relay does with `method` to `targetUrl` in fallback use, for one of `platforms`: the rule that lets it
 * through and the address that goes out (its query as lyricFallbackQuery writes it), or why it is refused. The body is
 * not looked at here (lyricFallbackBody).
 * @param {string} targetUrl
 * @param {string} method
 * @param {readonly string[]} platforms
 */
export const lyricFallbackTarget = (targetUrl, method, platforms) => {
    const url = parsedTarget(targetUrl);
    const rule = routeFor(url, method, platforms);
    if (!url || !rule) return { ok: false, reason: 'not in the lyric fallback table' };
    const query = lyricFallbackQuery(rule, url);
    if (!query.ok) return query;
    return { ok: true, rule, href: `${url.origin}${url.pathname}${query.search}` };
};

/**
 * The rule that lets `method` to `targetUrl` through in fallback use, for one of `platforms`, its query included; null
 * when none does. The body is not looked at here (lyricFallbackBody).
 * @param {string} targetUrl
 * @param {string} method
 * @param {readonly string[]} platforms
 */
export const findLyricFallbackRule = (targetUrl, method, platforms) => {
    const target = lyricFallbackTarget(targetUrl, method, platforms);
    return target.ok ? target.rule : null;
};

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

// Whether a JSON value meets a call parameter's constraints (shared/lyricProxyHosts.mjs, `bodyCalls[].param`).
const jsonMeets = (spec, value) => {
    if (spec.list) {
        const { min, max, of } = spec.list;
        if (!Array.isArray(value) || value.length < min || value.length > max) return false;
        if (!value.every(item => jsonMeets(of, item))) return false;
    }
    if (spec.values && !spec.values.some(allowed => allowed === value)) return false;
    if (spec.int) {
        const [min, max] = spec.int;
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return false;
    }
    if (spec.text) {
        if (typeof value !== 'string') return false;
        if (spec.maxLength !== undefined && value.length > spec.maxLength) return false;
        if (spec.pattern && (spec.pattern.global || spec.pattern.sticky)) return false;
        const match = spec.pattern?.exec(value);
        if (spec.pattern && (!match || match.index !== 0 || match[0] !== value)) return false;
    }
    return true;
};

// Whether a call's `param` meets the parameters its entry lists; an entry that lists none takes any.
const paramMeets = (specs, param) => {
    if (!specs) return true;
    if (!isPlainObject(param)) return false;
    if (!Object.entries(param).every(([name, value]) => Object.hasOwn(specs, name) && jsonMeets(specs[name], value))) return false;
    return Object.entries(specs).every(([name, spec]) => spec.optional || Object.hasOwn(param, name));
};

/**
 * The body that goes on with `rule`, or why none may. A rule without `bodyCalls` sends `bodyText` as it came. A rule with
 * them (a generic RPC entry) takes only a JSON object whose keys are `comm` (the client's description) and calls, each
 * `{ module, method, param? }` the rule lists; what goes on is that object as read, written out again, never the text
 * the page sent (a key given twice, or spelled with escapes, is read one way here and could be read another there).
 * `comm` keeps only the keys of `bodyComm` (the anonymous lite client's description), and an id of it only when it is
 * 0 (no account): a sign-in (authst, uin, a key, a cookie) never goes on. Where the call's entry lists its `param`
 * (shared/lyricProxyHosts.mjs), the call's parameters are only those, each within its bounds; `maxBodyCalls` caps how many
 * calls one body holds.
 * @param {{ bodyCalls?: ReadonlyArray<{ module: string, method: string, param?: Readonly<Record<string, object>> }>,
 *   bodyComm?: { keys: readonly string[], zero: readonly string[] }, maxBodyCalls?: number }} rule
 * @param {string | undefined} bodyText
 * @returns {{ ok: true, body: string | undefined } | { ok: false, reason: string }}
 */
export const lyricFallbackBody = (rule, bodyText) => {
    if (!rule.bodyCalls) return { ok: true, body: bodyText };
    let body;
    try {
        body = JSON.parse(bodyText ?? '');
    } catch {
        return { ok: false, reason: 'body is not JSON' };
    }
    if (!isPlainObject(body)) return { ok: false, reason: 'body is not a JSON object' };
    const calls = Object.entries(body).filter(([key]) => key !== 'comm');
    if (calls.length === 0) return { ok: false, reason: 'body holds no call' };
    if ('comm' in body && !isPlainObject(body.comm)) return { ok: false, reason: 'comm is not an object' };
    if (rule.maxBodyCalls !== undefined && calls.length > rule.maxBodyCalls) return { ok: false, reason: 'body holds too many calls' };
    const listedCall = call => (
        isPlainObject(call)
        && Object.keys(call).every(key => key === 'module' || key === 'method' || key === 'param')
        && rule.bodyCalls.find(allowed => allowed.module === call.module && allowed.method === call.method)
    );
    if (!calls.every(([, call]) => listedCall(call))) return { ok: false, reason: 'body holds a call not in the table' };
    const outOfBounds = calls.find(([, call]) => !paramMeets(listedCall(call).param, call.param));
    // Named by its module only: its parameters are the page's text.
    if (outOfBounds) return { ok: false, reason: `a ${outOfBounds[1].module} call's parameters out of the table's bounds` };
    const { keys = [], zero = [] } = rule.bodyComm ?? {};
    const comm = isPlainObject(body.comm)
        ? Object.fromEntries(Object.entries(body.comm).filter(([key, value]) => (
            keys.includes(key) && (!zero.includes(key) || value === 0 || value === '0')
        )))
        : undefined;
    return { ok: true, body: JSON.stringify({ ...(comm ? { comm } : {}), ...Object.fromEntries(calls) }) };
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
 * @typedef {object} LyricRelayAnswer
 * @property {number} status The platform's status, or the relay's own (with `relay` set).
 * @property {'refused' | 'failed' | null} relay Set when the relay answers itself: refused (not in the table, a body
 *   it does not take, too large a request, an answer it does not hand back) or failed (not reached, no answer in time,
 *   too large an answer).
 * @property {string} reason What the relay's own answer is about; empty for the platform's.
 * @property {string | null} retryAfter
 * @property {string} [contentType] A picture's type, for a rule that answers pictures (one of the table's image types);
 *   any other answer is plain text.
 * @property {Uint8Array<ArrayBuffer>} body
 */

/**
 * The relay's own answer: `relay` refused or failed, with `reason`.
 * @param {'refused' | 'failed'} relay
 * @param {number} status
 * @param {string} reason
 * @returns {LyricRelayAnswer}
 */
export const lyricRelayOwnAnswer = (relay, status, reason) => ({
    status, relay, reason, retryAfter: null, body: new TextEncoder().encode(reason),
});

/**
 * The headers every relay answers with, in either use: the body as plain text whatever the platform said it was (the
 * callers read text; a browser must not sniff it into a page), or a picture as the picture type it was checked to be;
 * Retry-After where the platform gave one; the relay's own outcome where it answered itself; a policy that lets nothing
 * run or load, should the answer be opened as a page (a picture read with fetch is not affected). None of the
 * platform's other headers (its Set-Cookie, a redirect's Location) go back.
 * @param {LyricRelayAnswer} answer
 * @returns {Record<string, string>}
 */
export const lyricRelayResponseHeaders = (answer) => ({
    'Content-Type': answer.contentType ?? 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    ...(answer.retryAfter ? { 'Retry-After': answer.retryAfter } : {}),
    ...(answer.relay ? { [RELAY_OUTCOME_HEADER]: answer.relay } : {}),
});

/**
 * The CORS headers of every web relay's answers (either use), its preflight's too. The relay's outcome header is
 * exposed: a page on another origin reads it to tell the relay's own refusal from the platform's answer.
 */
export const LYRIC_RELAY_CORS_HEADERS = Object.freeze({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': ['Content-Type', 'KG-Rec', 'KG-RC', 'KG-CLIENTTIMEMS', 'mid', 'x-router'].join(', '),
    'Access-Control-Expose-Headers': RELAY_OUTCOME_HEADER,
});

// The essence of a Content-Type ('image/jpeg' of 'image/jpeg; charset=x'), lower case.
const mediaTypeOf = value => String(value ?? '').split(';')[0].trim().toLowerCase();

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * One request by `rule` to `href` (the address as the table let it through), as every relay makes it in either use:
 * the body checked by the rule (lyricFallbackBody), the headers the rule allows (lyricFallbackUpstreamHeaders), `limits`
 * on time and size (the rule's own `timeoutMs` and `maxResponseBytes` over the table's); the answer as the rule hands it
 * back (`answer: 'image'`: a picture of one of `limits.imageTypes`, else refused; any other rule: the bytes, as text).
 * A redirect is followed only for a GET by a rule with `followRedirects`, at most that many, and only where
 * `redirectTarget` (the table's own check of an address) lets the new address through by the same rule; the time limit
 * covers them all. A redirect not followed goes back as its status, without its Location.
 * @param {object} rule
 * @param {string} href
 * @param {{ method: string, readHeader: (name: string) => string | null | undefined, body?: string | Uint8Array | null,
 *   fetchImpl: typeof fetch, limits: { timeoutMs: number, maxRequestBytes: number, maxResponseBytes: number,
 *   imageTypes?: readonly string[] },
 *   redirectTarget?: (location: string) => { ok: true, rule: object, href: string } | { ok: false, reason: string } }} request
 * @returns {Promise<LyricRelayAnswer>}
 */
export const relayLyricRequestByRule = async (rule, href, { method, readHeader, body, fetchImpl, limits, redirectTarget }) => {
    const verb = method.toUpperCase();
    const sendsBody = verb !== 'GET' && verb !== 'HEAD' && body !== undefined && body !== null;
    if (sendsBody && byteLength(body) > limits.maxRequestBytes) return lyricRelayOwnAnswer('refused', 413, 'request body too large');
    const given = !sendsBody ? undefined : typeof body === 'string' ? body : new TextDecoder().decode(body);
    const checked = lyricFallbackBody(rule, given);
    if (!checked.ok) return lyricRelayOwnAnswer('refused', 403, checked.reason);
    // The body as checked: re-written for an RPC entry, the page's bytes for any other rule.
    const sent = rule.bodyCalls ? checked.body : body;
    const signal = AbortSignal.timeout(rule.timeoutMs ?? limits.timeoutMs);
    const hops = verb === 'GET' && redirectTarget ? (rule.followRedirects ?? 0) : 0;
    let response;
    let at = href;
    for (let hop = 0; ; hop += 1) {
        try {
            response = await fetchImpl(at, {
                method: verb,
                headers: lyricFallbackUpstreamHeaders(rule, readHeader, verb),
                ...(sendsBody ? { body: sent } : {}),
                redirect: 'manual',
                signal,
            });
        } catch (error) {
            const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
            return lyricRelayOwnAnswer('failed', timedOut ? 504 : 502, timedOut ? 'no answer in time' : 'not reached');
        }
        const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
        if (!location || hop >= hops) break;
        await response.body?.cancel().catch(() => undefined);
        let next;
        try {
            next = redirectTarget(new URL(location, at).href);
        } catch {
            next = { ok: false };
        }
        if (!next.ok || next.rule !== rule) return lyricRelayOwnAnswer('refused', 502, 'redirect leaves the lyric relay table');
        // Never from https down to plain http, though the rule takes both for a first address.
        if (new URL(at).protocol === 'https:' && new URL(next.href).protocol !== 'https:') {
            return lyricRelayOwnAnswer('refused', 502, 'redirect drops https');
        }
        at = next.href;
    }
    let contentType;
    if (rule.answer === 'image') {
        const ok = response.status >= 200 && response.status <= 299;
        contentType = mediaTypeOf(response.headers.get('content-type'));
        if (!ok || !limits.imageTypes?.includes(contentType)) {
            await response.body?.cancel().catch(() => undefined);
            // A platform's refusal keeps its status, without its page; a 2xx that is not a picture is not handed back.
            if (!ok) return { status: response.status, relay: null, reason: '', retryAfter: null, body: new Uint8Array(0) };
            return lyricRelayOwnAnswer('refused', 502, 'answer is not a picture');
        }
    }
    let bytes;
    try {
        bytes = await readCapped(response, rule.maxResponseBytes ?? limits.maxResponseBytes);
    } catch {
        return lyricRelayOwnAnswer('failed', 502, 'answer cut off');
    }
    if (bytes === null) return lyricRelayOwnAnswer('failed', 502, 'answer too large');
    return {
        status: response.status,
        relay: null,
        reason: '',
        retryAfter: response.headers.get('retry-after'),
        ...(contentType ? { contentType } : {}),
        body: bytes,
    };
};

/**
 * One request of the lyric fallback, as every relay makes it (the top of this file).
 * @param {{ targetUrl: string, method?: string, readHeader: (name: string) => string | null | undefined,
 *   body?: string | Uint8Array | null, platforms: readonly string[], fetchImpl?: typeof fetch }} request
 * @returns {Promise<LyricRelayAnswer>}
 */
export const relayLyricFallbackRequest = async ({ targetUrl, method = 'GET', readHeader, body, platforms, fetchImpl = fetch }) => {
    const target = lyricFallbackTarget(targetUrl, method, platforms);
    if (!target.ok) return lyricRelayOwnAnswer('refused', 403, target.reason);
    return relayLyricRequestByRule(target.rule, target.href, { method, readHeader, body, fetchImpl, limits: table });
};
