import { lyricFallbackRelayWebUrl, requestLyricProxyOnDesktop } from '../lyricProxy';

// src/services/lyricFallback/transport.ts
// How a request of the anonymous lyric fallback leaves the app. A platform's fallback only says what to ask
// ({ url, method, headers?, body? }); this file sends it through the app's own lyric relay, which lets it through by the
// fallback's table only (shared/lyricFallbackHosts.mjs) and sets the platform's fixed headers itself:
//
// | runtime                          | route                                                                   |
// | -------------------------------- | ----------------------------------------------------------------------- |
// | desktop (the preload's bridge)   | IPC lyric-proxy-fetch, marked `use: 'fallback'` (electron/main.cjs)     |
// | web (Vercel, Cloudflare, Docker, | `/api/lyric-proxy?…&use=fallback` on the page's own origin; the site's  |
// |   the dev server)                |   cookie goes with it (a Vercel deployment's protection reads it) and   |
// |                                  |   the relay drops it                                                    |
//
// The answer is the platform's text for a 2xx; anything else is thrown as a LyricFallbackRequestError whose `kind` the
// gate's breaker reads (gate.ts):
// - 'refused': the relay would not send it (not in the table; its own answer, marked so, whatever its status). Says
//   nothing of the platform: it never adds to the breaker's run of network failures, though like any failure that is
//   not one it ends that run (gate.ts).
// - 'network': the platform was not reached (the relay says so, or the relay itself was not), or it answered 5xx (down,
//   or overloaded) or 3xx (the relay follows no redirect, and a platform redirects to a verification page): an answer
//   that is no answer, three in a row of which pause the platform. A 5xx of the relay itself not marked as its own (it
//   broke) counts the same: the platform is not to be reached through it either.
// - 'rate-limited': 429 / 403 of the platform.
// - 'http': any other status (4xx): what was asked was wrong, not the platform.
// Logs name the host, the status, the relay's reason for an answer of its own (shared/lyricRelay.mjs words it without
// what was asked: a table parameter's name at most) and the time taken, never the address (it holds the song asked for).

/** One request a platform's fallback makes. */
export interface LyricFallbackRequest {
    url: string;
    method?: 'GET' | 'POST';
    /** Only Content-Type and those the table lets pass for the address reach the platform. */
    headers?: Record<string, string>;
    body?: string;
}

/** The platform's answer to a request, a 2xx. */
export interface LyricFallbackResponse {
    status: number;
    text: string;
}

export type LyricFallbackRequestErrorKind = 'rate-limited' | 'network' | 'refused' | 'http';

export class LyricFallbackRequestError extends Error {
    constructor(
        public readonly kind: LyricFallbackRequestErrorKind,
        message: string,
        public readonly httpStatus?: number,
    ) {
        super(message);
        this.name = 'LyricFallbackRequestError';
    }
}

/** Sends one request of the fallback. */
export type LyricFallbackTransport = (request: LyricFallbackRequest) => Promise<LyricFallbackResponse>;

type DesktopRelay = (url: string, init: { method: string; headers: Record<string, string>; body?: string; use: 'fallback' }) => Promise<{
    status: number;
    bodyText: string;
    relay?: 'refused' | 'failed';
}>;

export interface LyricFallbackTransportOptions {
    /** The desktop bridge; left out, the preload's where there is one. Null: the web route. */
    desktop?: DesktopRelay | null;
    fetchImpl?: typeof fetch;
    now?: () => number;
}

// How long the page waits for the web relay: the relay's own limit (the table's 5 s) and a second to answer it.
const WEB_RELAY_WAIT_MS = 6_000;

const hostOf = (url: string): string => {
    try {
        return new URL(url).host;
    } catch {
        return 'an unreadable address';
    }
};

const preloadRelay = (): DesktopRelay | null => {
    if (typeof window === 'undefined' || !window.electron?.fetchLyricProxy) return null;
    return (url, init) => requestLyricProxyOnDesktop(url, init) ?? Promise.reject(new Error('the desktop relay went away'));
};

// The reason the relay gives in the body of an answer of its own: one line, cut short.
const relayReasonOf = (text: string): string => text.split('\n', 1)[0].trim().slice(0, 160);

/** The answer as the gate reads it (the top of this file). */
const settle = (host: string, status: number, relay: string | null, text: string): LyricFallbackResponse => {
    if (relay === 'refused') throw new LyricFallbackRequestError('refused', `${host}: the relay refused the request (${relayReasonOf(text)})`);
    if (relay === 'failed') throw new LyricFallbackRequestError('network', `${host}: not reached (${status}, ${relayReasonOf(text)})`);
    if (status === 429 || status === 403) throw new LyricFallbackRequestError('rate-limited', `${host}: answered ${status}`, status);
    if (status >= 500 || (status >= 300 && status < 400)) throw new LyricFallbackRequestError('network', `${host}: answered ${status}`, status);
    if (status < 200 || status >= 300) throw new LyricFallbackRequestError('http', `${host}: answered ${status}`, status);
    return { status, text };
};

/** The transport for this runtime (the table at the top of this file). */
export const createLyricFallbackTransport = (options: LyricFallbackTransportOptions = {}): LyricFallbackTransport => {
    const now = options.now ?? (() => Date.now());
    return async (request) => {
        const host = hostOf(request.url);
        const method = request.method ?? 'GET';
        const headers = request.headers ?? {};
        const desktop = options.desktop === undefined ? preloadRelay() : options.desktop;
        const startedAt = now();
        let status: number;
        let relay: string | null;
        let text: string;
        try {
            if (desktop) {
                const answer = await desktop(request.url, { method, headers, ...(request.body === undefined ? {} : { body: request.body }), use: 'fallback' });
                status = answer.status;
                relay = answer.relay ?? null;
                text = answer.bodyText;
            } else {
                const fetchImpl = options.fetchImpl ?? fetch;
                const response = await fetchImpl(lyricFallbackRelayWebUrl(request.url), {
                    method,
                    headers,
                    ...(request.body === undefined ? {} : { body: request.body }),
                    credentials: 'same-origin',
                    signal: AbortSignal.timeout(WEB_RELAY_WAIT_MS),
                });
                status = response.status;
                relay = response.headers.get('X-Folia-Relay');
                text = await response.text();
            }
        } catch (error) {
            console.warn(`[LyricFallback] ${method} ${host}: the relay was not reached (${now() - startedAt} ms)`, error);
            throw new LyricFallbackRequestError('network', `${host}: the relay was not reached`);
        }
        try {
            return settle(host, status, relay, text);
        } catch (error) {
            const own = relay ? ` (relay ${relay}: ${relayReasonOf(text)})` : '';
            console.warn(`[LyricFallback] ${method} ${host}: ${status}${own} in ${now() - startedAt} ms`, error);
            throw error;
        }
    };
};
