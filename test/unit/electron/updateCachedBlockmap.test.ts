import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    describeCachedBlockmapCheck,
    getBlockmapFileSize,
    getUpdaterCacheDir,
    readUpdaterCacheDirName,
    removeStaleCachedBlockmap,
} from '../../../electron/updateCachedBlockmap.cjs';

// test/unit/electron/updateCachedBlockmap.test.ts
// Removing a cached blockmap that does not describe the cached installer before a differential update.

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-updater-cache-'));
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

const writeBlockmap = (sizes: number[]) => {
    const blockmap = { version: '2', files: [{ name: 'file', offset: 0, checksums: sizes.map(() => 'x'), sizes }] };
    fs.writeFileSync(path.join(dir, 'current.blockmap'), zlib.gzipSync(JSON.stringify(blockmap)));
};
const writeInstaller = (size: number) => fs.writeFileSync(path.join(dir, 'installer.exe'), Buffer.alloc(size));
const hasBlockmap = () => fs.existsSync(path.join(dir, 'current.blockmap'));

describe('removeStaleCachedBlockmap', () => {
    it('keeps a blockmap that describes installer.exe', () => {
        writeBlockmap([40, 60]);
        writeInstaller(100);
        expect(removeStaleCachedBlockmap(dir)).toEqual({ result: 'kept', blockmapSize: 100, installerSize: 100 });
        expect(hasBlockmap()).toBe(true);
    });

    it('removes a blockmap of another installer', () => {
        writeBlockmap([40, 70]);
        writeInstaller(100);
        expect(removeStaleCachedBlockmap(dir)).toEqual({ result: 'removed', blockmapSize: 110, installerSize: 100 });
        expect(hasBlockmap()).toBe(false);
    });

    it('removes a blockmap it cannot read', () => {
        fs.writeFileSync(path.join(dir, 'current.blockmap'), 'not gzip');
        writeInstaller(100);
        expect(removeStaleCachedBlockmap(dir)).toEqual({ result: 'removed', blockmapSize: null, installerSize: 100 });
        expect(hasBlockmap()).toBe(false);
    });

    it('leaves the blockmap alone without an installer', () => {
        writeBlockmap([100]);
        expect(removeStaleCachedBlockmap(dir)).toEqual({ result: 'no-installer' });
        expect(hasBlockmap()).toBe(true);
    });

    it('reports a cache without a blockmap', () => {
        writeInstaller(100);
        expect(removeStaleCachedBlockmap(dir)).toEqual({ result: 'no-blockmap' });
    });
});

describe('describeCachedBlockmapCheck', () => {
    it('warns about a removed blockmap with both sizes and the version fetched instead', () => {
        expect(describeCachedBlockmapCheck({ result: 'removed', blockmapSize: 110, installerSize: 100 }, '1.2.3')).toEqual({
            level: 'warn',
            text: 'Removed the cached blockmap of another installer (blockmap describes 110 bytes, installer.exe is 100 bytes); the one for 1.2.3 is fetched instead',
        });
    });

    it('warns when the differential download cannot work', () => {
        expect(describeCachedBlockmapCheck({ result: 'no-installer' }, '1.2.3')?.level).toBe('warn');
        expect(describeCachedBlockmapCheck({ result: 'remove-failed', blockmapSize: null, installerSize: 100 }, '1.2.3')?.text)
            .toContain('blockmap describes unreadable bytes');
    });

    it('notes a matching blockmap and says nothing without one', () => {
        expect(describeCachedBlockmapCheck({ result: 'kept', blockmapSize: 100, installerSize: 100 }, '1.2.3'))
            .toEqual({ level: 'info', text: 'Cached blockmap matches installer.exe (100 bytes)' });
        expect(describeCachedBlockmapCheck({ result: 'no-blockmap' }, '1.2.3')).toBeNull();
    });
});

describe('getBlockmapFileSize', () => {
    it('adds up the chunk sizes of every file', () => {
        expect(getBlockmapFileSize({ files: [{ sizes: [1, 2] }, { sizes: [3] }] })).toBe(6);
    });

    it('is null for something that is not a blockmap', () => {
        expect(getBlockmapFileSize(null)).toBeNull();
        expect(getBlockmapFileSize({ files: [] })).toBeNull();
        expect(getBlockmapFileSize({ files: [{ sizes: [1, 'a'] }] })).toBeNull();
    });
});

describe('getUpdaterCacheDir', () => {
    it('reads the folder name from app-update.yml', () => {
        fs.writeFileSync(path.join(dir, 'app-update.yml'), 'owner: o\nrepo: r\nprovider: github\nupdaterCacheDirName: folia-major-updater\n');
        expect(getUpdaterCacheDir({ resourcesPath: dir, localAppData: 'C:\\Local', homeDir: null }))
            .toBe(path.join('C:\\Local', 'folia-major-updater'));
        expect(getUpdaterCacheDir({ resourcesPath: dir, localAppData: '', homeDir: 'C:\\Users\\a' }))
            .toBe(path.join('C:\\Users\\a', 'AppData', 'Local', 'folia-major-updater'));
    });

    it('is null without app-update.yml or the folder name', () => {
        expect(getUpdaterCacheDir({ resourcesPath: dir, localAppData: 'C:\\Local', homeDir: null })).toBeNull();
        expect(readUpdaterCacheDirName('provider: github\n')).toBeNull();
        expect(readUpdaterCacheDirName("updaterCacheDirName: 'quoted-updater'\r\n")).toBe('quoted-updater');
    });
});
