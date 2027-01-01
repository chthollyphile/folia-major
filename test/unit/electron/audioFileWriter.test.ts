import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// test/unit/electron/audioFileWriter.test.ts

const { createTempAudioFileWriter } = require('../../../electron/opaqueExport/audioFileWriter.cjs') as {
    createTempAudioFileWriter: (options?: { tempDir?: string }) => {
        open: () => Promise<string>;
        append: (id: string, data: unknown) => Promise<number>;
        take: (id: string) => Promise<string>;
        abort: (id: string) => Promise<boolean>;
        disposeSync: () => void;
    };
};

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

describe('opaque export temp audio writer', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-export-audio-'));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('writes chunks in call order and hands the temp path over on take', async () => {
        const writer = createTempAudioFileWriter({ tempDir: dir });
        const id = await writer.open();
        await Promise.all([
            writer.append(id, bytes(1, 2)),
            writer.append(id, bytes(3)),
            writer.append(id, new Uint8Array([9, 4, 5, 6]).subarray(1)),
        ]);
        const filePath = await writer.take(id);
        expect(path.dirname(filePath)).toBe(dir);
        expect([...fs.readFileSync(filePath)]).toEqual([1, 2, 3, 4, 5, 6]);
        expect(await writer.abort(id)).toBe(false);
        await expect(writer.append(id, bytes(7))).rejects.toThrow(/not open/);
        fs.unlinkSync(filePath);
    });

    it('abort deletes the temp file and opening a new session discards a stale one', async () => {
        const writer = createTempAudioFileWriter({ tempDir: dir });
        const first = await writer.open();
        await writer.append(first, bytes(1));
        const filesAfterFirst = fs.readdirSync(dir);
        expect(filesAfterFirst).toHaveLength(1);

        expect(await writer.abort(first)).toBe(true);
        expect(fs.readdirSync(dir)).toHaveLength(0);

        const second = await writer.open();
        await writer.append(second, bytes(2));
        const third = await writer.open();
        expect(fs.readdirSync(dir)).toHaveLength(1);
        const thirdPath = await writer.take(third);
        expect([...fs.readFileSync(thirdPath)]).toEqual([]);
        fs.unlinkSync(thirdPath);
    });
});
