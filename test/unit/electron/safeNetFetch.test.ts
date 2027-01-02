import { PassThrough, Writable } from 'node:stream';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/safeNetFetch.test.ts
// safeNetFetch answers like Electron's net.fetch, except that a status no Response can hold rejects the fetch
// instead of throwing out of the request's 'response' listener (which would end the main process).

const require = createRequire(import.meta.url);
type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;
const { bindSafeNetFetch } = require('../../../electron/safeNetFetch.cjs') as {
    bindSafeNetFetch: (net: unknown, session?: unknown) => FetchFn;
};

type Answer = { status: number; statusMessage?: string; headers?: Record<string, string | string[]>; body?: string[] };

class FakeClientRequest extends Writable {
    headers: Record<string, string> = {};
    written: Buffer[] = [];
    aborted = false;
    constructor(readonly options: Record<string, unknown>, private readonly answer: ((request: FakeClientRequest) => void) | null) {
        super();
    }
    setHeader(name: string, value: string) {
        this.headers[name.toLowerCase()] = value;
    }
    _write(chunk: Buffer, _encoding: string, callback: () => void) {
        this.written.push(Buffer.from(chunk));
        callback();
    }
    abort() {
        this.aborted = true;
    }
    end(...args: unknown[]) {
        const result = super.end(...(args as []));
        if (this.answer) queueMicrotask(() => this.answer?.(this));
        return result;
    }
}

const reply = ({ status, statusMessage = '', headers = {}, body = [] }: Answer) => (request: FakeClientRequest) => {
    const incoming = Object.assign(new PassThrough(), { statusCode: status, statusMessage, headers });
    request.emit('response', incoming);
    for (const chunk of body) incoming.write(chunk);
    incoming.end();
};

const fakeNet = (answer: ((request: FakeClientRequest) => void) | null) => {
    const made: FakeClientRequest[] = [];
    const fetched: string[] = [];
    return {
        made,
        fetched,
        net: {
            request: (options: Record<string, unknown>) => {
                const request = new FakeClientRequest(options, answer);
                made.push(request);
                return request;
            },
            fetch: async (input: string) => {
                fetched.push(input);
                return new Response('from electron');
            },
        },
    };
};

describe('safeNetFetch', () => {
    it('answers a 200 with its status, headers and body, and sends the request as Electron does', async () => {
        const { net, made } = fakeNet(reply({ status: 200, statusMessage: 'OK', headers: { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'] }, body: ['hel', 'lo'] }));
        const session = { name: 'persist:x' };
        const response = await bindSafeNetFetch(net, session)('https://example.com/a', { headers: { 'X-Test': '1' }, redirect: 'manual', cache: 'no-store' });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('text/plain');
        expect(response.headers.get('set-cookie')).toBe('a=1, b=2');
        expect(await response.text()).toBe('hello');
        expect(made[0].options).toMatchObject({ session, method: 'GET', url: 'https://example.com/a', redirect: 'manual', cache: 'no-store' });
        expect(made[0].headers['x-test']).toBe('1');
    });

    it('passes non-2xx statuses through like fetch does', async () => {
        const { net } = fakeNet(reply({ status: 500, body: ['broken'] }));
        const response = await bindSafeNetFetch(net)('https://mirror.example/x');
        expect(response.status).toBe(500);
        expect(response.ok).toBe(false);
        expect(await response.text()).toBe('broken');
    });

    it.each([0, 101, 199, 600, 999])('rejects a %i answer instead of throwing out of the listener', async (status) => {
        const { net, made } = fakeNet(reply({ status, body: ['?'] }));
        await expect(bindSafeNetFetch(net)('https://mirror.example/x')).rejects.toThrow(`status ${status}`);
        expect(made[0].aborted).toBe(true);
    });

    it('gives a 204 and a HEAD answer no body', async () => {
        const { net } = fakeNet(reply({ status: 204 }));
        expect((await bindSafeNetFetch(net)('https://example.com/a')).body).toBeNull();
        const head = fakeNet(reply({ status: 200, body: ['ignored'] }));
        expect((await bindSafeNetFetch(head.net)('https://example.com/a', { method: 'HEAD' })).body).toBeNull();
    });

    it('writes a request body before ending the request', async () => {
        const { net, made } = fakeNet(reply({ status: 200, body: ['ok'] }));
        await bindSafeNetFetch(net)('https://example.com/a', { method: 'POST', body: 'payload' });
        expect(Buffer.concat(made[0].written).toString()).toBe('payload');
        expect(made[0].options.method).toBe('POST');
    });

    it('rejects on a network error', async () => {
        const { net } = fakeNet((request) => request.emit('error', new Error('net::ERR_CONNECTION_RESET')));
        await expect(bindSafeNetFetch(net)('https://example.com/a')).rejects.toThrow('ERR_CONNECTION_RESET');
    });

    it('rejects and aborts the request when the signal aborts, and at once when it already has', async () => {
        const { net, made } = fakeNet(null);
        const controller = new AbortController();
        const pending = bindSafeNetFetch(net)('https://example.com/a', { signal: controller.signal });
        controller.abort(new Error('timed out'));
        await expect(pending).rejects.toThrow('timed out');
        expect(made[0].aborted).toBe(true);

        await expect(bindSafeNetFetch(net)('https://example.com/a', { signal: controller.signal })).rejects.toThrow('timed out');
        expect(made).toHaveLength(1);
    });

    it("hands other schemes to Electron's own fetch, on the session when there is one", async () => {
        const { net, made, fetched } = fakeNet(null);
        expect(await (await bindSafeNetFetch(net)('file:///tmp/a.jpg')).text()).toBe('from electron');
        expect(fetched).toEqual(['file:///tmp/a.jpg']);
        const session = { fetch: async () => new Response('from session') };
        expect(await (await bindSafeNetFetch(net, session)('folia-mod://x/y')).text()).toBe('from session');
        expect(made).toHaveLength(0);
    });
});
