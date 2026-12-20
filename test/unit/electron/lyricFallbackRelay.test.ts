// @vitest-environment node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LYRIC_RELAY_TABLE } from '../../../shared/lyricRelay.mjs';
import { bundledSourcesConfig } from '../../../build/bundledSources.mjs';
import { LYRIC_FALLBACK_STAMP, lyricFallbackStampMismatch, lyricFallbackStampPlugin } from '../../../dev/build/lyricFallbackPlatforms.mjs';

// test/unit/electron/lyricFallbackRelay.test.ts
// The desktop's lyric relay in its fallback use (electron/lyricFallbackRelay.cjs): it lets through the platforms the
// build carries, read from the installer's package.json (written by build/bundledSources.mjs from the build parameter),
// or the parameter as the environment gives it when run from the source tree; and it answers as the IPC does, the body
// as plain text, never throwing. A fake fetch records what would leave; nothing does.

const require = createRequire(import.meta.url);
const { createDesktopLyricFallbackRelay, desktopLyricFallbackPlatforms } = require('../../../electron/lyricFallbackRelay.cjs') as {
    createDesktopLyricFallbackRelay: (where: Record<string, unknown>) => (url: string, init?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    desktopLyricFallbackPlatforms: (where: Record<string, unknown>) => Promise<string[]>;
};

const KRC_SEARCH = 'https://krcs.kugou.com/search?ver=1&man=no&client=mobi&hash=ABC';
const packageJson = (fields: Record<string, unknown>) => () => JSON.stringify({ name: 'folia', ...fields });

afterEach(() => {
    vi.restoreAllMocks();
});

describe('the desktop lyric fallback relay', () => {
    it('lets through what the installer declares, the platforms the build carries', async () => {
        const readFile = packageJson({ foliaLyricFallbackPlatforms: ['kugou'] });
        await expect(desktopLyricFallbackPlatforms({ packaged: true, appPath: '/app', env: { FOLIA_LYRIC_FALLBACK_PLATFORMS: 'qq' }, readFile }))
            .resolves.toEqual(['kugou']);
        await expect(desktopLyricFallbackPlatforms({ packaged: true, appPath: '/app', env: {}, readFile: packageJson({ foliaLyricFallbackPlatforms: [] }) }))
            .resolves.toEqual([]);
    });

    it('lets none through for a missing or broken declaration, and says so', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        for (const readFile of [packageJson({}), packageJson({ foliaLyricFallbackPlatforms: 'qq' }), () => { throw new Error('no file'); }]) {
            await expect(desktopLyricFallbackPlatforms({ packaged: true, appPath: '/app', env: {}, readFile })).resolves.toEqual([]);
        }
        expect(warn).toHaveBeenCalledTimes(3);
    });

    it('asks the declaration once per relay, so a broken one is warned of once', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ok'));
        const relay = createDesktopLyricFallbackRelay({ packaged: true, appPath: '/app', env: {}, readFile: packageJson({}), fetchImpl });
        await relay(KRC_SEARCH, { method: 'GET', use: 'fallback' });
        await relay(KRC_SEARCH, { method: 'GET', use: 'fallback' });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(warn.mock.calls.filter(call => String(call[0]).includes('declares no'))).toHaveLength(1);
    });

    it('takes the build parameter from the environment when run from the source tree', async () => {
        await expect(desktopLyricFallbackPlatforms({ packaged: false, appPath: '/src', env: { FOLIA_LYRIC_FALLBACK_PLATFORMS: 'qq' } })).resolves.toEqual(['qq']);
        await expect(desktopLyricFallbackPlatforms({ packaged: false, appPath: '/src', env: {} })).resolves.toEqual(LYRIC_RELAY_TABLE.defaults.desktop);
    });

    it('is the same list the installer is built with', () => {
        expect(bundledSourcesConfig({ bundled: undefined, lyricFallback: undefined }).extraMetadata.foliaLyricFallbackPlatforms)
            .toEqual(LYRIC_RELAY_TABLE.defaults.desktop);
        expect(bundledSourcesConfig({ bundled: undefined, lyricFallback: 'kugou' }).extraMetadata.foliaLyricFallbackPlatforms).toEqual(['kugou']);
        expect(() => bundledSourcesConfig({ bundled: undefined, lyricFallback: 'kuwo' })).toThrow(/kuwo/);
    });

    it('stops a package whose window was built with another list (the stamp vite build leaves in dist/)', () => {
        const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-lyric-stamp-'));
        try {
            expect(lyricFallbackStampMismatch(['qq'], dist)).toMatch(/读不到/);
            const emitted: Array<{ fileName: string; source: string }> = [];
            const plugin = lyricFallbackStampPlugin(['qq', 'kugou']);
            plugin.generateBundle.call({ emitFile: (file: { fileName: string; source: string }) => { emitted.push(file); } } as never);
            expect(emitted.map(file => file.fileName)).toEqual([LYRIC_FALLBACK_STAMP]);
            fs.writeFileSync(path.join(dist, LYRIC_FALLBACK_STAMP), emitted[0].source);
            expect(lyricFallbackStampMismatch(['qq', 'kugou'], dist)).toBeNull();
            expect(lyricFallbackStampMismatch(['netease', 'qq', 'kugou'], dist)).toMatch(/同一个 FOLIA_LYRIC_FALLBACK_PLATFORMS/);
        } finally {
            fs.rmSync(dist, { recursive: true, force: true });
        }
    });

    it('refuses a platform the build does not carry, without fetching', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ok'));
        const relay = createDesktopLyricFallbackRelay({ packaged: true, appPath: '/app', env: {}, readFile: packageJson({ foliaLyricFallbackPlatforms: ['qq'] }), fetchImpl });
        await expect(relay(KRC_SEARCH, { method: 'GET', use: 'fallback' })).resolves.toMatchObject({ ok: false, status: 403, relay: 'refused' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('answers the platform\'s body as plain text, with only the table\'s headers sent', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{"candidates":[]}', { status: 200, headers: { 'content-type': 'text/html', 'set-cookie': 'a=1' } }));
        const relay = createDesktopLyricFallbackRelay({ packaged: false, appPath: '/src', env: {}, fetchImpl });
        const answer = await relay(KRC_SEARCH, { method: 'GET', headers: { Cookie: 'x', 'X-Other': 'y' }, use: 'fallback' });
        expect(answer).toEqual({
            ok: true,
            status: 200,
            statusText: '',
            headers: {
                'content-type': 'text/plain; charset=utf-8',
                'x-content-type-options': 'nosniff',
                'content-security-policy': "default-src 'none'; sandbox",
            },
            bodyText: '{"candidates":[]}',
        });
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(KRC_SEARCH);
        expect(Object.keys(init?.headers as Record<string, string>)).toEqual(['User-Agent']);
    });

    it.each([
        'https://music.163.com/api/cloudsearch/pc?s=x&type=1002&limit=10&offset=0',
        'https://music.163.com/api/cloudsearch/pc?s=x&type=1&limit=10&offset=0&csrf_token=1',
        'https://music.163.com/api/song/detail/?ids=%5B1%2C2%5D',
        'https://music.163.com/api/song/lyric/v1?id=abc&lv=-1&kv=-1&tv=-1&rv=-1&yv=1',
    ])('refuses %s, a query outside the table, without fetching', async (target) => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ok'));
        const relay = createDesktopLyricFallbackRelay({ packaged: false, appPath: '/src', env: {}, fetchImpl });
        await expect(relay(target, { method: 'GET', use: 'fallback' })).resolves.toMatchObject({ ok: false, status: 403, relay: 'refused' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});
