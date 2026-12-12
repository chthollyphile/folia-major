import {
  LYRIC_FALLBACK_RELAY_USE,
  LYRIC_RELAY_TABLE,
  RELAY_OUTCOME_HEADER,
  isLyricRelayCredentialHeader,
  parseLyricFallbackPlatforms,
  relayLyricFallbackRequest,
} from '../shared/lyricRelay.mjs';

// worker/lyric-proxy.ts

/**
 * Cloudflare Worker API Proxy handler.
 * Proxies requests to known lyric provider domains to bypass CORS. A request of the host's anonymous lyric fallback
 * (`use=fallback`) goes by the table of shared/lyricRelay.mjs instead; any other one by the host list below, without the
 * page's credential headers (the site's own cookie is never the platform's). Which platforms' fallback it relays is the
 * worker variable FOLIA_LYRIC_FALLBACK_PLATFORMS, the public web site's (the table's defaults.web) when not set.
 */

export interface LyricProxyEnv {
  FOLIA_LYRIC_FALLBACK_PLATFORMS?: string;
}

export async function handleLyricProxy(request: Request, env: LyricProxyEnv = {}): Promise<Response> {
  const corsHeaders = {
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
  const ignoredForwardHeaders = ['host', 'connection', 'content-length', 'origin', 'referer'];
  const isAllowedLyricProxyHost = (hostname: string): boolean =>
    hostname === 'qq.com' || hostname.endsWith('.qq.com') ||
    hostname === 'kugou.com' || hostname.endsWith('.kugou.com');

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(request.url);
  const targetUrlStr = url.searchParams.get('url');

  if (!targetUrlStr) {
    return new Response(JSON.stringify({ error: 'Missing url parameter' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  if (url.searchParams.get('use') === LYRIC_FALLBACK_RELAY_USE) {
    const hasBody = !['GET', 'HEAD'].includes(request.method);
    const answer = await relayLyricFallbackRequest({
      targetUrl: targetUrlStr,
      method: request.method,
      readHeader: name => request.headers.get(name),
      body: hasBody ? new Uint8Array(await request.arrayBuffer()) : undefined,
      platforms: parseLyricFallbackPlatforms(env.FOLIA_LYRIC_FALLBACK_PLATFORMS, LYRIC_RELAY_TABLE.defaults.web),
    });
    const headers = new Headers(corsHeaders);
    if (answer.contentType) headers.set('Content-Type', answer.contentType);
    if (answer.retryAfter) headers.set('Retry-After', answer.retryAfter);
    if (answer.relay) {
      console.warn(`[lyric-proxy] fallback ${answer.relay}: ${answer.reason}`);
      headers.set(RELAY_OUTCOME_HEADER, answer.relay);
    }
    return new Response(answer.body, { status: answer.status, headers });
  }

  try {
    const targetUrl = new URL(targetUrlStr);
    const hostname = targetUrl.hostname;

    // Security check: only allow proxying to known lyric provider domains
    const isAllowed = isAllowedLyricProxyHost(hostname);

    if (!isAllowed) {
      return new Response(JSON.stringify({ error: 'Forbidden: Domain not allowed' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Filter headers to forward
    const headers = new Headers();
    request.headers.forEach((value, key) => {
      if (!ignoredForwardHeaders.includes(key.toLowerCase()) && !isLyricRelayCredentialHeader(key)) {
        headers.set(key, value);
      }
    });

    const hasBody = ['POST', 'PUT', 'PATCH'].includes(request.method);
    const fetchOptions: RequestInit = {
      method: request.method,
      headers,
    };

    if (hasBody) {
      fetchOptions.body = await request.clone().arrayBuffer();
    }

    const response = await fetch(targetUrl.toString(), fetchOptions);

    const responseHeaders = new Headers(response.headers);
    
    // Add CORS headers to the response
    Object.entries(corsHeaders).forEach(([key, val]) => {
      responseHeaders.set(key, val);
    });

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error('Cloudflare Worker Proxy request failed:', error);
    return new Response(JSON.stringify({ error: 'Proxy request failed', details: String(error) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}
