import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { isEmptyModsQuery, parseModsQuery, toggleModsQueryToken } from '@/mods/market/modsQuery';
import { availableUpdateOf, buildModViewItems, compareModVersions, delistedEntryOf, searchModViewItems, sectionModViewItems } from '@/mods/market/marketModel';
import { canUninstall, primaryActionOf } from '@/mods/market/modActions';
import { translateModError } from '@/mods/manager/modErrors';
import zhCN from '@/i18n/locales/zh-CN';
import en from '@/i18n/locales/en';
import idLocale from '@/i18n/locales/in';
import viLocale from '@/i18n/locales/vi';
import { COMPOUND_ISSUES_URL, FOLIA_ISSUES_URL, issuesUrlOf, modFeedbackOf } from '@/mods/market/modFeedback';
import { parseReadme, parseReadmeInline, readmeImageBase } from '@/mods/market/readmeMarkdown';
import { ReadmeView } from '@/mods/market/ReadmeView';
import type { ModAwesomeEntry, ModMarketCatalog, ModMarketDelistedEntry, ModMarketEntry, ModRuntimeInfo } from '@/mods/types';

// test/unit/mod-system/modMarketView.test.ts
// The window's half of the mods view (src/mods/market/): the search box's filters, the list that merges the
// installed mods with the catalog, where a mod's problems go, and the README reader, which must never
// produce HTML, links other than https, or images from outside the market / signed source.

const installedMod = (more: Partial<ModRuntimeInfo> = {}): ModRuntimeInfo => ({
    id: 'nice-mod',
    name: 'Nice mod',
    version: '1.0.0',
    author: 'someone',
    description: 'Does nice things',
    permissions: [],
    status: 'loaded',
    error: null,
    enabled: true,
    trustStale: false,
    signature: { status: 'unsigned' } as ModRuntimeInfo['signature'],
    devSource: false,
    experimental: [],
    embedOrigins: [],
    folia: '>=0.7.0',
    hasMain: false,
    clientUrl: null,
    tier: 'user',
    ...more,
});

const marketMod = (more: Partial<ModMarketEntry> = {}): ModMarketEntry => ({
    id: 'nice-mod',
    name: 'Nice mod',
    version: '1.1.0',
    author: 'someone',
    description: 'Does nice things',
    origin: 'community',
    channel: 'release',
    kind: 'standard',
    category: 'lyrics',
    tags: ['network'],
    permissions: [],
    experimental: [],
    embedOrigins: [],
    depends: [],
    folia: '>=0.7.0',
    hasMain: false,
    owners: [{ login: 'someone', url: null }],
    source: null,
    repository: null,
    bugs: null,
    readmeUrl: null,
    keyLabel: null,
    keyId: null,
    signedAt: null,
    addedAt: null,
    updatedAt: '2026-11-01',
    digest: `sha256:${'a'.repeat(64)}`,
    download: { url: 'https://market.example/downloads/x.zip', sha256: 'b'.repeat(64), size: 1 },
    preview: null,
    page: 'https://market.example/#mod-nice-mod',
    hostRange: 'ok',
    communityBlocked: false,
    ...more,
} as ModMarketEntry);

const awesomeEntry = (more: Partial<ModAwesomeEntry> = {}): ModAwesomeEntry => ({
    id: 'outside',
    name: 'Outside source',
    kind: 'source',
    category: null,
    description: 'A source kept elsewhere',
    url: 'https://github.com/me/outside',
    homepage: null,
    bugs: null,
    owners: [{ login: 'me', url: null }],
    tags: [],
    addedAt: null,
    updatedAt: '2026-10-01',
    download: null,
    ...more,
} as ModAwesomeEntry);

const releaseOf = (version: string) => ({
    url: `https://github.com/me/outside/releases/download/v${version}/outside-${version}.zip`,
    sha256: 'c'.repeat(64),
    size: 1024,
    version,
    tag: `v${version}`,
    publishedAt: null,
    releasePage: `https://github.com/me/outside/releases/tag/v${version}`,
});

const catalogOf = (
    mods: ModMarketEntry[],
    awesome: ModAwesomeEntry[] = [],
    delisted: ModMarketDelistedEntry[] = [],
): ModMarketCatalog => ({
    version: 3,
    commit: null,
    origin: 'https://market.example',
    categories: [
        { id: 'lyrics', label: { 'zh-CN': '歌词显示', en: 'Lyrics' } },
        { id: 'visualizer', label: { 'zh-CN': '歌词动画', en: 'Visualizers' } },
    ],
    mods,
    awesome,
    delisted,
} as ModMarketCatalog);

describe('the search box', () => {
    it('splits filters, a category and words', () => {
        expect(parseModsQuery('  @Installed lyric @category:Lyrics @nope @installed  Desk ')).toEqual({
            filters: ['installed'],
            category: 'lyrics',
            words: ['lyric', '@nope', 'desk'],
        });
        expect(isEmptyModsQuery(parseModsQuery('   '))).toBe(true);
        expect(isEmptyModsQuery(parseModsQuery('@beta'))).toBe(false);
    });

    it('puts a filter in, takes it out again, and keeps one category', () => {
        expect(toggleModsQueryToken('lyric', '@updates')).toBe('@updates lyric');
        expect(toggleModsQueryToken('@updates lyric', '@updates')).toBe('lyric');
        expect(toggleModsQueryToken('@category:lyrics word', '@category:visualizer')).toBe('@category:visualizer word');
    });
});

describe('the merged list', () => {
    it('orders versions by number', () => {
        expect(compareModVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
        expect(compareModVersions('1.0.0', '1.0.0')).toBe(0);
        expect(compareModVersions('nope', '0.0.1')).toBeLessThan(0);
    });

    it('offers an update only to a user mod, and not one this Folia is too old for', () => {
        const catalog = catalogOf([
            marketMod(),
            marketMod({ id: 'old-host', hostRange: 'too-old' }),
            marketMod({ id: 'builtin-mod' }),
            marketMod({ id: 'same', version: '1.0.0' }),
        ]);
        const items = buildModViewItems([
            installedMod(),
            installedMod({ id: 'old-host' }),
            installedMod({ id: 'builtin-mod', tier: 'builtin' }),
            installedMod({ id: 'same' }),
        ], catalog);
        const update = Object.fromEntries(items.map((item) => [item.id, item.hasUpdate]));
        expect(update).toEqual({ 'nice-mod': true, 'old-host': false, 'builtin-mod': false, same: false });
    });

    it('lists each id once, then the market, then awesome entries', () => {
        const items = buildModViewItems(
            [installedMod()],
            catalogOf([marketMod(), marketMod({ id: 'other-mod', name: 'Other' })], [awesomeEntry({ id: 'nice-mod' })]),
        );
        expect(items.map((item) => item.key)).toEqual(['mod:nice-mod', 'mod:other-mod', 'awesome:nice-mod']);
        expect(items[0]).toMatchObject({ installed: expect.anything(), market: expect.anything(), version: '1.0.0', category: 'lyrics' });
    });

    it('offers an awesome entry\'s release: install when absent, update a user copy, never a built-in one', () => {
        const release = awesomeEntry({ download: releaseOf('2.0.0'), communityBlocked: false });
        const absent = buildModViewItems([], catalogOf([], [release, awesomeEntry({ id: 'link-only' })]));
        expect(absent.map((item) => [item.key, item.version, Boolean(item.awesomeRelease)])).toEqual([
            ['awesome:outside', '2.0.0', true],
            ['awesome:link-only', null, false],
        ]);
        expect(primaryActionOf(absent[0], false)).toEqual({ kind: 'install' });
        expect(primaryActionOf(absent[1], false)).toEqual({ kind: 'open', url: 'https://github.com/me/outside' });
        const blocked = buildModViewItems([], catalogOf([], [{ ...release, communityBlocked: true }]));
        expect(primaryActionOf(blocked[0], false)).toEqual({ kind: 'needsCommunity' });

        // Installed: the mod's own line stands for the entry, and a newer release is an update.
        const installed = buildModViewItems([installedMod({ id: 'outside', version: '1.0.0' })], catalogOf([], [release]));
        expect(installed.map((item) => item.key)).toEqual(['mod:outside']);
        expect(installed[0]).toMatchObject({ hasUpdate: true, updateVersion: '2.0.0' });
        expect(primaryActionOf(installed[0], false)).toEqual({ kind: 'update' });
        const current = buildModViewItems([installedMod({ id: 'outside', version: '2.0.0' })], catalogOf([], [release]));
        expect(current[0]).toMatchObject({ hasUpdate: false, updateVersion: null });
        const override = buildModViewItems([installedMod({ id: 'outside', version: '1.0.0', tier: 'override' })], catalogOf([], [release]));
        expect(override[0].hasUpdate).toBe(false);

        // A copy Folium signed is not the release's to replace; nor is an update offered while community mods are off.
        const signed = buildModViewItems([installedMod({ id: 'outside', version: '1.0.0', signature: { status: 'verified' } as ModRuntimeInfo['signature'] })], catalogOf([], [release]));
        expect(signed.map((item) => [item.key, item.hasUpdate, Boolean(item.awesomeRelease)])).toEqual([['mod:outside', false, false], ['awesome:outside', false, true]]);
        const off = buildModViewItems([installedMod({ id: 'outside', version: '1.0.0' })], catalogOf([], [{ ...release, communityBlocked: true }]));
        expect(off[0].hasUpdate).toBe(false);

        // A market mod of the same id wins: its version, not the release's.
        const both = buildModViewItems([installedMod({ id: 'outside', version: '1.0.0' })], catalogOf([marketMod({ id: 'outside', version: '1.5.0' })], [release]));
        expect(both[0]).toMatchObject({ updateVersion: '1.5.0', awesomeRelease: null });
    });

    it('sections the list: updates, held back, installed, the market by category, awesome', () => {
        const items = buildModViewItems(
            [installedMod(), installedMod({ id: 'old-mod', name: 'Old', error: 'host-range-expired', status: 'error' })],
            catalogOf([
                marketMod(),
                marketMod({ id: 'show', name: 'Show', category: 'visualizer' }),
                marketMod({ id: 'stray', name: 'Stray', category: 'unknown-category' }),
            ], [awesomeEntry()]),
        );
        const sections = sectionModViewItems(items, catalogOf([]).categories, 'name');
        expect(sections.map((section) => [section.id, section.items.map((item) => item.id)])).toEqual([
            ['updates', ['nice-mod']],
            ['expired', ['old-mod']],
            ['installed', ['nice-mod', 'old-mod']],
            ['category:visualizer', ['show']],
            ['category:other', ['stray']],
            ['awesome', ['outside']],
        ]);
    });

    it('searches with filters and words, installed ones first', () => {
        const items = buildModViewItems(
            [installedMod({ id: 'desk', name: 'Desk lyrics', enabled: false })],
            catalogOf([marketMod({ id: 'lyric-wall', name: 'Lyric wall' }), marketMod({ id: 'beta-mod', name: 'Beta', channel: 'beta', category: 'visualizer' })], [awesomeEntry()]),
            (id) => (id === 'lyrics' ? '歌词显示' : id),
        );
        const ids = (query: string) => searchModViewItems(items, parseModsQuery(query), 'name').map((item) => item.key);
        expect(ids('lyric')).toEqual(['mod:desk', 'mod:lyric-wall']);
        expect(ids('@disabled')).toEqual(['mod:desk']);
        expect(ids('@beta')).toEqual(['mod:beta-mod']);
        expect(ids('@awesome')).toEqual(['awesome:outside']);
        expect(ids('@source')).toEqual(['awesome:outside']);
        expect(ids('歌词')).toEqual(['mod:lyric-wall']);
        expect(ids('@category:lyrics wall')).toEqual(['mod:lyric-wall']);
    });

    it('marks only market-signed installed copies as delisted, keeps toggle/uninstall and blocks updates', () => {
        const cloudCacheReason = '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。';
        const delistedEntry: ModMarketDelistedEntry = {
            id: 'cloud-cache',
            reason: cloudCacheReason,
        };
        const cloudCacheInstalled = installedMod({
            id: 'cloud-cache',
            name: '云缓存供应商 Cloud Cache Provider',
            version: '0.1.2',
            tier: 'user',
            uninstallable: true,
            signature: { status: 'verified', reason: null, keyId: 'folium-ci-2026-1', keyLabel: 'Folium CI', signedAt: '2026-12-16T00:00:00Z' },
        });
        const normalInstalled = installedMod({
            id: 'nice-mod',
            version: '1.0.0',
            tier: 'user',
            uninstallable: true,
            signature: { status: 'verified', reason: null, keyId: 'folium-ci-2026-1', keyLabel: 'Folium CI', signedAt: '2026-12-01T00:00:00Z' },
        });
        // Even if a dirty catalog lists the same id in both mods and delisted, delisted wins.
        const catalog = catalogOf([
            marketMod({ id: 'cloud-cache', version: '0.2.0' }),
            marketMod({ id: 'nice-mod', version: '1.1.0' }),
            marketMod({ id: 'other-delisted', version: '1.0.0' }),
        ], [], [
            delistedEntry,
            { id: 'other-delisted', reason: 'Removed' },
        ]);

        const items = buildModViewItems([cloudCacheInstalled, normalInstalled], catalog);
        // Uninstalled delisted mod is not offered in the market list.
        expect(items.map((item) => item.id)).toEqual(['cloud-cache', 'nice-mod']);

        const cloudItem = items[0];
        // Name and version come from the locally installed manifest, not the delisted entry.
        expect(cloudItem.name).toBe('云缓存供应商 Cloud Cache Provider');
        expect(cloudItem.version).toBe('0.1.2');
        expect(cloudItem.delisted).toEqual(delistedEntry);
        expect(cloudItem.market).toBeNull();
        expect(cloudItem.hasUpdate).toBe(false);
        expect(cloudItem.updateVersion).toBeNull();
        expect(availableUpdateOf(cloudCacheInstalled, catalog)).toBeNull();
        expect(primaryActionOf(cloudItem, false)).toEqual({ kind: 'toggle' });
        expect(canUninstall(cloudItem)).toBe(true);

        // Normal mod still gets its update and appears in the updates section.
        const normalItem = items[1];
        expect(normalItem.delisted).toBeNull();
        expect(normalItem.hasUpdate).toBe(true);
        expect(normalItem.updateVersion).toBe('1.1.0');
        expect(primaryActionOf(normalItem, false)).toEqual({ kind: 'update' });
        const sections = sectionModViewItems(items, catalog.categories, 'name');
        expect(sections.find((section) => section.id === 'updates')?.items.map((item) => item.id)).toEqual(['nice-mod']);

        // Beta-signed and override market copies are also recognized as coming from the market.
        const betaCopy = installedMod({
            id: 'cloud-cache',
            version: '0.1.2',
            tier: 'user',
            signature: { status: 'beta', reason: null, keyId: 'folium-beta-2026-1', keyLabel: 'Folium beta', signedAt: null },
        });
        expect(delistedEntryOf(betaCopy, catalog)).toEqual(delistedEntry);
        const overrideCopy = installedMod({
            id: 'cloud-cache',
            version: '0.1.2',
            tier: 'override',
            signature: { status: 'verified', reason: null, keyId: 'folium-2026-1', keyLabel: 'Folium official', signedAt: null },
        });
        expect(delistedEntryOf(overrideCopy, catalog)).toEqual(delistedEntry);
    });

    it('never marks manual local, modified, dev, builtin, or resources mods as delisted', () => {
        const catalog = catalogOf([], [], [{
            id: 'cloud-cache',
            reason: '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。',
        }]);
        const localCopies: ModRuntimeInfo[] = [
            installedMod({ id: 'cloud-cache', version: '0.1.2', tier: 'user', signature: { status: 'unsigned', reason: null, keyId: null, keyLabel: null, signedAt: null } }),
            installedMod({ id: 'cloud-cache', version: '0.1.2', tier: 'user', signature: { status: 'invalid', reason: 'digest-mismatch', keyId: 'folium-ci-2026-1', keyLabel: 'Folium CI', signedAt: null } }),
            installedMod({ id: 'cloud-cache', version: '0.1.2', tier: 'repo', devSource: true, signature: { status: 'verified', reason: null, keyId: 'folium-ci-2026-1', keyLabel: 'Folium CI', signedAt: null } }),
            installedMod({ id: 'cloud-cache', version: '0.1.2', tier: 'builtin', signature: { status: 'builtin', reason: null, keyId: null, keyLabel: null, signedAt: null } }),
            installedMod({ id: 'cloud-cache', version: '0.1.2', tier: 'resources', signature: { status: 'verified', reason: null, keyId: 'folium-2026-1', keyLabel: 'Folium official', signedAt: null } }),
        ];
        for (const mod of localCopies) {
            expect(delistedEntryOf(mod, catalog), `${mod.tier}:${mod.signature.status}`).toBeNull();
            const [item] = buildModViewItems([mod], catalog);
            expect(item.delisted, `${mod.tier}:${mod.signature.status}`).toBeNull();
            expect(item.hasUpdate).toBe(false);
        }
    });

    it('never marks mods delisted when catalog is absent, legacy, or simply omits the id, and clears after relisting', () => {
        const cloudCacheInstalled = installedMod({
            id: 'cloud-cache',
            name: '云缓存供应商 Cloud Cache Provider',
            version: '0.1.2',
            tier: 'user',
            signature: { status: 'verified', reason: null, keyId: 'folium-ci-2026-1', keyLabel: 'Folium CI', signedAt: null },
        });
        // No catalog (offline / fetch failed without cache).
        expect(buildModViewItems([cloudCacheInstalled], null)[0].delisted).toBeNull();
        // Legacy catalog without a delisted field.
        const legacyCatalog = { ...catalogOf([]), delisted: undefined };
        expect(buildModViewItems([cloudCacheInstalled], legacyCatalog)[0].delisted).toBeNull();
        // Catalog omits cloud-cache from both mods and delisted.
        expect(buildModViewItems([cloudCacheInstalled], catalogOf([marketMod()]))[0].delisted).toBeNull();

        // Relisted with a newer version: delisted notice disappears and update resumes.
        const relistedCatalog = catalogOf([marketMod({ id: 'cloud-cache', version: '0.2.0' })], [], []);
        const [relistedItem] = buildModViewItems([cloudCacheInstalled], relistedCatalog);
        expect(relistedItem.delisted).toBeNull();
        expect(relistedItem.hasUpdate).toBe(true);
        expect(relistedItem.updateVersion).toBe('0.2.0');
        expect(primaryActionOf(relistedItem, false)).toEqual({ kind: 'update' });
    });

    it('provides localized delisted copy and error text across all shipped locales', () => {
        const locales = [zhCN, en, idLocale, viLocale] as Array<{ mods: { view: Record<string, unknown>; errors: Record<string, string> } }>;
        for (const locale of locales) {
            expect(typeof locale.mods.view.markDelisted).toBe('string');
            expect(String(locale.mods.view.markDelisted).length).toBeGreaterThan(0);
            expect(typeof locale.mods.view.delistedTitle).toBe('string');
            expect(typeof locale.mods.view.delistedHint).toBe('string');
            const translated = translateModError(
                (key, options) => {
                    const errorKey = key.replace(/^mods\.errors\./, '');
                    return locale.mods.errors[errorKey] ?? String(options.defaultValue ?? key);
                },
                'market-mod-delisted',
                'install-failed',
            );
            expect(translated).toBe(locale.mods.errors['market-mod-delisted']);
            expect(translated).not.toBe('market-mod-delisted');
        }
    });

    it('clears stale market-mod-delisted progress and updates updateCount after relisting refresh', async () => {
        const cloudCacheInstalled = installedMod({
            id: 'cloud-cache',
            name: '云缓存供应商 Cloud Cache Provider',
            version: '0.1.2',
            tier: 'user',
            signature: { status: 'verified', reason: null, keyId: 'folium-ci-2026-1', keyLabel: 'Folium CI', signedAt: null },
        });
        const delistedCatalog = catalogOf([], [], [{
            id: 'cloud-cache',
            reason: '作者已关闭服务器，云端缓存无法继续使用。应作者申请，该模组已下架。',
        }]);
        const relistedCatalog = catalogOf([marketMod({ id: 'cloud-cache', version: '0.2.0' })], [], []);
        let currentCatalog = delistedCatalog;
        let currentMods: ModRuntimeInfo[] = [cloudCacheInstalled];
        const listeners = new Set<(state: { mods: ModRuntimeInfo[] }, prev: { mods: ModRuntimeInfo[] }) => void>();

        vi.resetModules();
        vi.doMock('@/mods/useModsStore', () => ({
            useModsStore: {
                getState: () => ({ mods: currentMods, refresh: vi.fn(async () => {}) }),
                setState: (patch: { mods?: ModRuntimeInfo[] }) => {
                    const prev = { mods: currentMods };
                    if (patch.mods) currentMods = patch.mods;
                    listeners.forEach((fn) => fn({ mods: currentMods }, prev));
                },
                subscribe: (fn: (state: { mods: ModRuntimeInfo[] }, prev: { mods: ModRuntimeInfo[] }) => void) => {
                    listeners.add(fn);
                    return () => listeners.delete(fn);
                },
            },
        }));
        vi.doMock('@/mods/ipc', () => ({
            isModsBridgeAvailable: () => true,
            getMarketCatalog: vi.fn(async () => ({ ok: true, catalog: currentCatalog, fetchedAt: Date.now(), stale: false })),
            getMarketReadme: vi.fn(async () => ({ ok: false, error: 'market-readme-url' })),
            installFromMarket: vi.fn(async () => ({ ok: false, error: 'market-mod-delisted' })),
            subscribeMarketProgress: vi.fn(() => () => {}),
            uninstallMod: vi.fn(async () => ({ ok: true, mods: [] })),
            allowExpiredModRange: vi.fn(async () => ({ ok: true, mods: [] })),
            revokeExpiredModRange: vi.fn(async () => ({ ok: true, mods: [] })),
        }));
        try {
            const { useModMarketStore } = await import('@/mods/market/useModMarketStore');
            useModMarketStore.setState({ catalog: null, progress: {}, updateCount: 0 });

            await useModMarketStore.getState().load({ force: true });
            expect(useModMarketStore.getState().updateCount).toBe(0);

            const refused = await useModMarketStore.getState().install('cloud-cache');
            expect(refused).toEqual({ ok: false, error: 'market-mod-delisted' });
            expect(useModMarketStore.getState().progress['cloud-cache']).toEqual({
                id: 'cloud-cache',
                phase: 'error',
                error: 'market-mod-delisted',
            });

            currentCatalog = relistedCatalog;
            await useModMarketStore.getState().load({ force: true });
            expect(useModMarketStore.getState().progress['cloud-cache']).toBeUndefined();
            expect(useModMarketStore.getState().updateCount).toBe(1);

            // Delisted again while this window still shows the mod with an update: a refused install takes over
            // the catalog the main process has just read.
            currentCatalog = delistedCatalog;
            await useModMarketStore.getState().install('cloud-cache');
            expect(useModMarketStore.getState().catalog).toBe(delistedCatalog);
            expect(useModMarketStore.getState().updateCount).toBe(0);
            expect(useModMarketStore.getState().progress['cloud-cache']).toMatchObject({ phase: 'error', error: 'market-mod-delisted' });

            // Relisted, and installed from the newer catalog: the notice goes with the old one.
            currentCatalog = relistedCatalog;
            vi.mocked((await import('@/mods/ipc')).installFromMarket).mockResolvedValueOnce({ ok: true, mods: [] });
            await useModMarketStore.getState().install('cloud-cache');
            expect(useModMarketStore.getState().catalog).toBe(relistedCatalog);
            expect(useModMarketStore.getState().progress['cloud-cache']).toBeUndefined();
        } finally {
            vi.doUnmock('@/mods/useModsStore');
            vi.doUnmock('@/mods/ipc');
        }
    });
});

describe('where problems go', () => {
    it('knows the trackers of the common forges', () => {
        expect(issuesUrlOf('https://github.com/me/mod.git')).toBe('https://github.com/me/mod/issues');
        expect(issuesUrlOf('https://gitlab.com/me/mod')).toBe('https://gitlab.com/me/mod/-/issues');
        expect(issuesUrlOf('https://example.com/me/mod')).toBeNull();
        expect(issuesUrlOf('http://github.com/me/mod')).toBeNull();
    });

    it('asks the manifest first, then the catalog, then the official tracker', () => {
        const own = installedMod({ bugs: 'https://bugs.example/mine', repository: 'https://github.com/me/mod' });
        expect(modFeedbackOf({ installed: own, market: marketMod({ bugs: 'https://other.example' }) }))
            .toEqual({ url: 'https://bugs.example/mine', repository: 'https://github.com/me/mod', owner: 'author' });
        expect(modFeedbackOf({ installed: installedMod({ repository: 'https://github.com/me/mod' }) }).url)
            .toBe('https://github.com/me/mod/issues');
        expect(modFeedbackOf({ installed: installedMod(), market: marketMod({ repository: 'https://codeberg.org/me/mod' }) }))
            .toEqual({ url: 'https://codeberg.org/me/mod/issues', repository: 'https://codeberg.org/me/mod', owner: 'author' });
        expect(modFeedbackOf({ market: marketMod({ origin: 'official' }) })).toMatchObject({ url: COMPOUND_ISSUES_URL, owner: 'compound' });
        expect(modFeedbackOf({ installed: installedMod() })).toEqual({ url: null, repository: null, owner: null });
    });

    it('sends a built-in mod to Folia, and an awesome entry to its own repository', () => {
        expect(modFeedbackOf({ installed: installedMod({ tier: 'builtin' }) })).toMatchObject({ url: FOLIA_ISSUES_URL, owner: 'folia' });
        expect(modFeedbackOf({ awesome: awesomeEntry() })).toEqual({
            url: 'https://github.com/me/outside/issues', repository: 'https://github.com/me/outside', owner: 'author',
        });
    });

    it('ignores links that are not https', () => {
        expect(modFeedbackOf({ installed: installedMod({ bugs: 'javascript:alert(1)', repository: 'http://github.com/me/mod' }) }).url).toBeNull();
    });
});

describe('the README reader', () => {
    const options = { base: 'https://market.example/readmes/nice-mod-1.0.0.md', imageOrigin: 'https://market.example' };

    it('reads the blocks it knows', () => {
        const blocks = parseReadme([
            '# Title', '', 'Some **bold** and *em* and `code`.', '', '- one', '- two', '  more', '', '1. first', '',
            '> quoted', '', '```js', '<b>not html</b>', '```', '', '---',
        ].join('\n'), options);
        expect(blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'quote', 'code', 'rule']);
        expect(blocks[1]).toEqual({
            type: 'paragraph',
            children: [
                { type: 'text', text: 'Some ' }, { type: 'strong', children: [{ type: 'text', text: 'bold' }] },
                { type: 'text', text: ' and ' }, { type: 'em', children: [{ type: 'text', text: 'em' }] },
                { type: 'text', text: ' and ' }, { type: 'code', text: 'code' }, { type: 'text', text: '.' },
            ],
        });
        expect(blocks[2]).toMatchObject({ ordered: false, items: [[{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two more' }]] });
        expect(blocks[5]).toEqual({ type: 'code', text: '<b>not html</b>' });
    });

    it('keeps raw HTML as text', () => {
        expect(parseReadme('<img src=x onerror=alert(1)> <script>alert(1)</script>', options)).toEqual([
            { type: 'paragraph', children: [{ type: 'text', text: '<img src=x onerror=alert(1)> <script>alert(1)</script>' }] },
        ]);
    });

    it('keeps https links only, resolving relative ones against the README', () => {
        expect(parseReadmeInline('[ok](https://example.com/a)', options)).toEqual([
            { type: 'link', href: 'https://example.com/a', children: [{ type: 'text', text: 'ok' }] },
        ]);
        expect(parseReadmeInline('[rel](other.md)', options)).toEqual([
            { type: 'link', href: 'https://market.example/readmes/other.md', children: [{ type: 'text', text: 'rel' }] },
        ]);
        for (const bad of ['javascript:alert`1`', 'http://example.com', 'data:text/html,x', 'file:///c:/x']) {
            expect(parseReadmeInline(`[bad](${bad})`, options)).toEqual([{ type: 'text', text: 'bad' }]);
        }
        expect(parseReadmeInline('<https://example.com/x>', options)).toEqual([
            { type: 'link', href: 'https://example.com/x', children: [{ type: 'text', text: 'https://example.com/x' }] },
        ]);
    });

    it('loads images from the market site only', () => {
        expect(parseReadmeInline('![shot](https://market.example/previews/a.webp)', options)).toEqual([
            { type: 'image', src: 'https://market.example/previews/a.webp', alt: 'shot' },
        ]);
        expect(parseReadmeInline('![shot](https://tracker.example/pixel.png)', options)).toEqual([
            { type: 'link', href: 'https://tracker.example/pixel.png', children: [{ type: 'text', text: 'shot' }] },
        ]);
        expect(parseReadmeInline('![shot](https://market.example.evil/a.png)', options)[0].type).toBe('link');
        expect(parseReadmeInline('![shot](http://market.example/a.png)', options)).toEqual([{ type: 'text', text: 'shot' }]);
        // Without a market site, no image is loaded at all.
        expect(parseReadmeInline('![shot](https://market.example/a.png)', { base: null, imageOrigin: null })[0].type).toBe('link');
    });

    it('resolves relative README images from the signed source commit, or the market preview fallback', () => {
        const commit = 'a'.repeat(40);
        const imageBase = readmeImageBase('https://github.com/me/mod/', commit);
        expect(imageBase).toBe(`https://raw.githubusercontent.com/me/mod/${commit}/`);
        expect(readmeImageBase('https://cnb.cool/me/mod', commit)).toBeNull();
        expect(parseReadmeInline('![shot](preview.jpg)', { ...options, imageBase })).toEqual([
            { type: 'image', src: `https://raw.githubusercontent.com/me/mod/${commit}/preview.jpg`, alt: 'shot' },
        ]);
        expect(parseReadmeInline('![shot](./docs/flow.png)', { ...options, imageBase })[0]).toEqual({
            type: 'image', src: `https://raw.githubusercontent.com/me/mod/${commit}/docs/flow.png`, alt: 'shot',
        });
        expect(parseReadmeInline('![shot](preview.png)', { ...options, previewImageUrl: 'https://market.example/previews/a.jpg' })[0]).toEqual({
            type: 'image', src: 'https://market.example/previews/a.jpg', alt: 'shot',
        });
        expect(parseReadmeInline('![shot](../escape.png)', { ...options, imageBase })[0].type).toBe('link');
        expect(parseReadmeInline('![shot](https://tracker.example/pixel.png)', { ...options, imageBase })[0].type).toBe('link');
    });

    it('reads GFM pipe tables with alignment and escaped or code-span pipes', () => {
        const blocks = parseReadme([
            '| Name | Count | Note |',
            '| :--- | ---: | :---: |',
            '| **A** | 1 | `x | y` |',
            '| B \\| C | 2 | ok |',
            '',
            'after',
        ].join('\n'), options);
        expect(blocks.map((block) => block.type)).toEqual(['table', 'paragraph']);
        if (blocks[0].type !== 'table') throw new Error('expected a table');
        expect(blocks[0].align).toEqual(['left', 'right', 'center']);
        expect(blocks[0].header).toEqual([
            [{ type: 'text', text: 'Name' }],
            [{ type: 'text', text: 'Count' }],
            [{ type: 'text', text: 'Note' }],
        ]);
        expect(blocks[0].rows[0][2]).toEqual([{ type: 'code', text: 'x | y' }]);
        expect(blocks[0].rows[1][0]).toEqual([{ type: 'text', text: 'B | C' }]);
        const html = renderToStaticMarkup(React.createElement(ReadmeView, {
            text: '| Name | Count |\n| --- | ---: |\n| A | 1 |', base: null, imageOrigin: null,
        }));
        expect(html).toContain('<table');
        expect(html).toContain('<th');
        expect(html).toContain('text-align:right');
        expect(html).not.toContain('<script');
    });

    it('keeps a pipe-less row in a GFM table but stops at the next block structure', () => {
        const plain = parseReadme('| abc | def |\n| --- | --- |\n| bar | baz |\nbar', options);
        expect(plain.map((block) => block.type)).toEqual(['table']);
        if (plain[0].type !== 'table') throw new Error('expected a table');
        expect(plain[0].rows).toHaveLength(2);
        expect(plain[0].rows[1][0]).toEqual([{ type: 'text', text: 'bar' }]);
        expect(plain[0].rows[1][1]).toEqual([]);

        const quoted = parseReadme('| abc | def |\n| --- | --- |\n| bar | baz |\n> bar | baz', options);
        expect(quoted.map((block) => block.type)).toEqual(['table', 'quote']);
        const listed = parseReadme('| abc | def |\n| --- | --- |\n| bar | baz |\n- item | note', options);
        expect(listed.map((block) => block.type)).toEqual(['table', 'list']);
    });

    it('bounds hostile table dimensions before allocating one inline tree per cell', () => {
        const wide = (count: number, cell: string) => `| ${Array.from({ length: count }, () => cell).join(' | ')} |`;
        const tooWide = parseReadme([wide(33, 'h'), wide(33, '---'), wide(33, 'x')].join('\n'), options);
        expect(tooWide.some((block) => block.type === 'table')).toBe(false);

        const manyRows = parseReadme(['| h1 | h2 |', '| --- | --- |', ...Array.from({ length: 600 }, () => '| a | b |')].join('\n'), options);
        if (manyRows[0].type !== 'table') throw new Error('expected a table');
        expect(manyRows[0].rows).toHaveLength(500);

        const manyCells = parseReadme([wide(20, 'h'), wide(20, '---'), ...Array.from({ length: 250 }, () => wide(20, 'x'))].join('\n'), options);
        if (manyCells[0].type !== 'table') throw new Error('expected a table');
        expect(manyCells[0].rows).toHaveLength(200);
        expect(manyCells[0].rows).toHaveLength(4000 / 20);
    });

    it('leaves snake_case words alone', () => {
        expect(parseReadmeInline('use some_long_name here', options)).toEqual([{ type: 'text', text: 'use some_long_name here' }]);
    });
});
