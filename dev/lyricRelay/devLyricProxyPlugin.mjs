import {
    LYRIC_FALLBACK_PLATFORMS,
    LYRIC_FALLBACK_RELAY_USE,
    LYRIC_RELAY_CORS_HEADERS,
    lyricRelayOwnAnswer,
    lyricRelayResponseHeaders,
    parseLyricFallbackPlatforms,
    relayLyricFallbackRequest,
} from '../../shared/lyricRelay.mjs';
import { relayLyricProxyRequest } from '../../shared/lyricProxyRelay.mjs';

// dev/lyricRelay/devLyricProxyPlugin.mjs
// 开发服务器（vite）上的 /api/lyric-proxy：和 Vercel、Docker、Cloudflare 的中转一样调 shared/ 的两张放行表
// （`use=fallback` 走 shared/lyricRelay.mjs，其余走 shared/lyricProxyRelay.mjs），回答的头也一样。保底默认放行表里的
// 全部平台，FOLIA_LYRIC_FALLBACK_PLATFORMS 可以收窄。

const readRequestBody = req => new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on('error', reject);
});

const send = (res, answer) => {
    Object.entries(LYRIC_RELAY_CORS_HEADERS).forEach(([name, value]) => res.setHeader(name, value));
    Object.entries(lyricRelayResponseHeaders(answer)).forEach(([name, value]) => res.setHeader(name, value));
    res.statusCode = answer.status;
    res.end(Buffer.from(answer.body));
};

/**
 * 一次 /api/lyric-proxy 请求（node 的 IncomingMessage / ServerResponse）；别的路径交给 next。
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {() => void} next
 * @param {typeof fetch} [fetchImpl]
 */
export const handleDevLyricProxy = async (req, res, next, fetchImpl = fetch) => {
    const requestUrl = new URL(req.url ?? '/', 'http://localhost');
    if (requestUrl.pathname !== '/api/lyric-proxy') {
        next();
        return;
    }
    if (req.method === 'OPTIONS') {
        Object.entries(LYRIC_RELAY_CORS_HEADERS).forEach(([name, value]) => res.setHeader(name, value));
        res.statusCode = 200;
        res.end();
        return;
    }
    const targetUrl = requestUrl.searchParams.get('url');
    if (!targetUrl) {
        send(res, lyricRelayOwnAnswer('refused', 400, 'missing url parameter'));
        return;
    }
    const fallback = requestUrl.searchParams.get('use') === LYRIC_FALLBACK_RELAY_USE;
    const method = req.method ?? 'GET';
    try {
        const relayed = {
            targetUrl,
            method,
            readHeader: (name) => {
                const value = req.headers[name.toLowerCase()];
                return Array.isArray(value) ? value.join(', ') : value;
            },
            body: ['GET', 'HEAD'].includes(method.toUpperCase()) ? undefined : await readRequestBody(req),
            fetchImpl,
        };
        const answer = fallback
            ? await relayLyricFallbackRequest({
                ...relayed,
                platforms: parseLyricFallbackPlatforms(process.env.FOLIA_LYRIC_FALLBACK_PLATFORMS, LYRIC_FALLBACK_PLATFORMS),
            })
            : await relayLyricProxyRequest(relayed);
        if (answer.relay) console.warn(`[lyric-proxy] ${fallback ? 'fallback ' : ''}${answer.relay}: ${answer.reason}`);
        send(res, answer);
    } catch (error) {
        console.error('[lyric-proxy] dev relay failed', error);
        send(res, lyricRelayOwnAnswer('failed', 502, 'relay failed'));
    }
};

/** The vite plugin: the relay on the dev server only (`apply: 'serve'`). */
export const devLyricProxyPlugin = () => ({
    name: 'folia-dev-lyric-proxy',
    apply: /** @type {const} */ ('serve'),
    /** @param {import('vite').ViteDevServer} server */
    configureServer(server) {
        server.middlewares.use((req, res, next) => {
            void handleDevLyricProxy(req, res, next);
        });
    },
});
