// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FOLIUM_HOST_VERSION } from '@/mods/folium/shared';
import type { FoliumSourceDef } from '@/mods/folium/sources/contract';
import { sourcesRegistry } from '@/mods/folium/registries/sources';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { builtinSourcesSettled } from '@/services/onlineMusic/sourceReadiness';
import { WEB_SOURCES } from '@/services/onlineMusic/web';
import { readExternalWebSourceConfig } from '@/services/onlineMusic/web/externalWebSourceConfig';
import {
    checkExternalWebSourceModule,
    loadExternalWebSources,
    startExternalWebSources,
    type ExternalWebSourceEnv,
} from '@/services/onlineMusic/web/externalWebSources';

// test/unit/onlineMusic/externalWebSources.test.ts
// The web build's external web sources (services/onlineMusic/web/externalWebSources.ts, docs/folium/web-sources.md):
// how the deployer's list is read, which modules are refused, and that a module goes through the same registration as
// a bundled web source, with `web.apiBase` from the list.

const BASE = 'https://folia.example/app/';

/** A module of interface version 1 with one source; `overrides` replace its exports. */
const fakeModule = (modId: string, overrides: Record<string, unknown> = {}) => {
    const created: ExternalWebSourceEnv[] = [];
    const module = {
        foliaWebSource: 1,
        manifest: { id: modId, name: 'Demo', version: '1.2.3', sources: [{ id: `${modId}Src`, name: { 'zh-CN': '演示', en: 'Demo' } }] },
        locales: { 'zh-CN': { title: '演示' }, 'zh-TW': { title: '演示' }, en: { title: 'Demo' } },
        createSource: (env: ExternalWebSourceEnv): FoliumSourceDef => {
            created.push(env);
            return { id: `${modId}Src`, displayName: 'Demo', capabilities: {} } as FoliumSourceDef;
        },
        ...overrides,
    };
    return { module, created };
};

const registeredMods: string[] = [];
const load = (modules: Record<string, unknown>, apiBase = '/demo') => {
    Object.values(modules).forEach((module) => {
        const id = (module as { manifest?: { id?: unknown } } | undefined)?.manifest?.id;
        if (typeof id === 'string') registeredMods.push(id);
    });
    return loadExternalWebSources({
        entries: Object.keys(modules).map((module) => ({ module, apiBase })),
        importModule: async (url) => {
            // An entry mapped to undefined fails to load, as a module that is not there does.
            if (modules[url] === undefined) throw new Error(`no module at ${url}`);
            return modules[url];
        },
    });
};

afterEach(() => {
    registeredMods.splice(0).forEach((modId) => { sourcesRegistry.unregisterAll(modId); });
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('readExternalWebSourceConfig', () => {
    it('reads the runtime list, then the build list, resolving paths against the page', () => {
        expect(readExternalWebSourceConfig({
            runtime: [{ module: '/demo/_folia/web.mjs', apiBase: '/demo' }],
            build: JSON.stringify([{ module: 'https://cdn.example/other.mjs', apiBase: 'https://api.example/other/' }]),
            baseUrl: BASE,
        })).toEqual([
            { module: 'https://folia.example/demo/_folia/web.mjs', apiBase: '/demo' },
            { module: 'https://cdn.example/other.mjs', apiBase: 'https://api.example/other' },
        ]);
    });

    it('refuses each bad entry on its own and keeps the others', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const entries = readExternalWebSourceConfig({
            runtime: [
                'not an object',
                { module: 'javascript:alert(1)', apiBase: '/x' },
                { module: 'data:text/javascript,export%20default%201', apiBase: '/x' },
                { module: '/x.mjs' },
                { module: '/x.mjs', apiBase: '//elsewhere.example' },
                { module: '/x.mjs', apiBase: 'relative' },
                { module: '', apiBase: '/x' },
                { module: '/ok.mjs', apiBase: '/ok' },
                { module: 'https://folia.example/ok.mjs', apiBase: '/again' },
            ],
            build: undefined,
            baseUrl: BASE,
        });
        expect(entries).toEqual([{ module: 'https://folia.example/ok.mjs', apiBase: '/ok' }]);
        expect(warn).toHaveBeenCalledTimes(8);
        warn.mock.calls.forEach(([line]) => { expect(String(line)).toMatch(/^\[ExternalWebSources\] /); });
    });

    it('needs an absolute module address without a page to resolve against', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(readExternalWebSourceConfig({ runtime: [{ module: '/x.mjs', apiBase: '/x' }], build: '' })).toEqual([]);
    });

    it('ignores a build value that is not a JSON array, and a runtime value that is not a list', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(readExternalWebSourceConfig({ runtime: { module: '/x.mjs' }, build: '{nope', baseUrl: BASE })).toEqual([]);
        expect(readExternalWebSourceConfig({ runtime: undefined, build: '{"module":"/x.mjs"}', baseUrl: BASE })).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(3);
    });
});

describe('checkExternalWebSourceModule', () => {
    const none = new Set<string>();

    it('takes a module of interface version 1', () => {
        const { module } = fakeModule('ext-ok');
        expect(checkExternalWebSourceModule(module, none)).toBe(module);
    });

    it.each([
        ['another interface version', { foliaWebSource: 2 }, /foliaWebSource must be 1/],
        ['no interface version', { foliaWebSource: undefined }, /foliaWebSource must be 1/],
        ['no createSource', { createSource: undefined }, /createSource/],
        ['no manifest', { manifest: undefined }, /manifest is not an object/],
        ['a manifest without sources', { manifest: { id: 'ext-x', name: 'X', version: '1', sources: [] } }, /at least one source/],
        ['a bad source id', { manifest: { id: 'ext-x', name: 'X', version: '1', sources: [{ id: '../x', name: 'X' }] } }, /\.id must match/],
        ['a bad mod id', { manifest: { id: 'Ext X', name: 'X', version: '1', sources: [{ id: 'x', name: 'X' }] } }, /manifest\.id must match/],
        ['a source listed twice', { manifest: { id: 'ext-x', name: 'X', version: '1', sources: [{ id: 'x', name: 'X' }, { id: 'x', name: 'Y' }] } }, /twice/],
        ['locales that are not by language', { locales: { en: 'Demo' } }, /locales/],
    ])('refuses %s', (_, overrides, reason) => {
        const { module } = fakeModule('ext-bad', overrides);
        expect(checkExternalWebSourceModule(module, none)).toMatch(reason);
    });

    it('refuses the ids of a source this build carries, as a source or as the mod', () => {
        const bundled = WEB_SOURCES[0].id;
        const taken = new Set([bundled]);
        const asSource = fakeModule('ext-clash', { manifest: { id: 'ext-clash', name: 'X', version: '1', sources: [{ id: bundled, name: 'X' }] } });
        expect(checkExternalWebSourceModule(asSource.module, taken)).toMatch(`"${bundled}"`);
        const asMod = fakeModule(bundled);
        expect(checkExternalWebSourceModule(asMod.module, taken)).toMatch(`"${bundled}"`);
    });
});

describe('loadExternalWebSources', () => {
    it('registers a module through the web helper, handing it the configured API address', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const { module, created } = fakeModule('ext-demo');
        expect(await load({ 'https://folia.example/demo/_folia/web.mjs': module }, '/demo')).toEqual(['ext-demoSrc']);
        expect(getOnlineMusicProvider('ext-demoSrc')?.id).toBe('ext-demoSrc');
        expect(created).toHaveLength(1);
        expect(created[0].web).toEqual({ apiBase: '/demo' });
        expect(created[0].modId).toBe('ext-demo');
        expect(typeof created[0].pageStore).toBe('function');
        // The module has no folium API: the env says which Folium the host speaks, as folium.host.folium.
        expect(created[0].folium).toEqual({ major: FOLIUM_HOST_VERSION.major, minor: FOLIUM_HOST_VERSION.minor });
        await expect(created[0].call('anything')).rejects.toThrow(/no main entry/);
        expect(info.mock.calls.some(([line]) => String(line).startsWith('[ExternalWebSources] ext-demo 1.2.3 registered'))).toBe(true);
    });

    it('keeps loading the other entries when one fails to load, is refused, clashes or throws', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const bundled = WEB_SOURCES[0].id;
        const good = fakeModule('ext-good');
        const later = fakeModule('ext-later');
        const ids = await load({
            'https://x.example/missing.mjs': undefined,
            'https://x.example/old.mjs': fakeModule('ext-old', { foliaWebSource: 0 }).module,
            'https://x.example/clash.mjs': fakeModule('ext-clash', { manifest: { id: 'ext-clash', name: 'X', version: '1', sources: [{ id: bundled, name: 'X' }] } }).module,
            'https://x.example/throws.mjs': fakeModule('ext-throws', { createSource: () => { throw new Error('boom'); } }).module,
            'https://x.example/good.mjs': good.module,
            'https://x.example/again.mjs': fakeModule('ext-good').module,
            'https://x.example/later.mjs': later.module,
        });
        expect(ids).toEqual(['ext-goodSrc', 'ext-laterSrc']);
        expect(getOnlineMusicProvider(bundled)).toBeNull();
        expect(getOnlineMusicProvider('ext-throwsSrc')).toBeNull();
        const lines = warn.mock.calls.map(([line]) => String(line));
        expect(lines).toHaveLength(5);
        lines.forEach((line) => { expect(line).toMatch(/^\[ExternalWebSources\] /); });
        // The failure itself is handed to the log, not only its message (AGENTS.md, logs).
        expect(warn.mock.calls.find(([line]) => String(line).includes('throws.mjs'))?.[1]).toBeInstanceOf(Error);
    });

    it('registers nothing of a module whose definitions the adapter refuses', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const two = fakeModule('ext-two', {
            manifest: { id: 'ext-two', name: 'X', version: '1', sources: [{ id: 'extTwoA', name: 'A' }, { id: 'extTwoB', name: 'B' }] },
            createSource: () => [
                { id: 'extTwoA', displayName: 'A', capabilities: {} },
                { id: 'notInManifest', displayName: 'B', capabilities: {} },
            ],
        });
        expect(await load({ 'https://x.example/two.mjs': two.module })).toEqual([]);
        expect(getOnlineMusicProvider('extTwoA')).toBeNull();
    });

    it('gives up on a module that does not arrive in time', async () => {
        vi.useFakeTimers();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const pending = loadExternalWebSources({
            entries: [{ module: 'https://x.example/slow.mjs', apiBase: '/slow' }],
            importModule: () => new Promise(() => {}),
            importTimeoutMs: 1000,
        });
        await vi.advanceTimersByTimeAsync(1000);
        expect(await pending).toEqual([]);
        expect(warn.mock.calls[0]?.[1]).toBeInstanceOf(Error);
    });
});

describe('startExternalWebSources', () => {
    it('holds the first screen and the session restore until the modules settle, at most the given time', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        let up = false;
        let restore = false;
        void startExternalWebSources(3000, {
            entries: [{ module: 'https://x.example/slow.mjs', apiBase: '/slow' }],
            importModule: () => new Promise(() => {}),
        }).then(() => { up = true; });
        void builtinSourcesSettled().then(() => { restore = true; });
        await vi.advanceTimersByTimeAsync(2999);
        expect(up).toBe(false);
        expect(restore).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(up).toBe(true);
        expect(restore).toBe(true);
    });
});
