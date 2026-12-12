import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLyricFallbackTransport, LyricFallbackRequestError } from '@/services/lyricFallback/transport';

// test/unit/lyricFallback/transport.test.ts
// How a request of the anonymous lyric fallback leaves the app (src/services/lyricFallback/transport.ts): the desktop
// bridge marked as the fallback's, or the web relay's marked address, and what each answer is read as. Fakes only.

const KUGOU_LYRIC = 'https://krcs.kugou.com/search?hash=abc';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('lyricFallback transport · desktop', () => {
    it('sends the request through the bridge, marked as the fallback\'s', async () => {
        const desktop = vi.fn(async () => ({ status: 200, bodyText: '{"candidates":[]}' }));
        const send = createLyricFallbackTransport({ desktop });
        await expect(send({ url: KUGOU_LYRIC })).resolves.toEqual({ status: 200, text: '{"candidates":[]}' });
        expect(desktop).toHaveBeenCalledWith(KUGOU_LYRIC, { method: 'GET', headers: {}, use: 'fallback' });

        await send({ url: 'https://u.y.qq.com/cgi-bin/musicu.fcg', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        expect(desktop).toHaveBeenLastCalledWith('https://u.y.qq.com/cgi-bin/musicu.fcg', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', use: 'fallback',
        });
    });

    it.each([
        [{ status: 403, bodyText: '', relay: 'refused' as const }, 'refused', undefined],
        [{ status: 504, bodyText: '', relay: 'failed' as const }, 'network', undefined],
        [{ status: 502, bodyText: '', relay: 'failed' as const }, 'network', undefined],
        [{ status: 429, bodyText: '' }, 'rate-limited', 429],
        [{ status: 403, bodyText: '' }, 'rate-limited', 403],
        [{ status: 500, bodyText: '' }, 'http', 500],
    ])('reads %o as %s', async (answer, kind, httpStatus) => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const send = createLyricFallbackTransport({ desktop: async () => answer });
        const failure = await send({ url: KUGOU_LYRIC }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(LyricFallbackRequestError);
        expect(failure).toMatchObject({ kind, httpStatus });
    });

    it('reads a bridge that throws as not reached, and logs the host without the address', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const send = createLyricFallbackTransport({ desktop: () => Promise.reject(new Error('ipc gone')) });
        await expect(send({ url: KUGOU_LYRIC })).rejects.toMatchObject({ kind: 'network' });
        const logged = warn.mock.calls.map(call => String(call[0])).join('\n');
        expect(logged).toContain('krcs.kugou.com');
        expect(logged).not.toContain('hash=abc');
    });
});

describe('lyricFallback transport · web', () => {
    it('asks the relay at its marked address on the page\'s own origin', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
        const send = createLyricFallbackTransport({ desktop: null, fetchImpl });
        await expect(send({ url: KUGOU_LYRIC })).resolves.toEqual({ status: 200, text: 'ok' });
        const [address, init] = fetchImpl.mock.calls[0];
        expect(address).toBe(`/api/lyric-proxy?url=${encodeURIComponent(KUGOU_LYRIC)}&use=fallback`);
        expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin' });
        expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('reads the relay\'s own refusal and failure from its header, a platform\'s 429 as rate-limited', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const answering = (response: () => Response) => createLyricFallbackTransport({ desktop: null, fetchImpl: async () => response() });
        await expect(answering(() => new Response('', { status: 403, headers: { 'X-Folia-Relay': 'refused' } }))({ url: KUGOU_LYRIC }))
            .rejects.toMatchObject({ kind: 'refused' });
        await expect(answering(() => new Response('', { status: 504, headers: { 'X-Folia-Relay': 'failed' } }))({ url: KUGOU_LYRIC }))
            .rejects.toMatchObject({ kind: 'network' });
        await expect(answering(() => new Response('', { status: 429 }))({ url: KUGOU_LYRIC }))
            .rejects.toMatchObject({ kind: 'rate-limited', httpStatus: 429 });
        await expect(createLyricFallbackTransport({ desktop: null, fetchImpl: () => Promise.reject(new TypeError('offline')) })({ url: KUGOU_LYRIC }))
            .rejects.toMatchObject({ kind: 'network' });
    });
});
