import { createRequire } from 'node:module';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { resetOpenAICompatibleCapabilities, sendOpenAICompatibleRequest } from '../../../shared/openAICompatibleRequest.mjs';
import { getAiAdapter, inferAiProviderFromUrl } from '../../../shared/ai/providerRegistry.mjs';
import { answered, rejectedWith, requestsFor, simulate } from './adapterHarness';

// test/unit/ai/customAdapter.test.ts
// What the custom adapter (any OpenAI-compatible endpoint nothing is known about) sends — plain
// JSON mode for every schema-carrying ask — and how a 400 naming the format hands the request to
// the transport's response-format fallback, which is how LM Studio and other local servers that
// refuse `json_object` still work. The reasoning ladder keeps the shared check, so only its own
// knobs move it.

const require = createRequire(import.meta.url);
const client = require('../../../electron/aiTextClient.cjs');

const adapter = getAiAdapter('custom')!;
const TASKS = ['segmentation', 'theme', 'test'] as const;

// LM Studio's refusal of JSON mode, verbatim: the wording the shared detector does not know.
// [LMStudio·structured-output]
const LM_STUDIO_REJECTION = JSON.stringify({
    error: { message: "'response_format.type' must be 'json_schema' or 'text'", type: 'invalid_request_error', code: null },
});

beforeEach(() => resetOpenAICompatibleCapabilities());
afterEach(() => vi.restoreAllMocks());

describe('what the custom adapter sends', () => {
    it('sends plain JSON mode on every schema-carrying ask, and nothing on the bare test', () => {
        for (const task of TASKS) {
            for (const { body } of requestsFor('custom', task, 'some-local-model')) {
                if (task === 'test') {
                    expect(body.response_format).toBeUndefined();
                } else {
                    expect(body.response_format).toEqual({ type: 'json_object' });
                }
            }
        }
    });

    it('a local server URL lands on this adapter, whose format the transport may renegotiate', () => {
        expect(inferAiProviderFromUrl('http://127.0.0.1:1234')).toBe('custom');
        expect(adapter.rejectedParameter).toBeTypeOf('function');
    });
});

describe('recognising a format rejection', () => {
    it.each([
        ['structured body', LM_STUDIO_REJECTION],
        ['plain text body', "400: 'response_format.type' must be 'json_schema' or 'text'"],
        ['json_object wording', JSON.stringify({ error: { message: 'json_object is not supported by this server' } })],
    ])('takes the %s naming the format as the format rejected', (_name, body) => {
        expect(adapter.rejectedParameter!(400, body, 'response_format')).toBe(true);
        expect(adapter.rejectedParameter!(422, body, 'json_schema')).toBe(true);
    });

    it.each([
        ['auth failure', 401, { error: { message: 'Invalid API key' } }],
        ['quota', 429, { error: { message: 'Too many requests' } }],
        ['context length', 400, { error: { message: 'This model supports at most 4096 context tokens, however you asked for 9000' } }],
        ['model not loaded', 400, { error: { message: 'Model qwen3-32b is not loaded. Load it in the server tab first.' } }],
    ])('leaves a %s alone', (_name, status, body) => {
        expect(adapter.rejectedParameter!(status, JSON.stringify(body), 'response_format')).toBe(false);
    });

    it('does not take a rate limit that names the format for the format', () => {
        const body = JSON.stringify({ error: { message: 'Concurrency limit exceeded: response_format not supported' } });
        expect(adapter.rejectedParameter!(429, body, 'response_format')).toBe(false);
    });

    it('does not take a format wording for a reasoning knob', () => {
        expect(adapter.rejectedParameter!(400, LM_STUDIO_REJECTION, 'reasoning_effort')).toBe(false);
        expect(adapter.rejectedParameter!(400, LM_STUDIO_REJECTION, 'thinking')).toBe(false);
    });

    it('still reads the shared wordings for a reasoning knob', () => {
        const body = JSON.stringify({ error: { message: 'Bad request', param: 'reasoning_effort', code: 'invalid_value' } });
        expect(adapter.rejectedParameter!(400, body, 'reasoning_effort')).toBe(true);
    });

    it('returns the format error instead of walking the reasoning ladder down', async () => {
        const { bodies, outcome } = await simulate('custom', 'segmentation', 'some-local-model', () => (
            rejectedWith(400, { error: { message: "'response_format.type' must be 'json_schema' or 'text'" } })
        ));
        expect(bodies).toHaveLength(1);
        expect(outcome.result.ok).toBe(false);
        expect(outcome.result.errorBody).toContain("must be 'json_schema' or 'text'");
    });

    it('the desktop theme ask carries the schema but still plain JSON mode', () => {
        // A bare local address gets /v1/chat/completions appended (the LM Studio setup).
        expect(client.normalizeOpenAIChatCompletionsUrl('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234/v1/chat/completions');
        expect(adapter.responseFormat?.('some-local-model', { type: 'object' }, 'dual_theme')).toEqual({ type: 'json_object' });
    });
});

describe('transport negotiation for a local server', () => {
    // Wired the way every real caller wires it (desktop client, worker, api route, segmentation):
    // the adapter's own check decides whether an error rejects the format.
    const send = (apiUrl: string, fetchImpl: typeof fetch) => sendOpenAICompatibleRequest({
        apiUrl,
        provider: 'custom',
        rejectsFormat: adapter.rejectedParameter,
        body: { model: 'qwen3-32b', response_format: { type: 'json_object' } },
        init: { method: 'POST' },
        fetchImpl,
    });

    it('retries once without the format on LM Studio\'s wording, then stops sending it', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const bodies: Record<string, any>[] = [];
        const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
            const body = JSON.parse(String(init?.body));
            bodies.push(body);
            return body.response_format
                ? Response.json({ error: { message: "'response_format.type' must be 'json_schema' or 'text'" } }, { status: 400 })
                : Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
        });

        expect((await send('http://127.0.0.1:1234/v1/chat/completions', fetchImpl as typeof fetch)).ok).toBe(true);
        expect((await send('http://127.0.0.1:1234/v1/chat/completions', fetchImpl as typeof fetch)).ok).toBe(true);
        expect(bodies.map((body) => Boolean(body.response_format))).toEqual([true, false, false]);
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it('keeps sending json_object to a server that accepts it', async () => {
        const bodies: Record<string, any>[] = [];
        const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
            bodies.push(JSON.parse(String(init?.body)));
            return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
        });

        expect((await send('http://relay.example.test/v1', fetchImpl as typeof fetch)).ok).toBe(true);
        expect((await send('http://relay.example.test/v1', fetchImpl as typeof fetch)).ok).toBe(true);
        expect(bodies.map((body) => Boolean(body.response_format))).toEqual([true, true]);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('negotiates per endpoint: another address asks again', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const bodies: Record<string, any>[] = [];
        const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
            const body = JSON.parse(String(init?.body));
            bodies.push(body);
            return body.response_format
                ? Response.json({ error: { message: "'response_format.type' must be 'json_schema' or 'text'" } }, { status: 400 })
                : Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
        });

        expect((await send('http://127.0.0.1:1234/v1/chat/completions', fetchImpl as typeof fetch)).ok).toBe(true);
        expect((await send('http://127.0.0.1:1235/v1/chat/completions', fetchImpl as typeof fetch)).ok).toBe(true);
        expect(bodies.map((body) => Boolean(body.response_format))).toEqual([true, false, true, false]);
    });

    it('an unrelated 400 that merely echoes the format surfaces, and the format is not dropped for good', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const bodies: Record<string, any>[] = [];
        const echo = (_url: unknown, init?: { body?: unknown }) => {
            const body = JSON.parse(String(init?.body));
            bodies.push(body);
            return Promise.resolve(Response.json({
                error: { message: `Invalid parameter: temperature. Request body: ${JSON.stringify(body)}` },
            }, { status: 400 }));
        };

        const refused = await send('http://127.0.0.1:1234/v1/chat/completions', echo as typeof fetch);
        expect(refused.status).toBe(400);
        await send('http://127.0.0.1:1234/v1/chat/completions', echo as typeof fetch);
        expect(bodies.map((body) => Boolean(body.response_format))).toEqual([true, false, true, false]);
    });

    it('the answer a text-mode server returns still walks the runner as success', async () => {
        const { outcome } = await simulate('custom', 'theme', 'some-local-model', () => answered('{"light":{},"dark":{}}'));
        expect(outcome.result.ok).toBe(true);
        expect(outcome.result.content).toBe('{"light":{},"dark":{}}');
    });
});
