import type { FoliumSourceDef } from '../../../mods/folium/sources/contract';
import { getOnlineMusicProvider } from '../providerRegistry';
import { addSourcesSettledWait } from '../sourceReadiness';
import { readPageExternalWebSourceConfig, type ExternalWebSourceEntry } from './externalWebSourceConfig';
import { registerFoliumWebSource, type WebSourceEnv, type WebSourceManifest } from './foliumWebSource';
import { WEB_SOURCES } from './index';

// src/services/onlineMusic/web/externalWebSources.ts
// The web build's external web sources (docs/folium/web-sources.md): platforms this build does not carry, whose
// code the deployer serves as an ES module next to the backend they deployed. Where there is no mod bridge (the web
// build, Docker), bootstrap.tsx starts the load after registerWebSources(): each configured module
// (externalWebSourceConfig.ts) is imported, checked, and registered through the same helper as the bundled
// sources (registerFoliumWebSource), its `createSource` handed the env a bundled web/<id>.ts hands its core, plus
// `web.apiBase` from the configuration.
//
// What is refused (logged, the other entries still load, the start goes on):
//   - an export that is not interface version 1, a manifest that is not one, no createSource;
//   - a mod id or source id of a source this build carries (`virtual:folia-web-sources`), or one an earlier entry
//     took: the module would replace a bundled source in place, which only a change of the build may do;
//   - a module that does not arrive within IMPORT_TIMEOUT_MS.
// The sources register in the order of the configuration, once every import has settled, so the lists show them in
// the same order on every load.
//
// No interface lets a person add an address here, on purpose: see externalWebSourceConfig.ts.

/** The interface version a module declares as `foliaWebSource`. */
export const EXTERNAL_WEB_SOURCE_VERSION = 1;

/** What a module's `createSource` is handed: a bundled web source's env, plus the configured backend address. */
export type ExternalWebSourceEnv = WebSourceEnv & { web: { apiBase: string } };

/** An external web source module, interface version 1, as it was checked. */
export interface ExternalWebSourceModule {
    foliaWebSource: typeof EXTERNAL_WEB_SOURCE_VERSION;
    manifest: WebSourceManifest;
    locales: Record<string, Record<string, unknown>>;
    createSource(env: ExternalWebSourceEnv): FoliumSourceDef | FoliumSourceDef[];
    proxiedCoverHosts?: readonly string[];
}

/** How long one module may take to arrive; a later one is not registered. */
export const IMPORT_TIMEOUT_MS = 15_000;

// The id patterns of a source mod's manifest (electron/modSystem/manifest.cjs): the same mod.json on both sides.
const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);

/** The manifest's own fields checked; why not, else null. */
const manifestProblem = (manifest: unknown): string | null => {
    if (!isRecord(manifest)) return 'manifest is not an object';
    if (typeof manifest.id !== 'string' || !MOD_ID_PATTERN.test(manifest.id)) return `manifest.id must match ${MOD_ID_PATTERN}`;
    if (typeof manifest.name !== 'string' || !manifest.name) return 'manifest.name must be a non-empty string';
    if (typeof manifest.version !== 'string' || !manifest.version) return 'manifest.version must be a non-empty string';
    if (!Array.isArray(manifest.sources) || manifest.sources.length === 0) return 'manifest.sources must list at least one source';
    for (const [index, source] of manifest.sources.entries()) {
        const where = `manifest.sources[${index}]`;
        if (!isRecord(source)) return `${where} is not an object`;
        if (typeof source.id !== 'string' || !SOURCE_ID_PATTERN.test(source.id)) return `${where}.id must match ${SOURCE_ID_PATTERN}`;
        if (typeof source.name !== 'string' && !isRecord(source.name)) return `${where}.name must be a string or an object by language`;
        if (source.requires !== undefined && !isStringList(source.requires)) return `${where}.requires must be a list of strings`;
        if (source.keepForMatching !== undefined && typeof source.keepForMatching !== 'boolean') return `${where}.keepForMatching must be a boolean`;
    }
    const ids = manifest.sources.map((source) => (source as { id: string }).id);
    if (new Set(ids).size !== ids.length) return 'manifest.sources lists a source id twice';
    return null;
};

/**
 * `value` (an imported module namespace) checked as an external web source module, or why it is refused. `taken`
 * holds the ids no module may use: the bundled sources' and the ones earlier entries registered.
 */
export const checkExternalWebSourceModule = (value: unknown, taken: ReadonlySet<string>): ExternalWebSourceModule | string => {
    if (typeof value !== 'object' || value === null) return 'not a module';
    const module = value as Record<string, unknown>;
    if (module.foliaWebSource !== EXTERNAL_WEB_SOURCE_VERSION) {
        return `foliaWebSource must be ${EXTERNAL_WEB_SOURCE_VERSION} (got ${String(module.foliaWebSource)})`;
    }
    const problem = manifestProblem(module.manifest);
    if (problem) return problem;
    if (!isRecord(module.locales) || !Object.values(module.locales).every(isRecord)) return 'locales must be an object of objects by language';
    if (typeof module.createSource !== 'function') return 'createSource is not a function';
    if (module.proxiedCoverHosts !== undefined && !isStringList(module.proxiedCoverHosts)) return 'proxiedCoverHosts must be a list of host names';
    const manifest = module.manifest as WebSourceManifest;
    const clash = [manifest.id, ...manifest.sources.map((source) => source.id)].find((id) => taken.has(id) || Boolean(getOnlineMusicProvider(id)));
    if (clash) return `the id "${clash}" is one of a source this page has already`;
    return module as unknown as ExternalWebSourceModule;
};

const withTimeout = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error(`${what} did not arrive within ${ms} ms`)); }, ms);
    });
    return Promise.race([promise, late]).finally(() => { clearTimeout(timer); });
};

// The URL is the deployer's, not a file of this build: Vite must leave it as it is.
const importByUrl = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);

export interface ExternalWebSourceLoadOptions {
    /** The configured entries; default: this page's (externalWebSourceConfig.ts). */
    entries?: readonly ExternalWebSourceEntry[];
    /** How a module is fetched; default: a dynamic `import()` of its URL. */
    importModule?: (url: string) => Promise<unknown>;
    importTimeoutMs?: number;
}

/** Imports and registers the configured external web sources; resolves with the host ids registered. Never rejects. */
export const loadExternalWebSources = async ({
    entries = readPageExternalWebSourceConfig(),
    importModule = importByUrl,
    importTimeoutMs = IMPORT_TIMEOUT_MS,
}: ExternalWebSourceLoadOptions = {}): Promise<string[]> => {
    if (entries.length === 0) return [];
    const imported = await Promise.allSettled(entries.map((entry) => withTimeout(
        Promise.resolve().then(() => importModule(entry.module)),
        importTimeoutMs,
        entry.module,
    )));
    const taken = new Set<string>(WEB_SOURCES.map((source) => source.id));
    const registered: string[] = [];
    entries.forEach((entry, index) => {
        const result = imported[index];
        if (result.status === 'rejected') {
            console.warn(`[ExternalWebSources] ${entry.module} could not be loaded`, result.reason);
            return;
        }
        const module = checkExternalWebSourceModule(result.value, taken);
        if (typeof module === 'string') {
            console.warn(`[ExternalWebSources] ${entry.module} refused: ${module}`);
            return;
        }
        const { manifest, locales, proxiedCoverHosts } = module;
        // Its ids are taken even if it fails below: a later entry must not take them over half-registered.
        taken.add(manifest.id);
        manifest.sources.forEach((source) => taken.add(source.id));
        try {
            const ids = registerFoliumWebSource({
                package: { manifest, locales },
                create: (env) => module.createSource({ ...env, web: { apiBase: entry.apiBase } }),
                proxiedCoverHosts,
            });
            registered.push(...ids);
            console.info(`[ExternalWebSources] ${manifest.id} ${manifest.version} registered (${ids.join(', ')}) from ${entry.module}`);
        } catch (error) {
            console.warn(`[ExternalWebSources] ${manifest.id} from ${entry.module} could not be registered`, error);
        }
    });
    return registered;
};

/* `promise`, or the end of `ms`, whichever comes first. Never rejects. */
const within = (promise: Promise<unknown>, ms: number): Promise<void> => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void promise.then(() => undefined, () => undefined).then(() => {
        clearTimeout(timer);
        resolve();
    });
});

/**
 * Starts the load for bootstrap.tsx. Resolves when the first screen may be drawn: every module settled, or
 * `firstScreenWaitMs` ran out. The session restore waits as long (sourceReadiness.builtinSourcesSettled); a source
 * that arrives later is in the lists from then on, as a source mod that starts late is on the desktop.
 */
export const startExternalWebSources = (firstScreenWaitMs: number, options: ExternalWebSourceLoadOptions = {}): Promise<void> => {
    const loaded = within(loadExternalWebSources(options), firstScreenWaitMs);
    addSourcesSettledWait(loaded);
    return loaded;
};
