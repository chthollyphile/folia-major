import { beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizeEmbeddedLrcText } from '@/utils/lyrics/embeddedLrcNormalization';
import { detectTimedLyricFormat } from '@/utils/lyrics/formatDetection';
import { INTERLUDE_FULL_TEXT, parseLyricsByFormat } from '@/utils/lyrics/parserCore';
import { buildSyltMp3, SYLT_FORMAT_UNSET, SYLT_MPEG_FRAMES, WORD_SYNCED_SYLT, type SyltEntry } from '../helpers/syltMp3';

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

const readLyrics = async (entries: SyltEntry[], timeStampFormat?: number): Promise<string | undefined> => {
    const file = new File([buildSyltMp3(entries, timeStampFormat)], 'sylt.mp3', { type: 'audio/mpeg' });
    const reply = await parseInWorker(file);
    expect(reply.type, reply.message).toBe('result');
    return reply.data?.lyrics;
};

/** The lyrics as the player gets them: embedded text through Folia's own LRC parser. */
const parseAsPlayed = (text = '') => {
    const { mainText, translationText } = normalizeEmbeddedLrcText(text);
    return parseLyricsByFormat(detectTimedLyricFormat(mainText), mainText, translationText);
};

describe('metadata worker: embedded SYLT lyrics', () => {
    it('joins word-timed SYLT entries to lines and keeps the time of each word', async () => {
        const lyrics = parseAsPlayed(await readLyrics(WORD_SYNCED_SYLT));
        expect(lyrics.isWordByWord).toBe(true);
        expect(lyrics.lines.map(line => line.fullText)).toEqual(['Hello there', 'How are you']);
        expect(lyrics.lines.map(line => line.words.map(word => [word.text.trim(), word.startTime]))).toEqual([
            [['Hello', 1], ['there', 1.4]],
            [['How', 3], ['are', 3.3], ['you', 3.6]],
        ]);
    });

    it('leaves an instrumental break free after a word-timed line', async () => {
        const lyrics = parseAsPlayed(await readLyrics([
            { timestamp: 1000, text: 'Hello ' }, { timestamp: 1400, text: 'there\n' },
            { timestamp: 31000, text: 'How ' }, { timestamp: 31300, text: 'are\n' },
        ]));
        expect(lyrics.lines.map(line => line.fullText)).toEqual(['Hello there', INTERLUDE_FULL_TEXT, 'How are']);
        expect(lyrics.lines[0].words[1].endTime).toBeLessThan(10);
    });

    it('stays line-timed when each SYLT entry is a whole line', async () => {
        const text = await readLyrics([{ timestamp: 1000, text: 'Hello there\n' }, { timestamp: 3000, text: 'How are you\n' }]);
        expect(text).toBe('[00:01.000]Hello there\n[00:03.000]How are you');
        expect(parseAsPlayed(text).isWordByWord).not.toBe(true);
    });

    it('falls back to line times when a word reads as a word time tag', async () => {
        const text = await readLyrics([
            { timestamp: 1000, text: 'at ' }, { timestamp: 1400, text: '<00:05.00>\n' },
            { timestamp: 3000, text: 'How ' }, { timestamp: 3300, text: 'are\n' },
        ]);
        expect(text).toBe('[00:01.000]at <00:05.00>\n[00:03.000]How are');
    });

    it('keeps the lines next to an end marker without a usable time', async () => {
        const text = await readLyrics([
            { timestamp: 1000, text: 'Hello\n' }, { timestamp: 3000, text: 'there\n' }, { timestamp: 0xffffffff, text: '' },
        ]);
        expect(text).toBe('[00:01.000]Hello\n[00:03.000]there');
    });

    it('reads the times as milliseconds when the time stamp format is not set', async () => {
        const text = await readLyrics([{ timestamp: 1000, text: 'Hello' }, { timestamp: 3000, text: 'there' }], SYLT_FORMAT_UNSET);
        expect(text).toBe('[00:01.000]Hello\n[00:03.000]there');
    });

    it('gives no timed lyrics for SYLT timed in MPEG frames', async () => {
        expect(await readLyrics(WORD_SYNCED_SYLT, SYLT_MPEG_FRAMES) ?? '').not.toMatch(/\[\d{2}:\d{2}/);
    });
});
