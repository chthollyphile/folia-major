import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_BYTES, createUpdateLog, stripUrlQueries } from '../../../electron/updateLog.cjs';

// test/unit/electron/updateLog.test.ts
// The updater's log: tagged console lines plus a size-capped logs/updater.log without signed queries.

let dir: string;
let filePath: string;
let printed: string[];
const consoleLike = {
    info: (line: string) => printed.push(`info ${line}`),
    warn: (line: string) => printed.push(`warn ${line}`),
    error: (line: string) => printed.push(`error ${line}`),
};
const now = () => new Date('2026-12-20T00:00:00.000Z');

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-updater-log-'));
    filePath = path.join(dir, 'logs', 'updater.log');
    printed = [];
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('createUpdateLog', () => {
    it('prints tagged lines and appends them to the file', () => {
        const log = createUpdateLog({ filePath, consoleLike, now });
        log.info('Checking for update');
        log.error(new Error('sha512 checksum mismatch'));
        expect(printed[0]).toBe('info [Updater] Checking for update');
        expect(printed[1]).toMatch(/^error \[Updater\] Error: sha512 checksum mismatch/);
        const lines = fs.readFileSync(filePath, 'utf8').split('\n');
        expect(lines[0]).toBe('2026-12-20T00:00:00.000Z INFO Checking for update');
        expect(lines[1]).toMatch(/^2026-12-20T00:00:00.000Z ERROR Error: sha512 checksum mismatch/);
    });

    it('moves a full file aside and starts again', () => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, 'x'.repeat(MAX_BYTES + 1));
        createUpdateLog({ filePath, consoleLike, now }).warn('next');
        expect(fs.statSync(path.join(dir, 'logs', 'updater.old.log')).size).toBe(MAX_BYTES + 1);
        expect(fs.readFileSync(filePath, 'utf8')).toBe('2026-12-20T00:00:00.000Z WARN next\n');
    });

    it('keeps logging to the console when the file cannot be written', () => {
        fs.writeFileSync(path.join(dir, 'logs'), 'a file where the folder should be');
        createUpdateLog({ filePath, consoleLike, now }).info('still printed');
        expect(printed).toEqual(['info [Updater] still printed']);
    });
});

describe('stripUrlQueries', () => {
    it('drops the query of every address', () => {
        expect(stripUrlQueries('Redirect to https://example.com/a/b?sig=SECRET&se=1 then http://x.test/?jwt=T'))
            .toBe('Redirect to https://example.com/a/b?… then http://x.test/?…');
    });

    it('leaves addresses without a query as they are', () => {
        expect(stripUrlQueries('old: "https://github.com/o/r/releases/download/v1/a.exe.blockmap"'))
            .toBe('old: "https://github.com/o/r/releases/download/v1/a.exe.blockmap"');
    });
});
