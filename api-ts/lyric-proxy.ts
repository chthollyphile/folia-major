import {
  LYRIC_FALLBACK_RELAY_USE,
  LYRIC_RELAY_CORS_HEADERS,
  lyricFallbackRelayPlatforms,
  lyricRelayOwnAnswer,
  lyricRelayResponseHeaders,
  relayLyricFallbackRequest,
  type LyricRelayAnswer,
} from '../shared/lyricRelay.mjs';
import { relayLyricProxyRequest } from '../shared/lyricProxyRelay.mjs';

// 当前文件：Vercel 歌词请求代理函数的 TypeScript 源文件（Docker 的 backend 跑它编出的 api/lyric-proxy.js）。
// 匿名保底的请求（`use=fallback`）按 shared/lyricRelay.mjs 的放行表走；其余请求（网页版音源、封面）按 shared/lyricProxyRelay.mjs
// 的放行表走。两种都只放行表里的端点、只转表里的头，回答一律是纯文本（封面是验过的图片类型），中转自己的拒绝与失败带 X-Folia-Relay。
// 带哪几家保底由运行时的 FOLIA_LYRIC_FALLBACK_PLATFORMS 定；没设时按 APP_RELEASE_CHANNEL：Docker 的 backend 镜像设了 docker
// （deploy/docker/images/backend.Dockerfile），是自托管的那几家，其余（Vercel）是公共网页站的那几家（shared/lyricFallbackHosts.mjs 的 defaults）。

// What the relay reads of a request and writes of a response: the same on Vercel and under Express (Docker).
interface RelayRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface RelayResponse {
  setHeader(key: string, value: string): unknown;
  status(code: number): { send(body: Buffer): unknown };
}

// The text of a request body as Express (Docker) or Vercel handed it. A body parsed from JSON is written back as JSON;
// one parsed from anything else (a form) is no caller's: refused rather than re-serialised into something else.
function requestBodyText(body: unknown, contentType: string): { text?: string } | null {
  if (body === undefined || body === null) return {};
  if (typeof body === 'string') return { text: body };
  if (Buffer.isBuffer(body)) return { text: body.toString('utf8') };
  if (/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType.trim())) return { text: JSON.stringify(body) };
  return null;
}

// Whether the request is marked as the lyric fallback's (`use=fallback`).
const isFallbackUse = (req: { query?: Record<string, unknown> }): boolean => req.query?.use === LYRIC_FALLBACK_RELAY_USE;

const headerOf = (req: RelayRequest, name: string): string | undefined => {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(', ') : value;
};

// One request through the relay: the fallback's table when it is marked so, else the relay's own (shared/).
async function relay(req: RelayRequest, res: RelayResponse, targetUrl: string, fallback: boolean): Promise<unknown> {
  const method = (req.method ?? 'GET').toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? requestBodyText(req.body, headerOf(req, 'content-type') ?? '') : {};
  const readHeader = (name: string) => headerOf(req, name);
  let answer: LyricRelayAnswer;
  if (body === null) answer = lyricRelayOwnAnswer('refused', 415, 'body type not taken');
  else if (fallback) {
    answer = await relayLyricFallbackRequest({
      targetUrl, method, readHeader, body: body.text, platforms: lyricFallbackRelayPlatforms(process.env),
    });
  } else answer = await relayLyricProxyRequest({ targetUrl, method, readHeader, body: body.text });
  if (answer.relay) console.warn(`[lyric-proxy] ${fallback ? 'fallback ' : ''}${answer.relay}: ${answer.reason}`);
  Object.entries(lyricRelayResponseHeaders(answer)).forEach(([name, value]) => res.setHeader(name, value));
  return res.status(answer.status).send(Buffer.from(answer.body));
}

export default async function handler(req: any, res: any) {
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

  return relay(req as RelayRequest, res as RelayResponse, targetUrl, isFallbackUse(req as { query?: Record<string, unknown> }));
}
