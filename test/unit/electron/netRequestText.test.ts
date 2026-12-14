import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/netRequestText.test.ts
// readNetRequestText: a status a proxy should never send is a rejected read, not an exception thrown out of a listener.

const require = createRequire(import.meta.url);
const { readNetRequestText } = require('../../../electron/netRequestText.cjs') as {
    readNetRequestText: (options: {
        net: { request: (options: unknown) => FakeRequest };
        session?: unknown;
        url: string;
        headers?: Record<string, string>;
        signal?: AbortSignal;
        maxBytes?: number;
    }) => Promise<string>;
};

class FakeRequest extends EventEmitter {
    headers: Record<string, string> = {};
    aborted = false;
    constructor(private readonly answer: (request: FakeRequest) => void) {
        super();
    }
    setHeader(name: string, value: string) {
        this.headers[name] = value;
    }
    abort() {
        this.aborted = true;
    }
    end() {
        queueMicrotask(() => this.answer(this));
    }
}

const respond = (statusCode: number, chunks: string[] = []) => (request: FakeRequest) => {
    const response = Object.assign(new EventEmitter(), { statusCode, statusMessage: 'x' });
    request.emit('response', response);
    for (const chunk of chunks) response.emit('data', Buffer.from(chunk));
    response.emit('end');
};

const fakeNet = (answer: (request: FakeRequest) => void) => {
    const made: FakeRequest[] = [];
    return {
        made,
        net: {
            request: () => {
                const request = new FakeRequest(answer);
                made.push(request);
                return request;
            },
        },
    };
};

const URL_ = 'https://mirror.example/https://github.com/o/r/releases/latest/download/latest.yml';

describe('readNetRequestText', () => {
    it('resolves the text of a 2xx answer and sends the headers', async () => {
        const { net, made } = fakeNet(respond(200, ['version: ', '0.8.4\n']));
        await expect(readNetRequestText({ net, url: URL_, headers: { Accept: 'text/yaml' } })).resolves.toBe('version: 0.8.4\n');
        expect(made[0].headers).toEqual({ Accept: 'text/yaml' });
    });

    it.each([500, 404, 0, 101, 699])('rejects a %i answer instead of throwing', async (status) => {
        const { net, made } = fakeNet(respond(status, ['oops']));
        await expect(readNetRequestText({ net, url: URL_ })).rejects.toThrow(`mirror.example failed: ${status}`);
        expect(made[0].aborted).toBe(true);
    });

    it('rejects on a network error', async () => {
        const { net } = fakeNet((request) => request.emit('error', new Error('net::ERR_CONNECTION_RESET')));
        await expect(readNetRequestText({ net, url: URL_ })).rejects.toThrow('ERR_CONNECTION_RESET');
    });

    it('rejects an answer over maxBytes', async () => {
        const { net } = fakeNet(respond(200, ['0123456789', '0123456789']));
        await expect(readNetRequestText({ net, url: URL_, maxBytes: 15 })).rejects.toThrow('larger than 15 bytes');
    });

    it('rejects and aborts the request when the signal aborts', async () => {
        const controller = new AbortController();
        const { net, made } = fakeNet(() => {});
        const read = readNetRequestText({ net, url: URL_, signal: controller.signal });
        controller.abort(new Error('timed out'));
        await expect(read).rejects.toThrow('timed out');
        expect(made[0].aborted).toBe(true);
    });

    it('rejects at once when the signal has already aborted', async () => {
        const controller = new AbortController();
        controller.abort(new Error('gone'));
        const { net, made } = fakeNet(respond(200, ['x']));
        await expect(readNetRequestText({ net, url: URL_, signal: controller.signal })).rejects.toThrow('gone');
        expect(made).toHaveLength(0);
    });
});
