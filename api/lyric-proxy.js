import { URL } from 'url';
import { LYRIC_FALLBACK_RELAY_USE, LYRIC_RELAY_TABLE, RELAY_OUTCOME_HEADER, isLyricRelayCredentialHeader, parseLyricFallbackPlatforms, relayLyricFallbackRequest, } from '../shared/lyricRelay.mjs';
// 当前文件：Vercel 歌词请求代理函数的 TypeScript 源文件（Docker 的 backend 跑它编出的 api/lyric-proxy.js）。
// 匿名保底的请求（`use=fallback`）按 shared/lyricRelay.mjs 的放行表走；其余请求按下面的主机名单，转发时丢掉凭据头。
// 带哪几家保底由运行时的 FOLIA_LYRIC_FALLBACK_PLATFORMS 定，没设时是公共网页站的那几家（放行表的 defaults.web）；
// Docker 的 backend 镜像设成自托管的那几家（deploy/docker/images/backend.Dockerfile）。
const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS,PATCH,DELETE,POST,PUT',
    'Access-Control-Allow-Headers': [
        'X-CSRF-Token',
        'X-Requested-With',
        'Accept',
        'Accept-Version',
        'Content-Length',
        'Content-MD5',
        'Content-Type',
        'Date',
        'X-Api-Version',
        'KG-Rec',
        'KG-RC',
        'KG-CLIENTTIMEMS',
        'mid',
        'x-router',
    ].join(', '),
};
const IGNORED_FORWARD_HEADERS = [
    'host',
    'connection',
    'content-length',
    'origin',
    'referer',
];
function isAllowedLyricProxyHost(hostname) {
    return hostname === 'qq.com' || hostname.endsWith('.qq.com') ||
        hostname === 'y.gtimg.cn' ||
        hostname === 'kugou.com' || hostname.endsWith('.kugou.com');
}
// The raw text of a request body as Express (Docker) or Vercel handed it: parsed JSON is written back as JSON.
function requestBodyText(body) {
    if (body === undefined || body === null)
        return undefined;
    if (typeof body === 'string')
        return body;
    if (Buffer.isBuffer(body))
        return body.toString('utf8');
    return JSON.stringify(body);
}
// Whether the request is marked as the lyric fallback's (`use=fallback`).
const isFallbackUse = (req) => req.query?.use === LYRIC_FALLBACK_RELAY_USE;
// A request of the lyric fallback (shared/lyricRelay.mjs).
async function relayFallback(req, res, targetUrl) {
    const answer = await relayLyricFallbackRequest({
        targetUrl,
        method: req.method ?? 'GET',
        readHeader: (name) => {
            const value = req.headers[name.toLowerCase()];
            return Array.isArray(value) ? value.join(', ') : value;
        },
        body: requestBodyText(req.body),
        platforms: parseLyricFallbackPlatforms(process.env.FOLIA_LYRIC_FALLBACK_PLATFORMS, LYRIC_RELAY_TABLE.defaults.web),
    });
    if (answer.relay) {
        console.warn(`[lyric-proxy] fallback ${answer.relay}: ${answer.reason}`);
        res.setHeader(RELAY_OUTCOME_HEADER, answer.relay);
    }
    if (answer.contentType)
        res.setHeader('Content-Type', answer.contentType);
    if (answer.retryAfter)
        res.setHeader('Retry-After', answer.retryAfter);
    return res.status(answer.status).send(Buffer.from(answer.body));
}
export default async function handler(req, res) {
    // Allow CORS for the proxy
    Object.entries(CORS_HEADERS).forEach(([key, value]) => {
        res.setHeader(key, value);
    });
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }
    const { url: targetUrlStr } = req.query;
    if (!targetUrlStr) {
        return res.status(400).json({ error: 'Missing url parameter' });
    }
    if (isFallbackUse(req)) {
        return relayFallback(req, res, String(targetUrlStr));
    }
    try {
        const targetUrl = new URL(targetUrlStr);
        const hostname = targetUrl.hostname;
        // Security check: only allow proxying to known lyric provider domains
        const isAllowed = isAllowedLyricProxyHost(hostname);
        if (!isAllowed) {
            return res.status(403).json({ error: 'Forbidden: Domain not allowed' });
        }
        // Filter headers to forward
        const headers = {};
        for (const key of Object.keys(req.headers)) {
            if (!IGNORED_FORWARD_HEADERS.includes(key.toLowerCase()) && !isLyricRelayCredentialHeader(key)) {
                headers[key] = req.headers[key];
            }
        }
        if (hostname === 'u.y.qq.com') {
            headers.Cookie = 'tmeLoginType=-1;';
            headers['User-Agent'] = 'okhttp/3.14.9';
        }
        // Forward the method and body (if present and method is not GET/HEAD)
        const hasBody = ['POST', 'PUT', 'PATCH'].includes(req.method);
        const fetchOptions = {
            method: req.method,
            headers,
        };
        if (hasBody) {
            if (typeof req.body === 'object') {
                fetchOptions.body = JSON.stringify(req.body);
            }
            else {
                fetchOptions.body = req.body;
            }
        }
        const response = await fetch(targetUrl.toString(), fetchOptions);
        const contentType = response.headers.get('content-type') || '';
        // Forward response headers
        res.setHeader('Content-Type', contentType);
        if (contentType.includes('application/json')) {
            const json = await response.json();
            return res.status(response.status).json(json);
        }
        else {
            const buffer = await response.arrayBuffer();
            return res.status(response.status).send(Buffer.from(buffer));
        }
    }
    catch (error) {
        console.error('Proxy request failed:', error);
        return res.status(500).json({ error: 'Proxy request failed', details: String(error) });
    }
}
