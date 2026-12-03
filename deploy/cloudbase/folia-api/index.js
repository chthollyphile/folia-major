import http from 'node:http';
import { pathToFileURL } from 'node:url';

import generateTheme from './api/generate-theme.js';
import generateOpenAITheme from './api/generate-theme_openai.js';
import lyricProxy from './api/lyric-proxy.js';
import qq from './api/qq.js';
import segmentLyrics from './api/segment-lyrics.js';

// CloudBase HTTP function entry: one Node server for the static site's relative /api routes.

const PORT = Number(process.env.PORT || 9000);
const QQ_PREFIX = '/api/qq';
const CORS_ORIGIN = (process.env.FOLIA_CORS_ORIGIN || '').trim();

// The static hosting domain calls this gateway cross-origin, so every answer carries CORS headers.
// The gateway route's safe-domain check is off for /api to avoid a second, duplicated header set;
// the origin is fixed by FOLIA_CORS_ORIGIN when set, otherwise the caller's Origin is echoed.
const applyCors = (req, res) => {
    const origin = CORS_ORIGIN || req.headers.origin;
    if (!origin) return;
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('access-control-allow-headers', 'Content-Type, X-QQ-Session, Authorization, X-Requested-With, Cache-Control');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
};

const readBody = async req => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
};

const parseBody = (body, contentType = '') => {
    if (!body.length) return undefined;
    const text = body.toString('utf8');
    if (contentType.includes('application/json')) {
        try {
            return JSON.parse(text);
        } catch {
            return text;
        }
    }
    return text;
};

const toHeaders = nodeHeaders => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(nodeHeaders)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
            for (const item of value) headers.append(key, item);
        } else {
            headers.set(key, value);
        }
    }
    return headers;
};

const toWebRequest = (req, url, body) => {
    const init = {
        method: req.method,
        headers: toHeaders(req.headers),
    };
    if (!['GET', 'HEAD'].includes(req.method) && body.length) {
        init.body = new Uint8Array(body);
        init.duplex = 'half';
    }
    return new Request(url, init);
};

const createVercelResponse = res => {
    let statusCode = 200;
    const response = {
        status(code) {
            statusCode = code;
            return response;
        },
        setHeader(key, value) {
            res.setHeader(key, value);
            return response;
        },
        json(value) {
            if (!res.hasHeader('content-type')) {
                res.setHeader('content-type', 'application/json; charset=utf-8');
            }
            res.statusCode = statusCode;
            res.end(JSON.stringify(value));
            return response;
        },
        send(value) {
            res.statusCode = statusCode;
            if (Buffer.isBuffer(value) || typeof value === 'string') {
                res.end(value);
            } else {
                res.end(JSON.stringify(value));
            }
            return response;
        },
        end(value) {
            res.statusCode = statusCode;
            res.end(value);
            return response;
        },
    };
    return response;
};

const createVercelRequest = (req, url, body) => ({
    method: req.method,
    headers: req.headers,
    query: Object.fromEntries(url.searchParams),
    body: parseBody(body, req.headers['content-type'] || ''),
    url: `${url.pathname}${url.search}`,
});

const writeWebResponse = async (res, response) => {
    res.statusCode = response.status;
    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const [key, value] of response.headers) {
        if (key.toLowerCase() === 'set-cookie') {
            if (!setCookies.length) setCookies.push(value);
        } else {
            res.setHeader(key, value);
        }
    }
    if (setCookies.length) res.setHeader('set-cookie', setCookies);
    res.end(Buffer.from(await response.arrayBuffer()));
};

const writeJson = (res, status, body) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
};

const route = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;

    applyCors(req, res);

    if (req.method === 'OPTIONS') {
        if (pathname === '/api/lyric-proxy') {
            await lyricProxy(createVercelRequest(req, url, Buffer.alloc(0)), createVercelResponse(res));
        } else {
            res.statusCode = 204;
            res.end();
        }
        return;
    }

    const body = await readBody(req);

    if (pathname === '/health' || pathname === '/api/health') {
        writeJson(res, 200, { ok: true, service: 'folia-api' });
        return;
    }

    if (pathname === '/api/generate-theme') {
        await generateTheme(createVercelRequest(req, url, body), createVercelResponse(res));
        return;
    }

    if (pathname === '/api/lyric-proxy') {
        await lyricProxy(createVercelRequest(req, url, body), createVercelResponse(res));
        return;
    }

    if (pathname === '/api/generate-theme_openai') {
        await writeWebResponse(res, await generateOpenAITheme(toWebRequest(req, url, body)));
        return;
    }

    if (pathname === '/api/segment-lyrics') {
        await writeWebResponse(res, await segmentLyrics(toWebRequest(req, url, body)));
        return;
    }

    if (pathname === QQ_PREFIX || pathname.startsWith(`${QQ_PREFIX}/`)) {
        const target = new URL(url);
        const rest = pathname.slice(QQ_PREFIX.length) || '/';
        target.pathname = QQ_PREFIX;
        target.searchParams.set('path', rest);
        await writeWebResponse(res, await qq(toWebRequest(req, target, body)));
        return;
    }

    writeJson(res, 404, { error: 'Not Found' });
};

export const createFoliaApiServer = () => http.createServer((req, res) => {
    route(req, res).catch(error => {
        console.error('[folia-api] request failed:', error);
        if (!res.headersSent) {
            writeJson(res, 500, { error: 'Internal Server Error' });
        } else {
            res.end();
        }
    });
});

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
    createFoliaApiServer().listen(PORT, '0.0.0.0', () => {
        console.log(`[folia-api] listening on ${PORT}`);
    });
}
