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

// worker/lyric-proxy.ts

/**
 * Cloudflare Worker lyric relay. A request of the host's anonymous lyric fallback (`use=fallback`) goes by the table of
 * shared/lyricRelay.mjs, any other one (the web build's sources, its covers) by shared/lyricProxyRelay.mjs: the same
 * endpoints, headers and answers as the Vercel and Docker relays. Which platforms' fallback it relays is the worker
 * variable FOLIA_LYRIC_FALLBACK_PLATFORMS, the public web site's (the table's defaults.web) when not set.
 */

export interface LyricProxyEnv {
  FOLIA_LYRIC_FALLBACK_PLATFORMS?: string;
}

// A Response with any body, even an empty one, cannot have one of these statuses: it throws.
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const answerWith = (answer: LyricRelayAnswer): Response => {
  const headers = new Headers(LYRIC_RELAY_CORS_HEADERS);
  Object.entries(lyricRelayResponseHeaders(answer)).forEach(([name, value]) => headers.set(name, value));
  return new Response(NULL_BODY_STATUSES.has(answer.status) ? null : answer.body, { status: answer.status, headers });
};

export async function handleLyricProxy(request: Request, env: LyricProxyEnv = {}): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: LYRIC_RELAY_CORS_HEADERS });
  }

  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url');
  if (!targetUrl) return answerWith(lyricRelayOwnAnswer('refused', 400, 'missing url parameter'));

  const fallback = url.searchParams.get('use') === LYRIC_FALLBACK_RELAY_USE;
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const relayed = {
    targetUrl,
    method: request.method,
    readHeader: (name: string) => request.headers.get(name),
    body: hasBody ? new Uint8Array(await request.arrayBuffer()) : undefined,
  };
  const answer = fallback
    ? await relayLyricFallbackRequest({
      ...relayed,
      // The public web site's unless the worker variable says otherwise.
      platforms: lyricFallbackRelayPlatforms({ FOLIA_LYRIC_FALLBACK_PLATFORMS: env.FOLIA_LYRIC_FALLBACK_PLATFORMS }),
    })
    : await relayLyricProxyRequest(relayed);
  if (answer.relay) console.warn(`[lyric-proxy] ${fallback ? 'fallback ' : ''}${answer.relay}: ${answer.reason}`);
  return answerWith(answer);
}
