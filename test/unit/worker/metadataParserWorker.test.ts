import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildSyltMp3, SYLT_MPEG_FRAMES, WORD_SYNCED_SYLT } from '../helpers/syltMp3';

// test/unit/worker/metadataParserWorker.test.ts
// Embedded synced lyrics as the local-import metadata worker hands them to the library: driven through
// the worker's own message handler, with the real music-metadata parser.

type WorkerReply = { type: 'result' | 'error'; data?: { lyrics?: string }; message?: string; requestId: string };

const workerScope: { onmessage?: (event: MessageEvent) => Promise<void>; postMessage: ReturnType<typeof vi.fn> } = {
    postMessage: vi.fn(),
};

beforeAll(async () => {
    vi.stubGlobal('self', workerScope);
    await import('@/workers/metadataParser.worker');
});

const parseInWorker = async (file: File): Promise<WorkerReply> => {
    workerScope.postMessage.mockClear();
    await workerScope.onmessage!({ data: { type: 'parse-metadata', file, requestId: 'r1' } } as MessageEvent);
    return workerScope.postMessage.mock.calls[0][0] as WorkerReply;
};

describe('metadata worker: embedded SYLT lyrics', () => {
    it('joins word-timed SYLT entries to lines, each at the time of its first word', async () => {
        const file = new File([buildSyltMp3(WORD_SYNCED_SYLT)], 'word-synced.mp3', { type: 'audio/mpeg' });
        const reply = await parseInWorker(file);
        expect(reply.type, reply.message).toBe('result');
        expect(reply.data?.lyrics).toBe('[00:01.000]Hello there\n[00:03.000]How are you');
    });

    it('gives no timed lyrics for SYLT timed in MPEG frames', async () => {
        const file = new File([buildSyltMp3(WORD_SYNCED_SYLT, SYLT_MPEG_FRAMES)], 'frames.mp3', { type: 'audio/mpeg' });
        const reply = await parseInWorker(file);
        expect(reply.type, reply.message).toBe('result');
        expect(reply.data?.lyrics ?? '').not.toMatch(/\[\d{2}:\d{2}/);
    });
});
