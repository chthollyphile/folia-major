import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { zipSync, strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/mod-system/modMarket.test.ts
// The mod market of the main process (market.cjs): which catalog entries are offered (the site's own links
// only, https elsewhere), the catalog cache (ETag, ten fresh minutes, the last one when offline), and an
// install, which checks the package's SHA-256 and hands the zip installer what the files must be. The
// installer's half of that (zipInstall.cjs `expect`) is checked here too.

const require = createRequire(import.meta.url);
const market = require('../../../electron/modSystem/market.cjs') as {
    CATALOG_FORMAT: string;
    createModMarket: (options: Record<string, unknown>) => {
        getCatalog: (options?: { force?: boolean }) => Promise<Record<string, any>>;
        getReadme: (url: string) => Promise<Record<string, any>>;
        install: (id: string) => Promise<Record<string, any>>;
    };
    feedbackUrlOf: (manifest: unknown) => string | null;
    issuesUrlOf: (repository: unknown) => string | null;
    normalizeCatalog: (raw: unknown, origin: string) => Record<string, any> | null;
    resolveMarketOrigin: (options: { isPackaged: boolean; env?: Record<string, string | undefined> }) => string;
    resolveReleaseProxies: (options: { isPackaged: boolean; env?: Record<string, string | undefined> }) => readonly string[];
};
const { GITHUB_PROXY_PREFIXES } = require('../../../electron/githubProxies.cjs') as { GITHUB_PROXY_PREFIXES: readonly string[] };
const { createZipInstall } = require('../../../electron/modSystem/zipInstall.cjs');
const shared = require('../../../electron/modSystem/foliumShared.json') as { market: { origin: string } };

const ORIGIN = 'https://market.example';
const sha = (bytes: Uint8Array | string) => crypto.createHash('sha256').update(bytes).digest('hex');
const DIGEST = `sha256:${'a'.repeat(64)}`;

const modEntry = (more: Record<string, unknown> = {}) => ({
    id: 'nice-mod',
    name: 'Nice mod',
    version: '1.2.0',
    digest: DIGEST,
    download: { url: '/downloads/nice-mod-1.2.0.zip', sha256: 'b'.repeat(64), size: 100 },
    ...more,
});

const catalogOf = (mods: unknown[], more: Record<string, unknown> = {}) => ({ format: market.CATALOG_FORMAT, version: 3, mods, ...more });

let work: string;
beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-market-test-'));
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(work, { recursive: true, force: true });
});

describe('market origin', () => {
    it('is the shared one in a packaged app, whatever the environment says', () => {
        expect(market.resolveMarketOrigin({ isPackaged: true, env: { FOLIA_MOD_MARKET_ORIGIN: 'http://localhost:4173' } })).toBe(shared.market.origin);
    });

    it('can point a development build at a local site', () => {
        expect(market.resolveMarketOrigin({ isPackaged: false, env: { FOLIA_MOD_MARKET_ORIGIN: 'http://localhost:4173/x' } })).toBe('http://localhost:4173');
        expect(market.resolveMarketOrigin({ isPackaged: false, env: { FOLIA_MOD_MARKET_ORIGIN: 'file:///c:/x' } })).toBe(shared.market.origin);
        expect(market.resolveMarketOrigin({ isPackaged: false, env: {} })).toBe(shared.market.origin);
    });
});

describe('feedback links', () => {
    it.each([
        ['https://github.com/me/mod', 'https://github.com/me/mod/issues'],
        ['https://github.com/me/mod.git', 'https://github.com/me/mod/issues'],
        ['https://github.com/me/mod/tree/main/sub', 'https://github.com/me/mod/issues'],
        ['https://gitlab.com/me/mod', 'https://gitlab.com/me/mod/-/issues'],
        ['https://codeberg.org/me/mod', 'https://codeberg.org/me/mod/issues'],
        ['https://example.com/me/mod', null],
        ['https://github.com/me', null],
        ['http://github.com/me/mod', null],
        [42, null],
    ])('the issues of %s are %s', (repository, issues) => {
        expect(market.issuesUrlOf(repository)).toBe(issues);
    });

    it('takes bugs first, then the repository issues, then the repository itself', () => {
        expect(market.feedbackUrlOf({ bugs: 'https://bugs.example/mod', repository: 'https://github.com/me/mod' })).toBe('https://bugs.example/mod');
        expect(market.feedbackUrlOf({ repository: 'https://github.com/me/mod' })).toBe('https://github.com/me/mod/issues');
        expect(market.feedbackUrlOf({ repository: 'https://git.example/mod' })).toBe('https://git.example/mod');
        expect(market.feedbackUrlOf({ bugs: 'javascript:alert(1)' })).toBeNull();
        expect(market.feedbackUrlOf(null)).toBeNull();
    });
});

describe('reading a catalog', () => {
    it('refuses anything that is not one', () => {
        expect(market.normalizeCatalog({ format: 'other', mods: [] }, ORIGIN)).toBeNull();
        expect(market.normalizeCatalog({ format: market.CATALOG_FORMAT }, ORIGIN)).toBeNull();
        expect(market.normalizeCatalog(null, ORIGIN)).toBeNull();
    });

    it('reads a version 2 catalog with defaults for the newer fields', () => {
        const catalog = market.normalizeCatalog({ format: market.CATALOG_FORMAT, version: 2, mods: [modEntry({ source: 'https://github.com/me/nice-mod' })] }, ORIGIN)!;
        expect(catalog.version).toBe(2);
        expect(catalog.categories).toEqual([]);
        expect(catalog.awesome).toEqual([]);
        expect(catalog.delisted).toEqual([]);
        const [mod] = catalog.mods;
        expect(mod).toMatchObject({
            id: 'nice-mod', origin: 'community', channel: 'release', kind: 'standard', category: null, tags: [], readmeUrl: null,
            repository: 'https://github.com/me/nice-mod', bugs: 'https://github.com/me/nice-mod/issues',
            page: `${ORIGIN}/#mod-nice-mod`,
        });
        expect(mod.download.url).toBe(`${ORIGIN}/downloads/nice-mod-1.2.0.zip`);
    });

    it('reads the version 3 fields', () => {
        const catalog = market.normalizeCatalog(catalogOf([modEntry({
            origin: 'official', channel: 'beta', kind: 'source', category: 'lyrics', tags: ['node', 'network'],
            readme: '/readmes/nice-mod-1.2.0.md', owners: ['someone', { login: 'other', url: 'https://github.com/other' }, { login: '' }],
            bugs: 'https://bugs.example/nice', preview: { url: '/previews/nice.webp', width: 640, height: 360 },
            sourceCommit: 'A'.repeat(40),
        })], {
            categories: [{ id: 'lyrics', label: { 'zh-CN': '歌词显示', en: 'Lyrics' } }, { id: 'Bad Id' }],
            awesome: [
                { id: 'outside', name: 'Outside', kind: 'source', url: 'https://github.com/me/outside', owners: ['me'] },
                { id: 'plain', kind: 'weird', url: 'https://example.com/plain' },
                { id: 'insecure', url: 'http://example.com/x' },
                { id: 'outside', url: 'https://github.com/me/again' },
            ],
        }), ORIGIN)!;
        expect(catalog.categories).toEqual([{ id: 'lyrics', label: { 'zh-CN': '歌词显示', en: 'Lyrics' } }]);
        expect(catalog.mods[0]).toMatchObject({
            origin: 'official', channel: 'beta', kind: 'source', category: 'lyrics', tags: ['node', 'network'],
            readmeUrl: `${ORIGIN}/readmes/nice-mod-1.2.0.md`, bugs: 'https://bugs.example/nice',
            owners: [{ login: 'someone', url: null }, { login: 'other', url: 'https://github.com/other' }],
            preview: { url: `${ORIGIN}/previews/nice.webp`, width: 640, height: 360 },
            sourceCommit: 'a'.repeat(40),
        });
        expect(catalog.awesome.map((entry: { id: string }) => entry.id)).toEqual(['outside', 'plain']);
        expect(catalog.awesome[0]).toMatchObject({ kind: 'source', bugs: 'https://github.com/me/outside/issues' });
        expect(catalog.awesome[1].kind).toBe('other');
    });

    it('reads an awesome source mod\'s GitHub release only from the repository it links to', () => {
        const release = (url: string, more: Record<string, unknown> = {}) => ({ url, sha256: 'c'.repeat(64), size: 2048, version: '2.0.0', tag: 'v2.0.0', ...more });
        const good = 'https://github.com/Me/Outside/releases/download/v2.0.0/outside-2.0.0.zip';
        const entry = (id: string, download: unknown, more: Record<string, unknown> = {}) => ({ id, kind: 'source', url: 'https://github.com/me/outside.git', owners: ['me'], download, ...more });
        const catalog = market.normalizeCatalog(catalogOf([], { awesome: [
            entry('outside', release(good)),
            entry('elsewhere', release('https://evil.example/me/outside/releases/download/v2.0.0/elsewhere-2.0.0.zip')),
            entry('other-repo', release('https://github.com/someone/else/releases/download/v2.0.0/other-repo-2.0.0.zip')),
            entry('wrong-name', release('https://github.com/me/outside/releases/download/v2.0.0/something.zip')),
            entry('deeper', release('https://github.com/me/outside/releases/download/v2.0.0/x/deeper-2.0.0.zip')),
            entry('bad-hash', release('https://github.com/me/outside/releases/download/v2.0.0/bad-hash-2.0.0.zip', { sha256: 'nope' })),
            entry('too-big', release('https://github.com/me/outside/releases/download/v2.0.0/too-big-2.0.0.zip', { size: 500 * 1024 * 1024 })),
            entry('a-tool', release('https://github.com/me/outside/releases/download/v2.0.0/a-tool-2.0.0.zip'), { kind: 'tool' }),
            entry('not-github', release('https://gitlab.com/me/outside/releases/download/v2.0.0/not-github-2.0.0.zip'), { url: 'https://gitlab.com/me/outside' }),
            entry('a-port', release('https://github.com:444/me/outside/releases/download/v2.0.0/a-port-2.0.0.zip')),
            entry('bad-escape', release('https://github.com/me/outside/releases/download/v%E0/bad-escape-2.0.0.zip')),
        ] }), ORIGIN)!;
        const downloads = Object.fromEntries(catalog.awesome.map((item: { id: string; download: unknown }) => [item.id, item.download]));
        expect(downloads.outside).toEqual({
            url: good, sha256: 'c'.repeat(64), size: 2048, version: '2.0.0', tag: 'v2.0.0', publishedAt: null,
            releasePage: 'https://github.com/me/outside/releases/tag/v2.0.0',
        });
        for (const id of ['elsewhere', 'other-repo', 'wrong-name', 'deeper', 'bad-hash', 'too-big', 'a-tool', 'not-github', 'a-port', 'bad-escape']) {
            expect(downloads[id], id).toBeNull();
        }
    });

    it('drops a mod whose package is not on the site, and keeps other links to the site', () => {
        const catalog = market.normalizeCatalog(catalogOf([
            modEntry({ id: 'elsewhere', download: { url: 'https://evil.example/downloads/x.zip', sha256: 'b'.repeat(64) } }),
            modEntry({ id: 'climbing', download: { url: '/downloads/../catalog.json', sha256: 'b'.repeat(64) } }),
            modEntry({ id: 'no-digest', digest: 'nope' }),
            modEntry({ id: 'bad-version', version: 'latest' }),
            modEntry({ id: 'kept', readme: 'https://evil.example/readmes/x.md', preview: { url: 'https://evil.example/previews/x.png' } }),
            modEntry({ id: 'kept' }),
        ]), ORIGIN)!;
        expect(catalog.mods.map((mod: { id: string }) => mod.id)).toEqual(['kept']);
        expect(catalog.mods[0]).toMatchObject({ readmeUrl: null, preview: null });
    });

    it('normalizes delisted entries, drops malformed ones, deduplicates and prefers delisted over mods/awesome', () => {
        const longReason = `${'a'.repeat(560)} tail`;
        const cloudCacheReason = '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。';
        const catalog = market.normalizeCatalog(catalogOf([
            modEntry({ id: 'cloud-cache', name: '云缓存供应商 Cloud Cache Provider', version: '0.1.2' }),
            modEntry({ id: 'nice-mod', version: '1.2.0' }),
        ], {
            awesome: [
                { id: 'cloud-cache', name: 'Cloud Cache', kind: 'source', url: 'https://github.com/me/cloud-cache', owners: ['me'] },
                { id: 'outside', name: 'Outside', kind: 'source', url: 'https://github.com/me/outside', owners: ['me'] },
            ],
            delisted: [
                null,
                42,
                {},
                { id: 'BAD_ID', reason: 'bad id' },
                { id: '../escape', reason: 'path' },
                {
                    id: 'cloud-cache',
                    reason: `  ${cloudCacheReason}\r\n`,
                },
                { id: 'cloud-cache', reason: 'should be ignored' },
                { id: 'plain-text', reason: '  <script>alert(1)</script>\tline2  ' },
                { id: 'too-long', reason: longReason },
                { id: 'blank-reason', reason: '   ' },
                { id: 'non-string-reason', reason: { text: 'nope' } },
            ],
        }), ORIGIN)!;

        expect(catalog.delisted).toEqual([
            {
                id: 'cloud-cache',
                reason: cloudCacheReason,
            },
            {
                id: 'plain-text',
                reason: '<script>alert(1)</script> line2',
            },
            {
                id: 'too-long',
                reason: 'a'.repeat(500),
            },
            {
                id: 'blank-reason',
                reason: null,
            },
            {
                id: 'non-string-reason',
                reason: null,
            },
        ]);
        // Delisted wins when the same id also appears in mods or awesome.
        expect(catalog.mods.map((mod: { id: string }) => mod.id)).toEqual(['nice-mod']);
        expect(catalog.awesome.map((entry: { id: string }) => entry.id)).toEqual(['outside']);
    });

    it('treats missing or non-array delisted field as unknown (empty list) without failing', () => {
        for (const bad of [undefined, null, 'cloud-cache', 123, { id: 'cloud-cache' }]) {
            const raw = bad === undefined ? catalogOf([modEntry()]) : catalogOf([modEntry()], { delisted: bad });
            const catalog = market.normalizeCatalog(raw, ORIGIN)!;
            expect(catalog).not.toBeNull();
            expect(catalog.delisted).toEqual([]);
            expect(catalog.mods.map((mod: { id: string }) => mod.id)).toEqual(['nice-mod']);
        }
    });
});

type FakeResponse = { status: number; ok: boolean; headers: Map<string, string>; body: null; arrayBuffer: () => Promise<ArrayBuffer> };
const respond = (status: number, body: string | Uint8Array = '', headers: Record<string, string> = {}): FakeResponse => {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: new Map(Object.entries(headers)),
        body: null,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
};

describe('the catalog cache', () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    let answer: () => FakeResponse | Promise<FakeResponse>;
    const fetchImpl = async (url: string, init: { headers: Record<string, string> }) => {
        calls.push({ url, headers: init.headers });
        return answer();
    };
    const create = () => market.createModMarket({ origin: ORIGIN, cacheDir: path.join(work, 'mod-market'), fetchImpl, installModFromZip: async () => ({ ok: true }) });

    beforeEach(() => {
        calls.length = 0;
    });

    it('reads once, keeps it fresh for a while, and asks with the ETag after', async () => {
        answer = () => respond(200, JSON.stringify(catalogOf([modEntry()])), { etag: '"v1"' });
        const first = create();
        const read = await first.getCatalog();
        expect(read).toMatchObject({ ok: true, stale: false });
        expect(read.catalog.mods).toHaveLength(1);
        expect(calls).toEqual([{ url: `${ORIGIN}/catalog.json`, headers: {} }]);

        await first.getCatalog();
        expect(calls).toHaveLength(1);

        // A new process reads the kept copy; asked to refresh, it sends the ETag and takes a 304.
        answer = () => respond(304);
        const second = create();
        const again = await second.getCatalog({ force: true });
        expect(calls.at(-1)?.headers).toEqual({ 'if-none-match': '"v1"' });
        expect(again).toMatchObject({ ok: true, stale: false });
        expect(again.catalog.mods[0].id).toBe('nice-mod');
    });

    it('gives the last one, marked stale, when the site cannot be reached', async () => {
        answer = () => respond(200, JSON.stringify(catalogOf([modEntry()])));
        await create().getCatalog();
        answer = () => { throw new Error('getaddrinfo ENOTFOUND'); };
        const offline = await create().getCatalog({ force: true });
        expect(offline).toMatchObject({ ok: true, stale: true });
        expect(offline.error).toMatch(/^market-offline:/);
        expect(offline.catalog.mods).toHaveLength(1);
    });

    it('keeps explicit delisted marks when falling back to a cached catalog offline', async () => {
        const delisted = [{
            id: 'cloud-cache',
            reason: '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。',
        }];
        answer = () => respond(200, JSON.stringify(catalogOf([modEntry()], { delisted })));
        await create().getCatalog();
        answer = () => { throw new Error('getaddrinfo ENOTFOUND'); };
        const offline = await create().getCatalog({ force: true });
        expect(offline).toMatchObject({ ok: true, stale: true });
        expect(offline.catalog.delisted).toEqual(delisted);
    });

    it('fails with the reason when there is nothing kept', async () => {
        answer = () => respond(503);
        expect(await create().getCatalog()).toEqual({ ok: false, error: 'market-http:503' });
        answer = () => respond(200, JSON.stringify({ format: 'something-else', mods: [] }));
        expect(await create().getCatalog({ force: true })).toEqual({ ok: false, error: 'market-catalog-format' });
    });

    it('reads a README from the site only, and keeps it', async () => {
        answer = () => respond(200, '# Hello');
        const instance = create();
        expect(await instance.getReadme('https://evil.example/readmes/x.md')).toEqual({ ok: false, error: 'market-readme-url' });
        expect(await instance.getReadme(`${ORIGIN}/downloads/x.md`)).toEqual({ ok: false, error: 'market-readme-url' });
        expect(calls).toHaveLength(0);
        expect(await instance.getReadme(`${ORIGIN}/readmes/nice-mod-1.2.0.md`)).toEqual({ ok: true, text: '# Hello' });
        expect(await instance.getReadme(`${ORIGIN}/readmes/nice-mod-1.2.0.md`)).toEqual({ ok: true, text: '# Hello' });
        expect(calls).toHaveLength(1);
    });
});

describe('installing from the market', () => {
    const zipBytes = new TextEncoder().encode('pretend this is a zip');

    const create = (packageBytes: Uint8Array, installModFromZip: (zipPath: string, options: unknown) => Promise<Record<string, unknown>>) => {
        const progress: Array<Record<string, unknown>> = [];
        const catalog = catalogOf([modEntry({ channel: 'beta', download: { url: '/downloads/nice-mod-1.2.0.zip', sha256: sha(zipBytes), size: zipBytes.length } })]);
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async (url: string) => (url.endsWith('/catalog.json') ? respond(200, JSON.stringify(catalog)) : respond(200, packageBytes)),
            installModFromZip,
            onProgress: (event: Record<string, unknown>) => progress.push(event),
        });
        return { instance, progress };
    };

    it('hands the installer the checked package and what it must be', async () => {
        const seen: Array<{ zipPath: string; options: unknown; bytes: string }> = [];
        const { instance, progress } = create(zipBytes, async (zipPath, options) => {
            seen.push({ zipPath, options, bytes: fs.readFileSync(zipPath, 'utf8') });
            return { ok: true, id: 'nice-mod', mods: [] };
        });
        expect(await instance.install('nice-mod')).toMatchObject({ ok: true });
        expect(seen).toHaveLength(1);
        expect(seen[0].bytes).toBe('pretend this is a zip');
        expect(seen[0].options).toEqual({ expect: { id: 'nice-mod', version: '1.2.0', digest: DIGEST, channel: 'beta' } });
        expect(fs.existsSync(seen[0].zipPath)).toBe(false);
        expect(progress.map((event) => event.phase)).toEqual(expect.arrayContaining(['download', 'verify', 'install', 'done']));
    });

    it('refuses a package whose checksum is not the catalog\'s', async () => {
        let installed = false;
        const { instance, progress } = create(new TextEncoder().encode('something else'), async () => {
            installed = true;
            return { ok: true };
        });
        expect(await instance.install('nice-mod')).toEqual({ ok: false, error: 'market-checksum-mismatch' });
        expect(installed).toBe(false);
        expect(progress.at(-1)).toMatchObject({ phase: 'error', error: 'market-checksum-mismatch' });
    });

    it('knows only the catalog\'s mods', async () => {
        const { instance } = create(zipBytes, async () => ({ ok: true }));
        expect(await instance.install('missing-mod')).toEqual({ ok: false, error: 'market-mod-not-found' });
        expect(await instance.install('../escape')).toEqual({ ok: false, error: 'market-mod-not-found' });
    });

    it('reads the site once more for an id the kept catalog does not list, and installs it when it is there now', async () => {
        let catalog = catalogOf([]);
        const catalogReads: string[] = [];
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async (url: string) => {
                if (!url.endsWith('/catalog.json')) return respond(200, zipBytes);
                catalogReads.push(url);
                return respond(200, JSON.stringify(catalog));
            },
            installModFromZip: async () => ({ ok: true }),
        });
        expect(await instance.install('nice-mod')).toEqual({ ok: false, error: 'market-mod-not-found' });
        expect(catalogReads).toHaveLength(2);
        catalog = catalogOf([modEntry({ download: { url: '/downloads/nice-mod-1.2.0.zip', sha256: sha(zipBytes), size: zipBytes.length } })]);
        expect(await instance.install('nice-mod')).toMatchObject({ ok: true });
        expect(catalogReads).toHaveLength(3);
    });

    it('refuses to install or update a delisted mod, keeps normal mods working, and recovers after relisting', async () => {
        const cloudCacheDelisted = {
            id: 'cloud-cache',
            reason: '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。',
        };
        let catalog = catalogOf([
            modEntry({ id: 'nice-mod', download: { url: '/downloads/nice-mod-1.2.0.zip', sha256: sha(zipBytes), size: zipBytes.length } }),
        ], { delisted: [cloudCacheDelisted] });
        let online = true;
        const progress: Array<Record<string, unknown>> = [];
        const installed: string[] = [];
        const downloaded: string[] = [];
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async (url: string) => {
                if (!online) throw new Error('ENOTFOUND');
                if (url.endsWith('/catalog.json')) return respond(200, JSON.stringify(catalog));
                downloaded.push(url);
                return respond(200, zipBytes);
            },
            installModFromZip: async (_zipPath: string, options: { expect?: { id?: string } }) => {
                installed.push(options?.expect?.id ?? '');
                return { ok: true, id: options?.expect?.id ?? '', mods: [] };
            },
            onProgress: (event: Record<string, unknown>) => progress.push(event),
        });

        // Delisted mod is refused by the main process without downloading or calling zipInstall.
        expect(await instance.install('cloud-cache')).toEqual({ ok: false, error: 'market-mod-delisted' });
        expect(downloaded).toEqual([]);
        expect(installed).toEqual([]);
        expect(progress.at(-1)).toMatchObject({ id: 'cloud-cache', phase: 'error', error: 'market-mod-delisted' });

        // Normal mod in the same catalog still installs cleanly.
        expect(await instance.install('nice-mod')).toMatchObject({ ok: true, id: 'nice-mod' });
        expect(installed).toEqual(['nice-mod']);

        // While offline, the cached delisted entry still blocks market install.
        online = false;
        expect(await instance.install('cloud-cache')).toEqual({ ok: false, error: 'market-mod-delisted' });
        expect(installed).toEqual(['nice-mod']);

        // After relisting, refreshing clears the delisted status and installing succeeds again.
        online = true;
        catalog = catalogOf([
            modEntry({ id: 'nice-mod', download: { url: '/downloads/nice-mod-1.2.0.zip', sha256: sha(zipBytes), size: zipBytes.length } }),
            modEntry({
                id: 'cloud-cache',
                name: '云缓存供应商 Cloud Cache Provider',
                version: '0.2.0',
                download: { url: '/downloads/cloud-cache-0.2.0.zip', sha256: sha(zipBytes), size: zipBytes.length },
            }),
        ], { delisted: [] });
        const refreshed = await instance.getCatalog({ force: true });
        expect(refreshed).toMatchObject({ ok: true, stale: false });
        expect(refreshed.catalog.delisted).toEqual([]);
        expect(await instance.install('cloud-cache')).toMatchObject({ ok: true, id: 'cloud-cache' });
        expect(installed).toEqual(['nice-mod', 'cloud-cache']);
    });

    it('detects a newly delisted mod when a cached package download returns 404', async () => {
        const cloudCacheEntry = modEntry({
            id: 'cloud-cache',
            name: '云缓存供应商 Cloud Cache Provider',
            version: '0.1.2',
            download: { url: '/downloads/cloud-cache-0.1.2.zip', sha256: sha(zipBytes), size: zipBytes.length },
        });
        let catalog: Record<string, unknown> = catalogOf([cloudCacheEntry], { delisted: [] });
        let packageAvailable = true;
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async (url: string) => {
                if (url.endsWith('/catalog.json')) return respond(200, JSON.stringify(catalog));
                return packageAvailable ? respond(200, zipBytes) : respond(404);
            },
            installModFromZip: async () => ({ ok: true }),
        });

        // Cache still lists cloud-cache as published.
        expect((await instance.getCatalog()).catalog.mods.map((mod: { id: string }) => mod.id)).toEqual(['cloud-cache']);

        // Upstream delists it and removes the zip before TTL expires.
        packageAvailable = false;
        catalog = catalogOf([], {
            delisted: [{
                id: 'cloud-cache',
                reason: '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。',
            }],
        });
        expect(await instance.install('cloud-cache')).toEqual({ ok: false, error: 'market-mod-delisted' });
        // Cache was refreshed in the process.
        const current = await instance.getCatalog();
        expect(current.catalog.mods).toEqual([]);
        expect(current.catalog.delisted.map((entry: { id: string }) => entry.id)).toEqual(['cloud-cache']);
    });
});

describe('installing an Awesome-Folia release', () => {
    const zipBytes = new TextEncoder().encode('pretend this is the author\'s zip');
    const RELEASE_URL = 'https://github.com/me/outside/releases/download/v2.0.0/outside-2.0.0.zip';

    const PROXIES = ['https://p1.example/', 'https://p2.example/'];
    const create = (answer: (url: string, init: { redirect: string; signal: AbortSignal }) => FakeResponse | Promise<FakeResponse>, installModFromZip: (zipPath: string, options: unknown) => Promise<Record<string, unknown>>, more: Record<string, unknown> = {}) => {
        const calls: Array<{ url: string; redirect: string }> = [];
        const catalog = catalogOf([], { awesome: [{
            id: 'outside', kind: 'source', url: 'https://github.com/me/outside', owners: ['me'],
            download: { url: RELEASE_URL, sha256: sha(zipBytes), size: zipBytes.length, version: '2.0.0', tag: 'v2.0.0', ...more },
        }] });
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async (url: string, init: { redirect: string; signal: AbortSignal }) => {
                calls.push({ url, redirect: init.redirect });
                return url.endsWith('/catalog.json') ? respond(200, JSON.stringify(catalog)) : answer(url, init);
            },
            installModFromZip,
            releaseProxies: PROXIES,
        });
        return { instance, calls };
    };
    const downloads = (calls: Array<{ url: string }>) => calls.map((call) => call.url).filter((url) => !url.endsWith('/catalog.json'));

    it('downloads from GitHub, following its redirect, and installs it unsigned as that id and version', async () => {
        const seen: unknown[] = [];
        const { instance, calls } = create(() => respond(200, zipBytes), async (_zipPath, options) => {
            seen.push(options);
            return { ok: true, id: 'outside', mods: [] };
        });
        expect(await instance.install('outside')).toMatchObject({ ok: true });
        expect(calls.at(-1)).toEqual({ url: RELEASE_URL, redirect: 'follow' });
        expect(seen).toEqual([{ expect: { id: 'outside', version: '2.0.0', unsigned: true } }]);
    });

    it('refuses bytes that are not the recorded ones', async () => {
        let installed = false;
        const { instance } = create(() => respond(200, new TextEncoder().encode('swapped')), async () => {
            installed = true;
            return { ok: true };
        });
        expect(await instance.install('outside')).toEqual({ ok: false, error: 'market-checksum-mismatch' });
        expect(installed).toBe(false);
    });

    it('says GitHub could not be reached, not the market', async () => {
        const { instance } = create(() => { throw new Error('ETIMEDOUT'); }, async () => ({ ok: true }));
        expect((await instance.install('outside')).error).toMatch(/^market-release-unreachable:market-offline:/);
        const { instance: refused } = create(() => respond(404), async () => ({ ok: true }));
        expect(await refused.install('outside')).toEqual({ ok: false, error: 'market-release-unreachable:market-http:404' });
    });

    it('reads the release through the proxies, in order, when GitHub does not give it', async () => {
        const seen: unknown[] = [];
        const { instance, calls } = create((url) => {
            if (url === RELEASE_URL) throw new Error('ECONNRESET');
            return respond(200, zipBytes);
        }, async (_zipPath, options) => {
            seen.push(options);
            return { ok: true, id: 'outside', mods: [] };
        });
        expect(await instance.install('outside')).toMatchObject({ ok: true });
        // The full GitHub URL right after the proxy's address; the first proxy gave it, so the second is never asked.
        expect(downloads(calls)).toEqual([RELEASE_URL, `https://p1.example/${RELEASE_URL}`]);
        expect(calls.at(-1)?.redirect).toBe('follow');
        expect(seen).toEqual([{ expect: { id: 'outside', version: '2.0.0', unsigned: true } }]);
        expect(console.info).toHaveBeenCalledWith(expect.stringContaining('(GitHub release via p1.example): installed'));
    });

    it('drops what a proxy gives when it is not the recorded file, and takes the next', async () => {
        const installed: string[] = [];
        const { instance, calls } = create((url) => {
            if (url === RELEASE_URL) return respond(502);
            if (url.startsWith('https://p1.example/')) return respond(200, new TextEncoder().encode('a package of the proxy\'s own'));
            return respond(200, zipBytes);
        }, async (zipPath) => {
            installed.push(fs.readFileSync(zipPath, 'utf8'));
            return { ok: true, id: 'outside', mods: [] };
        });
        expect(await instance.install('outside')).toMatchObject({ ok: true });
        expect(downloads(calls)).toEqual([RELEASE_URL, `https://p1.example/${RELEASE_URL}`, `https://p2.example/${RELEASE_URL}`]);
        expect(installed).toEqual(['pretend this is the author\'s zip']);
    });

    it('reports GitHub\'s own error when every route fails', async () => {
        let installed = false;
        const { instance, calls } = create((url) => {
            if (url === RELEASE_URL) return respond(404);
            if (url.startsWith('https://p1.example/')) throw new Error('ENOTFOUND');
            return respond(200, new TextEncoder().encode('swapped'));
        }, async () => {
            installed = true;
            return { ok: true };
        });
        expect(await instance.install('outside')).toEqual({ ok: false, error: 'market-release-unreachable:market-http:404' });
        expect(downloads(calls)).toHaveLength(3);
        expect(installed).toBe(false);
    });

    // A body that brings `chunks` one at a time, `every` ms apart, and fails once the request is aborted (as net.fetch's does).
    const trickle = (signal: AbortSignal, chunks: Uint8Array[], every: number): FakeResponse => {
        let index = 0;
        const read = () => new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
            if (signal.aborted) return reject(new Error('aborted'));
            const timer = setTimeout(() => resolve(index < chunks.length ? { done: false, value: chunks[index++] } : { done: true }), every);
            signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
        });
        return { ...respond(200), body: { getReader: () => ({ read, cancel: async () => {} }) } } as unknown as FakeResponse;
    };
    const split = (bytes: Uint8Array, parts: number) => Array.from({ length: parts }, (_, part) => bytes.slice(
        Math.floor((part * bytes.length) / parts), Math.floor(((part + 1) * bytes.length) / parts),
    ));

    describe('time limits', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => { vi.useRealTimers(); });

        it('gives a route with another after it a minute at most, even while its bytes keep coming', async () => {
            const { instance, calls } = create((url, init) => {
                // GitHub never stalls for the 30 s watchdog, but would take far longer than a minute.
                if (url === RELEASE_URL) return trickle(init.signal, Array.from({ length: 200 }, () => new Uint8Array([1])), 10_000);
                return respond(200, zipBytes);
            }, async () => ({ ok: true, id: 'outside', mods: [] }));
            const result = instance.install('outside');
            await vi.advanceTimersByTimeAsync(59_000);
            expect(downloads(calls)).toEqual([RELEASE_URL]);
            await vi.advanceTimersByTimeAsync(2_000);
            expect(await result).toMatchObject({ ok: true });
            expect(downloads(calls)).toEqual([RELEASE_URL, `https://p1.example/${RELEASE_URL}`]);
        });

        it('gives the last route the whole time: a slow answer and a slow body still come through', async () => {
            const { instance, calls } = create((url, init) => {
                if (!url.startsWith('https://p2.example/')) return respond(502);
                // No answer for 20 s (past the 15 s a quick route waits), then a body that takes 80 s more.
                return new Promise((resolve) => {
                    setTimeout(() => resolve(trickle(init.signal, split(zipBytes, 8), 10_000)), 20_000);
                });
            }, async () => ({ ok: true, id: 'outside', mods: [] }));
            const result = instance.install('outside');
            await vi.advanceTimersByTimeAsync(120_000);
            expect(await result).toMatchObject({ ok: true });
            expect(downloads(calls)).toEqual([RELEASE_URL, `https://p1.example/${RELEASE_URL}`, `https://p2.example/${RELEASE_URL}`]);
        });
    });

    it('never sends the market\'s own packages through a proxy', async () => {
        const calls: string[] = [];
        const catalog = catalogOf([modEntry({ download: { url: '/downloads/nice-mod-1.2.0.zip', sha256: 'b'.repeat(64), size: 100 } })]);
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async (url: string) => {
                calls.push(url);
                if (url.endsWith('/catalog.json')) return respond(200, JSON.stringify(catalog));
                throw new Error('ECONNRESET');
            },
            installModFromZip: async () => ({ ok: true }),
            releaseProxies: PROXIES,
        });
        expect((await instance.install('nice-mod')).error).toMatch(/^market-offline:/);
        expect(calls.filter((url) => !url.endsWith('/catalog.json'))).toEqual([`${ORIGIN}/downloads/nice-mod-1.2.0.zip`]);
    });
});

describe('the GitHub proxies a release falls back to', () => {
    it('are the shared list in a packaged app, whatever the environment says', () => {
        expect(market.resolveReleaseProxies({ isPackaged: true, env: { FOLIA_MOD_MARKET_RELEASE_PROXIES: 'http://localhost:4173/proxy/' } })).toBe(GITHUB_PROXY_PREFIXES);
        expect(market.resolveReleaseProxies({ isPackaged: false, env: {} })).toBe(GITHUB_PROXY_PREFIXES);
    });

    it('can be a local copy in a development build, only addresses that end in a slash', () => {
        expect(market.resolveReleaseProxies({ isPackaged: false, env: { FOLIA_MOD_MARKET_RELEASE_PROXIES: ' http://localhost:4173/proxy/ , ftp://x/, https://no-slash.example ' } }))
            .toEqual(['http://localhost:4173/proxy/']);
        expect(market.resolveReleaseProxies({ isPackaged: false, env: { FOLIA_MOD_MARKET_RELEASE_PROXIES: 'nonsense' } })).toBe(GITHUB_PROXY_PREFIXES);
    });
});

describe('installing while the catalog cannot be read', () => {
    it('says why, not that the mod is unknown', async () => {
        const instance = market.createModMarket({
            origin: ORIGIN,
            cacheDir: path.join(work, 'mod-market'),
            fetchImpl: async () => { throw new Error('ENOTFOUND'); },
            installModFromZip: async () => ({ ok: true }),
        });
        expect((await instance.install('outside')).error).toMatch(/^market-offline:/);
    });
});

describe('the installer checks what the market expects', () => {
    const writeZip = (manifest: Record<string, unknown>) => {
        const zipPath = path.join(work, `${String(manifest.id)}.zip`);
        fs.writeFileSync(zipPath, zipSync({
            [`${String(manifest.id)}/mod.json`]: strToU8(JSON.stringify(manifest)),
            [`${String(manifest.id)}/client.mjs`]: strToU8('export default () => {};\n'),
        }));
        return zipPath;
    };
    const installer = () => {
        const userData = path.join(work, 'userdata');
        return {
            userData,
            zipInstall: createZipInstall({
                app: { getPath: () => userData },
                isModSystemEnabled: () => true,
                loadAll: async () => [],
                emitLog: () => {},
                serializeError: (error: Error) => error.message,
            }),
        };
    };
    const manifest = { id: 'nice-mod', name: 'Nice mod', version: '1.2.0', folium: 2, folia: '>=0.7.0', client: 'client.mjs' };

    it('installs an unsigned zip from the disk as before', async () => {
        const { zipInstall, userData } = installer();
        expect(await zipInstall.installModFromZip(writeZip(manifest))).toMatchObject({ ok: true, id: 'nice-mod' });
        expect(fs.existsSync(path.join(userData, 'mods', 'nice-mod', 'mod.json'))).toBe(true);
    });

    it('refuses another mod than the expected one', async () => {
        const { zipInstall, userData } = installer();
        const answer = await zipInstall.installModFromZip(writeZip(manifest), { expect: { id: 'other-mod', digest: DIGEST, channel: 'release' } });
        expect(answer).toEqual({ ok: false, error: 'market-id-mismatch' });
        expect(fs.existsSync(path.join(userData, 'mods', 'nice-mod'))).toBe(false);
    });

    it('refuses another version than the catalog announces', async () => {
        const { zipInstall, userData } = installer();
        const answer = await zipInstall.installModFromZip(writeZip(manifest), { expect: { id: 'nice-mod', version: '9.9.9', digest: DIGEST, channel: 'release' } });
        expect(answer).toEqual({ ok: false, error: 'market-version-mismatch' });
        expect(fs.existsSync(path.join(userData, 'mods', 'nice-mod'))).toBe(false);
    });

    it('installs an Awesome-Folia release unsigned, holding it to the id and version only', async () => {
        const { zipInstall, userData } = installer();
        expect(await zipInstall.installModFromZip(writeZip(manifest), { expect: { id: 'nice-mod', version: '1.2.0', unsigned: true } }))
            .toMatchObject({ ok: true, id: 'nice-mod' });
        expect(fs.existsSync(path.join(userData, 'mods', 'nice-mod', 'mod.json'))).toBe(true);
        expect(await zipInstall.installModFromZip(writeZip(manifest), { expect: { id: 'nice-mod', version: '1.3.0', unsigned: true } }))
            .toEqual({ ok: false, error: 'market-version-mismatch' });
        expect(await zipInstall.installModFromZip(writeZip(manifest), { expect: { id: 'outside', version: '1.2.0', unsigned: true } }))
            .toEqual({ ok: false, error: 'market-id-mismatch' });
    });

    it("never installs a release under a built-in source's id", async () => {
        const { zipInstall, userData } = installer();
        const builtin = { ...manifest, id: 'netease' };
        expect(await zipInstall.installModFromZip(writeZip(builtin), { expect: { id: 'netease', version: '1.2.0', unsigned: true } }))
            .toEqual({ ok: false, error: 'market-release-reserved' });
        expect(fs.existsSync(path.join(userData, 'mods', 'netease'))).toBe(false);
    });

    it('refuses unsigned files the market said were signed', async () => {
        const { zipInstall, userData } = installer();
        for (const channel of ['release', 'beta']) {
            const answer = await zipInstall.installModFromZip(writeZip(manifest), { expect: { id: 'nice-mod', digest: DIGEST, channel } });
            expect(answer).toEqual({ ok: false, error: 'market-signature:unsigned' });
        }
        expect(fs.existsSync(path.join(userData, 'mods', 'nice-mod'))).toBe(false);
    });
});
