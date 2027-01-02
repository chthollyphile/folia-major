// src/services/onlineMusic/web/externalWebSourceConfig.ts
// Which external web sources the deployer configured (docs/folium/web-sources.md): the list externalWebSources.ts
// loads. Two places, read together, Docker's first:
//   - `window.__FOLIA_RUNTIME_CONFIG__.webSources`: the Docker gateway writes it into /runtime-config.js
//     (deploy/docker/gateway/entrypoint.sh, FOLIA_EXTRA_SOURCES);
//   - `VITE_FOLIA_WEB_SOURCES`, a JSON array fixed at build time, for a static or Vercel deployment.
// Each entry is `{ module, apiBase }`. Nothing a person types in the interface reaches this list, on purpose: the
// module runs in the page with every right the page has (localStorage, the other platforms' sign-ins included),
// unlike a desktop mod in its sandbox, so only whoever deploys the page decides which modules it loads.

/** One external web source as configured: the module's address and the API address handed to it. */
export interface ExternalWebSourceEntry {
    /** The module's absolute http(s) URL, resolved against the page. */
    module: string;
    /** The address of the source's backend, handed to the module as `web.apiBase`, without a trailing slash. */
    apiBase: string;
}

/** Where an entry came from, for the logs. */
export type ExternalWebSourceOrigin = 'runtime' | 'build';

export interface ExternalWebSourceConfigInput {
    /** `window.__FOLIA_RUNTIME_CONFIG__.webSources` as it is (anything). */
    runtime: unknown;
    /** `VITE_FOLIA_WEB_SOURCES` as it is (a JSON array, or empty). */
    build: string | undefined;
    /** What a path-only `module` is resolved against (the page's address); none: only absolute URLs pass. */
    baseUrl?: string;
}

const isHttpUrl = (url: URL): boolean => url.protocol === 'http:' || url.protocol === 'https:';

/** `value` as a module address: an http(s) URL once resolved against `baseUrl`, or null. */
const moduleUrlOf = (value: string, baseUrl: string | undefined): string | null => {
    try {
        const url = baseUrl ? new URL(value, baseUrl) : new URL(value);
        return isHttpUrl(url) ? url.href : null;
    } catch {
        return null;
    }
};

/*
 * `value` as an API address: a path on the page's own origin (`/x`, not `//host`, which is another origin) or an
 * absolute http(s) URL, without the trailing slash the sources add themselves. Kept as written otherwise: a source
 * puts its request paths after it, as the bundled ones do with VITE_*_API_BASE.
 */
const apiBaseOf = (value: string): string | null => {
    const trimmed = value.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.replace(/\/+$/, '');
    try {
        return isHttpUrl(new URL(trimmed)) ? trimmed.replace(/\/+$/, '') : null;
    } catch {
        return null;
    }
};

/** One configured entry checked, or why it is refused. */
const entryOf = (value: unknown, baseUrl: string | undefined): ExternalWebSourceEntry | string => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'an entry must be an object { module, apiBase }';
    const { module, apiBase } = value as Record<string, unknown>;
    if (typeof module !== 'string' || !module.trim()) return 'module must be a non-empty string';
    if (typeof apiBase !== 'string') return 'apiBase must be a string';
    const moduleUrl = moduleUrlOf(module.trim(), baseUrl);
    if (!moduleUrl) return `module ${JSON.stringify(module)} is not an http(s) address`;
    const base = apiBaseOf(apiBase);
    if (base === null) return `apiBase ${JSON.stringify(apiBase)} is neither a path on this origin nor an http(s) address`;
    return { module: moduleUrl, apiBase: base };
};

/** The build-time list: an empty value is no list; anything but a JSON array is refused (logged). */
const parseBuildList = (value: string | undefined): unknown[] => {
    const text = value?.trim();
    if (!text) return [];
    try {
        const parsed: unknown = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed;
        console.warn('[ExternalWebSources] VITE_FOLIA_WEB_SOURCES is not a JSON array: ignored');
    } catch (error) {
        console.warn('[ExternalWebSources] VITE_FOLIA_WEB_SOURCES is not valid JSON: ignored', error);
    }
    return [];
};

/**
 * The configured entries, Docker's first, each checked on its own: a refused one is logged and left out, the
 * others stand. A module listed twice is loaded once (the first entry stands).
 */
export const readExternalWebSourceConfig = ({ runtime, build, baseUrl }: ExternalWebSourceConfigInput): ExternalWebSourceEntry[] => {
    const lists: Array<[ExternalWebSourceOrigin, unknown[]]> = [];
    if (Array.isArray(runtime)) lists.push(['runtime', runtime]);
    else if (runtime !== undefined && runtime !== null) console.warn('[ExternalWebSources] runtime-config webSources is not an array: ignored');
    lists.push(['build', parseBuildList(build)]);

    const entries: ExternalWebSourceEntry[] = [];
    for (const [origin, list] of lists) {
        list.forEach((value, index) => {
            const entry = entryOf(value, baseUrl);
            if (typeof entry === 'string') {
                console.warn(`[ExternalWebSources] ${origin} entry ${index} refused: ${entry}`);
                return;
            }
            if (entries.some((known) => known.module === entry.module)) {
                console.warn(`[ExternalWebSources] ${origin} entry ${index} lists ${entry.module} again: ignored`);
                return;
            }
            entries.push(entry);
        });
    }
    return entries;
};

/** The configured entries of this page: the runtime config and the build-time variable. */
export const readPageExternalWebSourceConfig = (): ExternalWebSourceEntry[] => readExternalWebSourceConfig({
    runtime: typeof window !== 'undefined' ? window.__FOLIA_RUNTIME_CONFIG__?.webSources : undefined,
    build: import.meta.env.MODE !== 'test' ? String(import.meta.env.VITE_FOLIA_WEB_SOURCES || '') : '',
    baseUrl: typeof location !== 'undefined' ? location.href : undefined,
});
