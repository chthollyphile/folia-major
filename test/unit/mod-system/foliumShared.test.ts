import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import shared from '../../../electron/modSystem/foliumShared.json';
import { FOLIUM_VERSION } from '@/mods/folium/contract';
import { FOLIUM_KINDS } from '@/mods/folium/kinds';
import { FOLIUM_SOURCE_CAPABILITY_VERSIONS } from '@/mods/folium/sources/capabilities';

// test/unit/mod-system/foliumShared.test.ts
// The Folium version, the permission names and the IPC channel names are
// written once, in electron/modSystem/foliumShared.json, and read from there by
// the main process and by the window side. Two files cannot read it and keep a
// copy: the contract (it imports nothing, so the docs and the editor type file
// can be made from it alone) and the preload script (it runs sandboxed, where
// `require` reaches no file of the app). These tests hold the two copies to
// the source.

const root = path.resolve(__dirname, '../../..');

describe('the copies of what foliumShared.json holds', () => {
    it('the contract states the same Folium version', () => {
        expect({ major: FOLIUM_VERSION.major, minor: FOLIUM_VERSION.minor }).toEqual(shared.version);
    });

    // Folium 2.0: the window's capability table (folium.sources.supports) and the main process's (sources[].requires).
    it('the sources contract implements the same capability versions', () => {
        expect(FOLIUM_SOURCE_CAPABILITY_VERSIONS).toEqual(shared.sourceCapabilities);
    });

    // Each preload method of the mods bridge, with the key of the channel it must use. Comparing
    // only the sets of names would let two methods swap channels (restoreFile and releaseFile) and
    // still pass, while every call went to the other handler.
    const CHANNEL_KEY_OF_METHOD: Record<string, keyof typeof shared.channels> = {
        listMods: 'list',
        setModEnabled: 'setEnabled',
        reloadMods: 'reload',
        invokeModRpc: 'rpc',
        invokeModStorage: 'storage',
        invokeModSecrets: 'secrets',
        invokeModNetFetch: 'netFetch',
        invokeModPickFile: 'pickFile',
        invokeModRestoreFile: 'restoreFile',
        invokeModReleaseFile: 'releaseFile',
        cancelExport: 'exportCancel',
        pushRuntimeSnapshot: 'pushRuntimeSnapshot',
        getFfmpegStatus: 'ffmpegStatus',
        openModsDirectory: 'openDirectory',
        installModFromZip: 'installZip',
        installModFromPickedZip: 'installZipPicked',
        setCommunityMods: 'setCommunity',
        getModStorageUsage: 'storageUsage',
        clearModCache: 'clearCache',
        getModCallStats: 'callStats',
        reportModsStartSettled: 'startSettled',
        reportModsStartAlive: 'startAlive',
        getSourceStates: 'sourceStates',
        setSourceState: 'setSourceState',
        answerSourcesOnboarding: 'answerSourcesOnboarding',
        describeSourceData: 'sourceData',
        getSourceStorageUsage: 'sourceUsage',
        clearSourceData: 'clearSourceData',
        confirmModOverride: 'confirmOverride',
        assignSourceClaim: 'assignSourceClaim',
        reportSourcesRegistered: 'sourcesRegistered',
        uninstallMod: 'uninstall',
        allowExpiredModRange: 'allowExpiredRange',
        revokeExpiredModRange: 'revokeExpiredRange',
        getMarketCatalog: 'marketCatalog',
        getMarketReadme: 'marketReadme',
        installFromMarket: 'marketInstall',
        onMarketProgress: 'fMarketProgress',
        onModsStateChanged: 'fStateChanged',
        onExportProgress: 'fExportProgress',
        onModLog: 'fLog',
        onModRpcMessage: 'fRpcMessage',
        onModSecretChanged: 'fSecretChanged',
        onSourceStatesChanged: 'fSourceStatesChanged',
        onCommunityModsChanged: 'fCommunityChanged',
        onSourcesStopping: 'fSourcesStopping',
    };

    // The preload script runs here with a stand-in for `electron`: what it hands to exposeInMainWorld is the bridge
    // the page gets, and every ipcRenderer call is noted with its channel.
    const runPreload = () => {
        const channels: string[] = [];
        const ipcRenderer = new Proxy({}, {
            get: () => (channel: unknown) => {
                if (typeof channel === 'string') channels.push(channel);
                return Promise.resolve(undefined);
            },
        });
        // Whatever else the script asks of electron or of the process: callable, and every member is the same again.
        const anything: unknown = new Proxy(() => undefined, { get: (_target, key) => (key === 'then' ? undefined : anything), apply: () => anything });
        const exposed: Record<string, unknown> = {};
        const electron = {
            contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api; } },
            ipcRenderer,
            webFrame: anything,
            webUtils: anything,
        };
        const preload = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
        new Function('require', 'process', preload)(
            (id: string) => {
                if (id !== 'electron') throw new Error(`the sandboxed preload cannot require ${id}`);
                return electron;
            },
            { platform: 'linux', env: {}, pid: 1 },
        );
        channels.length = 0;
        /** The channels one call of `method` uses. */
        const channelsOf = (method: (...args: unknown[]) => unknown): string[] => {
            channels.length = 0;
            try {
                void Promise.resolve(method(() => undefined)).catch(() => undefined);
            } catch {
                // A method that needs real arguments stops after (or before) its ipc call; what it reached is noted.
            }
            return [...new Set(channels)];
        };
        return { bridge: exposed.electron as Record<string, unknown>, channelsOf };
    };

    it('each preload method of the mods bridge uses the channel of its own key, and every channel has its method', () => {
        const { bridge, channelsOf } = runPreload();
        const mods = bridge.mods as Record<string, (...args: unknown[]) => unknown>;
        expect(Object.keys(mods)).toEqual(Object.keys(CHANNEL_KEY_OF_METHOD));
        for (const [name, method] of Object.entries(mods)) {
            expect(channelsOf(method), name).toEqual([shared.channels[CHANNEL_KEY_OF_METHOD[name]]]);
        }
        expect(Object.values(CHANNEL_KEY_OF_METHOD).sort()).toEqual(Object.keys(shared.channels).sort());
    });

    it('nothing outside the mods bridge uses a mods channel', () => {
        const { bridge, channelsOf } = runPreload();
        const visit = (value: unknown, where: string) => {
            if (typeof value === 'function') {
                expect(channelsOf(value as (...args: unknown[]) => unknown).filter(channel => channel.startsWith('folia-mods:')), where).toEqual([]);
            } else if (value && typeof value === 'object') {
                for (const [key, member] of Object.entries(value)) visit(member, `${where}.${key}`);
            }
        };
        for (const [key, member] of Object.entries(bridge)) {
            if (key !== 'mods') visit(member, key);
        }
    });
});

describe('the permissions in foliumShared.json', () => {
    // Each permission lists the members it unlocks: `folium.*` on the client, `api.*` in the main entry.
    it('each name the members they guard, and no member is guarded twice', () => {
        const guarded = Object.entries(shared.permissions).flatMap(([id, permission]) => {
            expect(permission.guards.length, id).toBeGreaterThan(0);
            return permission.guards;
        });
        guarded.forEach((member) => expect(member).toMatch(/^(folium|api)\.[A-Za-z]+(\.[A-Za-z]+)*$/));
        expect(new Set(guarded).size).toBe(guarded.length);
    });

    // The registries' gate and `folium:check` read a registry's permission from the kinds table; the
    // guards lists say it again, for the docs and the rest of the check. The two must agree.
    it('guard a registry exactly when the kinds table gives it that permission', () => {
        const fromGuards = Object.entries(shared.permissions).flatMap(([id, permission]) => permission.guards
            .filter((member) => member.startsWith('folium.registries.'))
            .map((member) => `${member.slice('folium.registries.'.length)}:${id}`));
        const fromKinds = Object.entries(FOLIUM_KINDS)
            .filter(([, kind]) => kind.permission !== null)
            .map(([name, kind]) => `${name}:${kind.permission}`);
        expect(fromGuards.sort()).toEqual(fromKinds.sort());
    });
});
