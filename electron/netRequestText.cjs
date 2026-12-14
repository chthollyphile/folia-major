'use strict';

// electron/netRequestText.cjs
// A GET that reads a small text answer through Electron's `net.request` instead of `net.fetch` / `session.fetch`.
// Electron's fetch builds a WHATWG Response inside a ClientRequest 'response' listener; a status outside 200-599
// (a misbehaving proxy can answer one) makes that constructor throw there, where no caller's try/catch or promise
// sees it, and the main process dies of an uncaughtException. Here the status is only a number we check.

/**
 * Reads `url` as text. Rejects on a network error, a status outside 200-299, an answer over `maxBytes`, or `signal`
 * aborting. `net` is Electron's `net` module (or a fake with the same `request`), `session` the session to send it on.
 */
const readNetRequestText = ({ net, session, url, headers = {}, signal, maxBytes = 1024 * 1024 }) => new Promise((resolve, reject) => {
    const host = (() => {
        try {
            return new URL(url).host;
        } catch {
            return String(url);
        }
    })();
    if (signal?.aborted) {
        reject(signal.reason ?? new Error(`Request to ${host} was aborted.`));
        return;
    }

    let settled = false;
    let request = null;
    const onAbort = () => {
        finish(signal.reason ?? new Error(`Request to ${host} was aborted.`));
        try {
            request?.abort();
        } catch { /* already finished */ }
    };
    const finish = (error, text) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.('abort', onAbort);
        if (error) reject(error);
        else resolve(text);
    };

    try {
        request = net.request({ method: 'GET', url, session, redirect: 'follow' });
        for (const [name, value] of Object.entries(headers)) {
            request.setHeader(name, value);
        }
    } catch (error) {
        finish(error);
        return;
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });

    request.on('response', (response) => {
        const status = Number(response.statusCode);
        if (!(status >= 200 && status < 300)) {
            finish(new Error(`Request to ${host} failed: ${status} ${response.statusMessage ?? ''}`.trim()));
            try {
                request.abort();
            } catch { /* already finished */ }
            return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
            if (settled) return;
            size += chunk.length;
            if (size > maxBytes) {
                finish(new Error(`Answer from ${host} is larger than ${maxBytes} bytes.`));
                try {
                    request.abort();
                } catch { /* already finished */ }
                return;
            }
            chunks.push(Buffer.from(chunk));
        });
        response.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
        response.on('error', (error) => finish(error instanceof Error ? error : new Error(String(error))));
        response.on('aborted', () => finish(new Error(`Answer from ${host} was cut off.`)));
    });
    request.on('error', (error) => finish(error instanceof Error ? error : new Error(String(error))));
    request.on('abort', () => finish(new Error(`Request to ${host} was aborted.`)));
    request.end();
});

module.exports = { readNetRequestText };
