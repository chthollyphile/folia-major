import { LYRIC_FALLBACK_RELAY_USE, LYRIC_RELAY_CORS_HEADERS, lyricFallbackRelayPlatforms, lyricRelayOwnAnswer, lyricRelayResponseHeaders, relayLyricFallbackRequest, } from '../shared/lyricRelay.mjs';
import { relayLyricProxyRequest } from '../shared/lyricProxyRelay.mjs';
// The text of a request body as Express (Docker) or Vercel handed it. A body parsed from JSON is written back as JSON;
// one parsed from anything else (a form) is no caller's: refused rather than re-serialised into something else.
function requestBodyText(body, contentType) {
    if (body === undefined || body === null)
        return {};
    if (typeof body === 'string')
        return { text: body };
    if (Buffer.isBuffer(body))
        return { text: body.toString('utf8') };
    if (/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType.trim()))
        return { text: JSON.stringify(body) };
    return null;
}
// Whether the request is marked as the lyric fallback's (`use=fallback`).
const isFallbackUse = (req) => req.query?.use === LYRIC_FALLBACK_RELAY_USE;
const headerOf = (req, name) => {
    const value = req.headers[name.toLowerCase()];
    return Array.isArray(value) ? value.join(', ') : value;
};
// One request through the relay: the fallback's table when it is marked so, else the relay's own (shared/).
async function relay(req, res, targetUrl, fallback) {
    const method = (req.method ?? 'GET').toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const body = hasBody ? requestBodyText(req.body, headerOf(req, 'content-type') ?? '') : {};
    const readHeader = (name) => headerOf(req, name);
    let answer;
    if (body === null)
        answer = lyricRelayOwnAnswer('refused', 415, 'body type not taken');
    else if (fallback) {
        answer = await relayLyricFallbackRequest({
            targetUrl, method, readHeader, body: body.text, platforms: lyricFallbackRelayPlatforms(process.env),
        });
    }
    else
        answer = await relayLyricProxyRequest({ targetUrl, method, readHeader, body: body.text });
    if (answer.relay)
        console.warn(`[lyric-proxy] ${fallback ? 'fallback ' : ''}${answer.relay}: ${answer.reason}`);
    Object.entries(lyricRelayResponseHeaders(answer)).forEach(([name, value]) => res.setHeader(name, value));
    return res.status(answer.status).send(Buffer.from(answer.body));
}
export default async function handler(req, res) {
    Object.entries(LYRIC_RELAY_CORS_HEADERS).forEach(([key, value]) => {
        res.setHeader(key, value);
    });
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }
    const { url: targetUrl } = req.query;
    if (!targetUrl || typeof targetUrl !== 'string') {
        const answer = lyricRelayOwnAnswer('refused', 400, 'missing url parameter');
        Object.entries(lyricRelayResponseHeaders(answer)).forEach(([name, value]) => res.setHeader(name, value));
        return res.status(answer.status).send(Buffer.from(answer.body));
    }
    return relay(req, res, targetUrl, isFallbackUse(req));
}
