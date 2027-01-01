'use strict';

const { Readable, Writable, isReadable } = require('stream');

// electron/safeNetFetch.cjs
// Electron's `net.fetch` / `session.fetch`, rebuilt on `net.request` with one difference: an answer whose status a
// WHATWG Response cannot hold (outside 200-599, e.g. 101 or 999 from a misbehaving proxy) rejects the fetch.
// Electron builds that Response inside a ClientRequest 'response' listener, so its RangeError escapes every caller's
// catch as an uncaughtException and the main process exits. Use this for any request to a server we do not control.
// Follows Electron 43's lib/browser/api/net-fetch.ts otherwise; schemes other than http(s) go to Electron's own fetch,
// which reads them without a server status.

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

const abortErrorOf = (signal) => signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');

const cancelBody = (request, error) => {
    if (request.body != null && isReadable(request.body)) {
        request.body.cancel(error).catch(() => { /* the stream is already closed */ });
    }
};

/**
 * fetch(input, init) through `net.request` on `session` (the default session when undefined). `net` is Electron's
 * `net` module; `session` an Electron Session or undefined. Resolves to a Response, or rejects: network errors as
 * Electron's fetch does, and a status a Response cannot carry with an Error naming it.
 */
const safeNetFetch = ({ net, session }, input, init) => {
    let request;
    try {
        request = new Request(input, init);
    } catch (error) {
        return Promise.reject(error);
    }

    const protocol = new URL(request.url).protocol;
    if (protocol !== 'http:' && protocol !== 'https:') {
        return session ? session.fetch(input, init) : net.fetch(input, init);
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        const settle = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };

        if (request.signal.aborted) {
            const error = abortErrorOf(request.signal);
            settle(reject, error);
            cancelBody(request, error);
            return;
        }

        const origin = request.headers.get('origin') ?? undefined;
        // Electron cannot send credentials 'same-origin' without an origin.
        const credentials = request.credentials === 'same-origin' && !origin ? 'include' : request.credentials;

        let clientRequest;
        try {
            clientRequest = net.request({
                session,
                method: request.method,
                url: request.url,
                origin,
                credentials,
                cache: request.cache,
                referrerPolicy: request.referrerPolicy,
                redirect: request.redirect,
            });
            // cors is the default mode, but Electron cannot send mode=cors without an origin.
            if (request.mode && (request.mode !== 'cors' || origin)) {
                clientRequest.setHeader('Sec-Fetch-Mode', request.mode);
            }
            for (const [name, value] of request.headers) {
                clientRequest.setHeader(name, value);
            }
        } catch (error) {
            settle(reject, error);
            return;
        }

        let locallyAborted = false;
        request.signal.addEventListener('abort', () => {
            locallyAborted = true;
            const error = abortErrorOf(request.signal);
            settle(reject, error);
            cancelBody(request, error);
            try {
                clientRequest.abort();
            } catch { /* already finished */ }
        }, { once: true });

        clientRequest.on('response', (incoming) => {
            if (locallyAborted || settled) return;
            const status = incoming.statusCode;
            try {
                const headers = new Headers();
                for (const [name, value] of Object.entries(incoming.headers)) {
                    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
                }
                const body = NULL_BODY_STATUS.has(status) || request.method === 'HEAD' ? null : Readable.toWeb(incoming);
                const response = new Response(body, { headers, status, statusText: incoming.statusMessage });
                response.__original_resp = incoming;
                settle(resolve, response);
            } catch (error) {
                settle(reject, new Error(`Request to ${new URL(request.url).host} got an answer fetch cannot hold (status ${status}).`, { cause: error }));
                try {
                    clientRequest.abort();
                } catch { /* already finished */ }
            }
        });

        clientRequest.on('error', (error) => settle(reject, error));

        if (request.body) {
            request.body.pipeTo(Writable.toWeb(clientRequest)).then(
                () => clientRequest.end(),
                (error) => {
                    settle(reject, error);
                    try {
                        clientRequest.abort();
                    } catch { /* already finished */ }
                },
            );
        } else {
            clientRequest.end();
        }
    });
};

/** A fetch(input, init) bound to `net` and, optionally, `session`: what `net.fetch` or `session.fetch` would be. */
const bindSafeNetFetch = (net, session) => (input, init) => safeNetFetch({ net, session }, input, init);

module.exports = { bindSafeNetFetch, safeNetFetch };
