import table from './lyricProxyHosts.mjs';
import { lyricFallbackQuery, lyricRelayOwnAnswer, relayLyricRequestByRule } from './lyricRelay.mjs';

// shared/lyricProxyRelay.mjs
// The lyric relay's unmarked use (no `use=fallback`): the web build's own sources and its cover cache, by the table of
// shared/lyricProxyHosts.mjs. Every web relay (api-ts/lyric-proxy.ts and its build in api/ for Vercel and the Docker
// backend, worker/lyric-proxy.ts, the dev server's in dev/lyricRelay/devLyricProxyPlugin.mjs) calls relayLyricProxyRequest;
// what it guarantees is at the top of shared/lyricRelay.mjs, which makes the request.

/** The table as it is in shared/lyricProxyHosts.mjs. */
export const LYRIC_PROXY_TABLE = table;

const parsedTarget = (targetUrl) => {
    try {
        return new URL(targetUrl);
    } catch {
        return null;
    }
};

// `*.` and a domain: any name under it (not the domain itself, which is listed on its own where it is meant).
const hostMatches = (pattern, hostname) => (
    pattern.startsWith('*.') ? hostname.endsWith(pattern.slice(1)) : hostname === pattern
);

const ruleMatches = (rule, url, verb) => {
    if (!rule.methods.includes(verb)) return false;
    if (rule.origin) return rule.origin === url.origin && rule.paths.includes(url.pathname);
    return rule.schemes.includes(url.protocol)
        && url.port === ''
        && rule.hosts.some(pattern => hostMatches(pattern, url.hostname))
        && rule.pathPrefixes.some(prefix => url.pathname.startsWith(prefix));
};

/**
 * What the relay does with `method` to `targetUrl` in its unmarked use: the rule that lets it through and the address
 * that goes out (its query written out again: lyricFallbackQuery for a rule that lists its parameters, any query within
 * `anyQuery.maxLength` for one that takes any), or why it is refused. The body is not looked at here.
 * @param {string} targetUrl
 * @param {string} method
 */
export const lyricProxyTarget = (targetUrl, method) => {
    const url = parsedTarget(targetUrl);
    // An escape in the path is never one of the table's: refused before a gateway can decode it into another path.
    if (!url || url.username || url.password || url.pathname.includes('%')) return { ok: false, reason: 'not in the lyric relay table' };
    const verb = String(method || 'GET').toUpperCase();
    const rule = table.rules.find(candidate => ruleMatches(candidate, url, verb));
    if (!rule) return { ok: false, reason: 'not in the lyric relay table' };
    if (rule.anyQuery) {
        const search = new URLSearchParams(url.searchParams).toString();
        if (search.length > rule.anyQuery.maxLength) return { ok: false, reason: 'query too long' };
        return { ok: true, rule, href: `${url.origin}${url.pathname}${search ? `?${search}` : ''}` };
    }
    const query = lyricFallbackQuery(rule, url);
    if (!query.ok) return query;
    return { ok: true, rule, href: `${url.origin}${url.pathname}${query.search}` };
};

/**
 * One unmarked request of the lyric relay, as every web relay makes it (the top of this file).
 * @param {{ targetUrl: string, method?: string, readHeader: (name: string) => string | null | undefined,
 *   body?: string | Uint8Array | null, fetchImpl?: typeof fetch }} request
 * @returns {Promise<import('./lyricRelay.mjs').LyricRelayAnswer>}
 */
export const relayLyricProxyRequest = async ({ targetUrl, method = 'GET', readHeader, body, fetchImpl = fetch }) => {
    const target = lyricProxyTarget(targetUrl, method);
    if (!target.ok) return lyricRelayOwnAnswer('refused', 403, target.reason);
    return relayLyricRequestByRule(target.rule, target.href, {
        method,
        readHeader,
        body,
        fetchImpl,
        limits: table,
        // A cover's redirect (its rule's `followRedirects`) is checked as the page's address was.
        redirectTarget: location => lyricProxyTarget(location, method),
    });
};
