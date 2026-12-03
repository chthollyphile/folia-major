import { URL } from 'url';
// 当前文件：Vercel 歌词请求代理函数的 TypeScript 源文件。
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
    'cookie',
    'authorization',
    'proxy-authorization',
    'x-vercel-protection-bypass',
];
function isAllowedLyricProxyHost(hostname) {
    return hostname === 'qq.com' || hostname.endsWith('.qq.com') ||
        hostname === 'y.gtimg.cn' ||
        hostname === 'kugou.com' || hostname.endsWith('.kugou.com') ||
        hostname === 'kgimg.com' || hostname.endsWith('.kgimg.com');
}
const MAX_PROXY_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
function isAllowedProxyTarget(url) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        return false;
    if (url.port && url.port !== (url.protocol === 'https:' ? '443' : '80'))
        return false;
    return isAllowedLyricProxyHost(url.hostname);
}
function proxyErrorResponse(status, error) {
    return new Response(JSON.stringify({ error }), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
    });
}
async function fetchWithAllowedRedirects(initialUrl, init) {
    let currentUrl = initialUrl;
    let currentInit = init;
    for (let redirects = 0;; redirects += 1) {
        const response = await fetch(currentUrl.toString(), { ...currentInit, redirect: 'manual' });
        if (!REDIRECT_STATUSES.has(response.status))
            return response;
        const location = response.headers.get('location');
        if (!location)
            return response;
        if (redirects >= MAX_PROXY_REDIRECTS) {
            return proxyErrorResponse(502, 'Too many redirects');
        }
        let nextUrl;
        try {
            nextUrl = new URL(location, currentUrl);
        }
        catch {
            return proxyErrorResponse(403, 'Forbidden: Redirect domain not allowed');
        }
        if (!isAllowedProxyTarget(nextUrl)) {
            return proxyErrorResponse(403, 'Forbidden: Redirect domain not allowed');
        }
        if (nextUrl.origin !== currentUrl.origin) {
            const headers = new Headers(currentInit.headers);
            headers.delete('cookie');
            headers.delete('authorization');
            currentInit = { ...currentInit, headers };
        }
        if (response.status === 303 ||
            ((response.status === 301 || response.status === 302) &&
                currentInit.method && !['GET', 'HEAD'].includes(currentInit.method))) {
            currentInit = { ...currentInit, method: 'GET', body: undefined };
        }
        currentUrl = nextUrl;
    }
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
    try {
        const targetUrl = new URL(targetUrlStr);
        const hostname = targetUrl.hostname;
        // Security check: only allow proxying to known lyric provider domains
        if (!isAllowedProxyTarget(targetUrl)) {
            return res.status(403).json({ error: 'Forbidden: Domain not allowed' });
        }
        // Filter headers to forward
        const headers = {};
        for (const key of Object.keys(req.headers)) {
            if (!IGNORED_FORWARD_HEADERS.includes(key.toLowerCase())) {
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
        const response = await fetchWithAllowedRedirects(targetUrl, fetchOptions);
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
