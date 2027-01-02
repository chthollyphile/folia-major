// electron/modSystem/market.cjs
// The mod market inside the app: reads the catalog the folium-compound site publishes (catalog.json), the
// README files it copies next to it, and installs or updates a mod from it. Everything it fetches comes from
// the market's own origin, except an Awesome-Folia release (below); the window only ever names a mod id, never
// a URL or a path. A downloaded package is checked against the catalog (size, SHA-256) and then handed to the
// zip installer with what the catalog says it is: the installer refuses it unless its signature, made with a
// key this app trusts for that channel, covers exactly those files (zipInstall.cjs `expect`). So the catalog is
// a list, not a trust root.
//
// An Awesome-Folia source mod may offer its author's latest GitHub Release asset (catalog `download`, synced by
// folium-compound into awesome-releases.json). Those files are not signed by Folium: they are read from
// github.com (the address must be a release download of the repository the entry links to), or, when GitHub cannot
// be reached, through the public GitHub proxies (releaseRoutes below), checked against the catalog's size and SHA-256,
// and installed as an unsigned mod of that id and version, which, like any unsigned mod, needs the community mods
// switch and the user's confirmation before it runs.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const shared = require('./foliumShared.json');
const { INSTALL_LIMITS } = require('./zipInstall.cjs');
const { GITHUB_PROXY_PREFIXES, githubProxyUrls } = require('../githubProxies.cjs');

const CATALOG_FORMAT = 'folium-market-catalog';
const AWESOME_KINDS = new Set(['source', 'plugin', 'app', 'tool', 'other']);
const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

// The site answers with max-age=300; the catalog is read again after this unless asked to.
const CATALOG_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15 * 1000;
const DOWNLOAD_TIMEOUT_MS = 3 * 60 * 1000;
// A release route with another one after it gives up sooner: no answer in FETCH_TIMEOUT_MS, or no bytes for this long.
const RELEASE_STALL_TIMEOUT_MS = 30 * 1000;
// ...or not done within this long at all. A total rather than a lowest speed: the catalog pins the size, so it is
// one number to reason about, and it also ends a route that trickles a few bytes now and then (which a speed
// measured over a window would have to be tuned for). A route that has not brought a mod package in a minute is
// slower than the next one is likely to be, and the last route still has the whole DOWNLOAD_TIMEOUT_MS.
const RELEASE_ROUTE_TIMEOUT_MS = 60 * 1000;
const CATALOG_MAX_BYTES = 8 * 1024 * 1024;
const README_MAX_BYTES = 256 * 1024;
const TEXT_LIMITS = { name: 120, author: 120, description: 2000, reason: 500, short: 200 };

/*
 * The market origin: the folium-compound site of foliumShared.json. A development build may point it at a
 * local copy of the site (`FOLIA_MOD_MARKET_ORIGIN=http://localhost:4173`); a packaged app never reads that.
 */
const resolveMarketOrigin = ({ isPackaged, env = process.env }) => {
    const fallback = shared.market.origin;
    const asked = !isPackaged && typeof env.FOLIA_MOD_MARKET_ORIGIN === 'string' ? env.FOLIA_MOD_MARKET_ORIGIN.trim() : '';
    if (!asked) return fallback;
    try {
        const url = new URL(asked);
        return (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : fallback;
    } catch {
        return fallback;
    }
};

/*
 * The public GitHub proxies an Awesome-Folia release is read through when GitHub itself cannot be: the shared list
 * (githubProxies.cjs). A development build may name its own, comma separated
 * (`FOLIA_MOD_MARKET_RELEASE_PROXIES=http://localhost:4173/proxy/`), to try the fallback against a local copy of the
 * site; a packaged app never reads that. Each must end in `/`: the GitHub URL is put right after it.
 */
const resolveReleaseProxies = ({ isPackaged, env = process.env }) => {
    const asked = !isPackaged && typeof env.FOLIA_MOD_MARKET_RELEASE_PROXIES === 'string' ? env.FOLIA_MOD_MARKET_RELEASE_PROXIES.trim() : '';
    if (!asked) return GITHUB_PROXY_PREFIXES;
    const prefixes = asked.split(',').map((prefix) => prefix.trim()).filter((prefix) => {
        try {
            const url = new URL(prefix);
            return (url.protocol === 'https:' || url.protocol === 'http:') && prefix.endsWith('/');
        } catch {
            return false;
        }
    });
    return prefixes.length > 0 ? Object.freeze(prefixes) : GITHUB_PROXY_PREFIXES;
};

const text = (value, limit) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null);
const plainText = (value, limit) => {
    if (typeof value !== 'string') return null;
    const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    return cleaned ? cleaned.slice(0, limit) : null;
};
const stringList = (value, limit = 64) => (Array.isArray(value)
    ? value.filter((item) => typeof item === 'string' && item.length > 0 && item.length <= TEXT_LIMITS.short).slice(0, limit)
    : []);

// An https link without credentials, or null.
const httpsLink = (value) => {
    if (typeof value !== 'string' || value.length > 512) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch {
        return null;
    }
};

// A path the site serves under `prefix`, resolved against its origin; anything else is null.
const marketLink = (value, origin, prefix) => {
    if (typeof value !== 'string' || value.length > 512) return null;
    try {
        const url = new URL(value, origin);
        return url.origin === origin && url.pathname.startsWith(prefix) && !url.pathname.includes('..') ? url.href : null;
    } catch {
        return null;
    }
};

/*
 * Where a source repository takes its issues, for the forges that have one place for them; null otherwise.
 * `https://github.com/me/mod(.git)` gives `https://github.com/me/mod/issues`.
 */
const ISSUE_PATHS = { 'github.com': '/issues', 'codeberg.org': '/issues', 'gitlab.com': '/-/issues' };
const issuesUrlOf = (repository) => {
    const link = httpsLink(repository);
    if (!link) return null;
    const url = new URL(link);
    const suffix = ISSUE_PATHS[url.hostname.toLowerCase()];
    const parts = url.pathname.split('/').filter(Boolean);
    if (!suffix || parts.length < 2) return null;
    return `${url.origin}/${parts[0]}/${parts[1].replace(/\.git$/i, '')}${suffix}`;
};

// Where to take a mod's problems by its manifest (Folium 2.1 `bugs`, `repository`); the window adds the catalog.
const feedbackUrlOf = (manifest) => (
    httpsLink(manifest?.bugs) ?? issuesUrlOf(manifest?.repository) ?? httpsLink(manifest?.repository) ?? null
);

// `owner/repo` of a https://github.com/<owner>/<repo>(.git)(/) link, nothing deeper; null otherwise.
const githubRepositoryOf = (value) => {
    const link = httpsLink(value);
    if (!link) return null;
    const url = new URL(link);
    if (url.hostname.toLowerCase() !== 'github.com' || url.search || url.hash) return null;
    const parts = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
    if (parts.length !== 2) return null;
    const [owner, repo] = [parts[0], parts[1].replace(/\.git$/i, '')];
    return GITHUB_LOGIN_PATTERN.test(owner) && GITHUB_REPO_PATTERN.test(repo) && repo !== '.' && repo !== '..' ? `${owner}/${repo}` : null;
};

/*
 * An awesome entry's GitHub Release asset, or null: a release download of the repository the entry links to
 * (https://github.com/<owner>/<repo>/releases/download/<tag>/<id>-<version>.zip), with its size and SHA-256.
 */
const normalizeAwesomeDownload = (download, id, repositoryUrl) => {
    if (!download || typeof download !== 'object') return null;
    const repository = githubRepositoryOf(repositoryUrl);
    const link = httpsLink(download.url);
    const version = typeof download.version === 'string' && VERSION_PATTERN.test(download.version) ? download.version : null;
    const sha256 = typeof download.sha256 === 'string' && SHA256_PATTERN.test(download.sha256) ? download.sha256 : null;
    const size = Number(download.size);
    if (!repository || !link || !version || !sha256 || !Number.isInteger(size) || size <= 0 || size > INSTALL_LIMITS.maxArchiveBytes) return null;
    const url = new URL(link);
    const fileName = `${id}-${version}.zip`;
    const prefix = `/${repository.toLowerCase()}/releases/download/`;
    const pathname = url.pathname.toLowerCase();
    if (url.origin !== 'https://github.com' || url.search || url.hash || !pathname.startsWith(prefix)) return null;
    // <tag>/<file>: one path segment for the tag, then the agreed file name.
    const rest = url.pathname.slice(prefix.length).split('/');
    let tagSegment;
    let fileSegment;
    try {
        [tagSegment, fileSegment] = rest.map((part) => decodeURIComponent(part));
    } catch {
        return null; // a malformed escape: this entry only, not the whole catalog
    }
    if (rest.length !== 2 || !tagSegment || fileSegment !== fileName) return null;
    const tag = text(download.tag, TEXT_LIMITS.short) ?? tagSegment;
    return {
        url: url.href,
        sha256,
        size,
        version,
        tag,
        publishedAt: text(download.publishedAt, 40),
        releasePage: `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`,
    };
};

// An owner as the catalog lists it: a name, or `{ login, url }`.
const ownerOf = (value) => {
    if (typeof value === 'string') return text(value, TEXT_LIMITS.short) ? { login: value.trim(), url: null } : null;
    if (value && typeof value === 'object' && text(value.login, TEXT_LIMITS.short)) {
        return { login: value.login.trim(), url: httpsLink(value.url) };
    }
    return null;
};

/* One mod of the catalog, or null when it cannot be offered (no id, no version, no package to check). */
const normalizeModEntry = (entry, origin) => {
    if (!entry || typeof entry !== 'object') return null;
    const id = typeof entry.id === 'string' && MOD_ID_PATTERN.test(entry.id) ? entry.id : null;
    const version = typeof entry.version === 'string' && VERSION_PATTERN.test(entry.version) ? entry.version : null;
    const downloadUrl = marketLink(entry.download?.url, origin, '/downloads/');
    const sha256 = typeof entry.download?.sha256 === 'string' && SHA256_PATTERN.test(entry.download.sha256) ? entry.download.sha256 : null;
    const digest = typeof entry.digest === 'string' && DIGEST_PATTERN.test(entry.digest) ? entry.digest : null;
    if (!id || !version || !downloadUrl || !sha256 || !digest) return null;
    const size = Number(entry.download?.size);
    const previewUrl = marketLink(entry.preview?.url, origin, '/previews/');
    const source = httpsLink(entry.source);
    const sourceCommit = typeof entry.sourceCommit === 'string' && /^[0-9a-f]{40}$/i.test(entry.sourceCommit)
        ? entry.sourceCommit.toLowerCase() : null;
    const repository = httpsLink(entry.repository) ?? source;
    return {
        id,
        name: text(entry.name, TEXT_LIMITS.name) ?? id,
        version,
        author: text(entry.author, TEXT_LIMITS.author),
        description: text(entry.description, TEXT_LIMITS.description),
        origin: entry.origin === 'official' ? 'official' : 'community',
        channel: entry.channel === 'beta' ? 'beta' : 'release',
        kind: entry.kind === 'source' ? 'source' : 'standard',
        category: text(entry.category, 40),
        tags: stringList(entry.tags, 24),
        permissions: stringList(entry.permissions),
        experimental: stringList(entry.experimental),
        embedOrigins: stringList(entry.embedOrigins),
        depends: stringList(entry.depends),
        folia: text(entry.folia, 80),
        hasMain: entry.hasMain === true,
        owners: (Array.isArray(entry.owners) ? entry.owners : []).map(ownerOf).filter(Boolean).slice(0, 16),
        source,
        sourceCommit,
        repository,
        bugs: httpsLink(entry.bugs) ?? issuesUrlOf(repository),
        readmeUrl: marketLink(entry.readme, origin, '/readmes/'),
        keyLabel: text(entry.keyLabel, TEXT_LIMITS.short),
        keyId: text(entry.keyId, TEXT_LIMITS.short),
        signedAt: text(entry.signedAt, 40),
        addedAt: text(entry.addedAt, 40),
        updatedAt: text(entry.updatedAt, 40) ?? text(entry.signedAt, 40),
        digest,
        download: { url: downloadUrl, sha256, size: Number.isFinite(size) && size > 0 ? size : null },
        preview: previewUrl ? {
            url: previewUrl,
            width: Number(entry.preview.width) || null,
            height: Number(entry.preview.height) || null,
        } : null,
        page: `${origin}/#mod-${id}`,
    };
};

/* One Awesome-Folia entry: a work kept elsewhere, offered as a link only. */
const normalizeAwesomeEntry = (entry) => {
    if (!entry || typeof entry !== 'object') return null;
    const id = typeof entry.id === 'string' && MOD_ID_PATTERN.test(entry.id) ? entry.id : null;
    const url = httpsLink(entry.url);
    if (!id || !url) return null;
    return {
        id,
        name: text(entry.name, TEXT_LIMITS.name) ?? id,
        kind: AWESOME_KINDS.has(entry.kind) ? entry.kind : 'other',
        category: text(entry.category, 40),
        description: text(entry.description, TEXT_LIMITS.description),
        url,
        homepage: httpsLink(entry.homepage),
        bugs: httpsLink(entry.bugs) ?? issuesUrlOf(url),
        owners: (Array.isArray(entry.owners) ? entry.owners : []).map(ownerOf).filter(Boolean).slice(0, 16),
        tags: stringList(entry.tags, 24),
        addedAt: text(entry.addedAt, 40),
        updatedAt: text(entry.updatedAt, 40) ?? text(entry.addedAt, 40),
        // Only source mods may be offered this way (folium-compound's rule); anything else stays a link.
        download: entry.kind === 'source' ? normalizeAwesomeDownload(entry.download, id, url) : null,
    };
};

const normalizeCategory = (entry) => {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(entry.id)) return null;
    const label = entry.label && typeof entry.label === 'object' ? entry.label : {};
    return {
        id: entry.id,
        label: {
            'zh-CN': text(label['zh-CN'] ?? label.zh, 40) ?? entry.id,
            en: text(label.en, 40) ?? entry.id,
        },
    };
};

/* One delisted mod of the catalog (`{ id, reason }`), or null when its id is missing or invalid. */
const normalizeDelistedEntry = (entry) => {
    if (!entry || typeof entry !== 'object') return null;
    const id = typeof entry.id === 'string' && MOD_ID_PATTERN.test(entry.id) ? entry.id : null;
    if (!id) return null;
    return {
        id,
        reason: plainText(entry.reason, TEXT_LIMITS.reason),
    };
};

/* A catalog as the window gets it (format version 2 or 3; 3 adds categories, tags, README links, awesome and delisted). */
const normalizeCatalog = (raw, origin) => {
    if (!raw || typeof raw !== 'object' || raw.format !== CATALOG_FORMAT || !Array.isArray(raw.mods)) return null;
    const delistedSeen = new Set();
    const delisted = (Array.isArray(raw.delisted) ? raw.delisted : []).map(normalizeDelistedEntry).filter((entry) => {
        if (!entry || delistedSeen.has(entry.id)) return false;
        delistedSeen.add(entry.id);
        return true;
    });
    const seen = new Set();
    const mods = raw.mods.map((entry) => normalizeModEntry(entry, origin)).filter((entry) => {
        if (!entry || seen.has(entry.id) || delistedSeen.has(entry.id)) return false;
        seen.add(entry.id);
        return true;
    });
    const awesomeSeen = new Set();
    const awesome = (Array.isArray(raw.awesome) ? raw.awesome : []).map(normalizeAwesomeEntry).filter((entry) => {
        if (!entry || awesomeSeen.has(entry.id) || delistedSeen.has(entry.id)) return false;
        awesomeSeen.add(entry.id);
        return true;
    });
    return {
        version: Number(raw.version) || null,
        commit: text(raw.commit, 64),
        origin,
        categories: (Array.isArray(raw.categories) ? raw.categories : []).map(normalizeCategory).filter(Boolean),
        mods,
        awesome,
        delisted,
    };
};

const sha256Of = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/*
 * Where an Awesome-Folia release asset is read from, in order: GitHub itself (it redirects to its file host), then the
 * same address through each public GitHub proxy of `proxies`. `via` names the route for the log.
 *
 * A proxy is someone else's server, and that is safe here only because the catalog pins the file: whichever route the
 * bytes came by, they are held to the catalog's size and SHA-256 and dropped when they differ, and the next route is
 * tried. A proxy can make the download fail; it can never get another package installed.
 */
const releaseRoutes = (githubUrl, proxies) => [
    { url: githubUrl, via: 'github' },
    ...githubProxyUrls(githubUrl, proxies).map((url, index) => ({ url, via: new URL(proxies[index]).host })),
];

/*
 * `fetchImpl(url, init)` is Electron's net.fetch (the app's network stack: system proxy, certificates);
 * `installModFromZip(path, { expect })` the zip installer's; `cacheDir` where the catalog, README files and
 * downloads are kept (userData/mod-market); `onProgress` hears one install's progress; `releaseProxies` the GitHub
 * proxies an Awesome-Folia release falls back to (resolveReleaseProxies).
 */
const createModMarket = ({ origin, cacheDir, fetchImpl, installModFromZip, onProgress = () => {}, releaseProxies = GITHUB_PROXY_PREFIXES }) => {
    let memory = null; // { raw, catalog, etag, fetchedAt }
    let catalogLoad = null;
    let installQueue = Promise.resolve();

    const catalogFile = () => path.join(cacheDir, 'catalog.json');

    const writeAtomic = (file, data) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temporary = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, data);
        fs.renameSync(temporary, file);
    };

    const readCached = () => {
        if (memory) return memory;
        try {
            const stored = JSON.parse(fs.readFileSync(catalogFile(), 'utf8'));
            if (stored?.origin !== origin) return null;
            const catalog = normalizeCatalog(stored.raw, origin);
            if (!catalog) return null;
            memory = { raw: stored.raw, catalog, etag: typeof stored.etag === 'string' ? stored.etag : null, fetchedAt: Number(stored.fetchedAt) || 0 };
            return memory;
        } catch {
            return null;
        }
    };

    // Reads a response body up to `maxBytes`, telling `onBytes` how far it got.
    const readBody = async (response, maxBytes, onBytes = null) => {
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > maxBytes) throw new Error('market-too-large');
        if (!response.body || typeof response.body.getReader !== 'function') {
            const buffer = Buffer.from(await response.arrayBuffer());
            if (buffer.length > maxBytes) throw new Error('market-too-large');
            return buffer;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > maxBytes) {
                reader.cancel().catch(() => undefined);
                throw new Error('market-too-large');
            }
            chunks.push(Buffer.from(value));
            if (onBytes) onBytes(received, Number.isFinite(declared) ? declared : null);
        }
        return Buffer.concat(chunks);
    };

    // The catalog and README files: the market's own, never redirected.
    const request = async (url, { headers = {} } = {}) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
            return { response: await fetchImpl(url, { headers, signal: controller.signal, cache: 'no-store', redirect: 'error' }), timer };
        } catch (error) {
            clearTimeout(timer);
            throw new Error(controller.signal.aborted ? 'market-timeout' : `market-offline:${error?.message ?? error}`, { cause: error });
        }
    };

    /*
     * One download of a package. The market's own packages are never redirected; a GitHub release download is (to
     * GitHub's file host), and so may a proxy's: the bytes are checked against the catalog wherever they came from.
     * `quick` (a release route with another after it): no answer within FETCH_TIMEOUT_MS,
     * no bytes for RELEASE_STALL_TIMEOUT_MS, or not done within RELEASE_ROUTE_TIMEOUT_MS gives up, so a GitHub that
     * does not answer, or answers slowly, costs seconds to a minute, not the whole DOWNLOAD_TIMEOUT_MS, before the
     * next route.
     */
    const downloadPackage = async (url, { redirect, quick, onBytes }) => {
        const controller = new AbortController();
        const overall = setTimeout(() => controller.abort(), quick ? RELEASE_ROUTE_TIMEOUT_MS : DOWNLOAD_TIMEOUT_MS);
        let watchdog = null;
        const watch = (ms) => {
            if (!quick) return;
            clearTimeout(watchdog);
            watchdog = setTimeout(() => controller.abort(), ms);
        };
        watch(FETCH_TIMEOUT_MS);
        try {
            let response;
            try {
                response = await fetchImpl(url, { headers: {}, signal: controller.signal, cache: 'no-store', redirect });
            } catch (error) {
                throw new Error(controller.signal.aborted ? 'market-timeout' : `market-offline:${error?.message ?? error}`, { cause: error });
            }
            if (!response.ok) throw new Error(`market-http:${response.status}`);
            watch(RELEASE_STALL_TIMEOUT_MS);
            try {
                return await readBody(response, INSTALL_LIMITS.maxArchiveBytes, (received, total) => {
                    watch(RELEASE_STALL_TIMEOUT_MS);
                    onBytes(received, total);
                });
            } catch (error) {
                if (controller.signal.aborted) throw new Error('market-timeout', { cause: error });
                throw error;
            }
        } finally {
            clearTimeout(overall);
            clearTimeout(watchdog);
        }
    };

    const fetchCatalog = async () => {
        const cached = readCached();
        const { response, timer } = await request(`${origin}/catalog.json`, {
            headers: cached?.etag ? { 'if-none-match': cached.etag } : {},
        });
        try {
            if (response.status === 304 && cached) {
                memory = { ...cached, fetchedAt: Date.now() };
                writeAtomic(catalogFile(), JSON.stringify({ origin, raw: cached.raw, etag: cached.etag, fetchedAt: memory.fetchedAt }));
                return memory;
            }
            if (!response.ok) throw new Error(`market-http:${response.status}`);
            const raw = JSON.parse((await readBody(response, CATALOG_MAX_BYTES)).toString('utf8'));
            const catalog = normalizeCatalog(raw, origin);
            if (!catalog) throw new Error('market-catalog-format');
            memory = { raw, catalog, etag: response.headers.get('etag'), fetchedAt: Date.now() };
            writeAtomic(catalogFile(), JSON.stringify({ origin, raw, etag: memory.etag, fetchedAt: memory.fetchedAt }));
            console.info(`[ModMarket] catalog read: ${catalog.mods.length} mods, ${catalog.awesome.length} awesome entries, ${catalog.delisted.length} delisted (format ${catalog.version ?? '?'})`);
            return memory;
        } finally {
            clearTimeout(timer);
        }
    };

    /*
     * The catalog: the one in memory or on disk while it is fresh, else the site's. Offline (or the site
     * answering something else) it is the last one read, marked `stale`, with the reason.
     */
    const getCatalog = async ({ force = false } = {}) => {
        const cached = readCached();
        if (!force && cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS) {
            return { ok: true, catalog: cached.catalog, fetchedAt: cached.fetchedAt, stale: false };
        }
        if (!catalogLoad) {
            catalogLoad = fetchCatalog().finally(() => { catalogLoad = null; });
        }
        try {
            const fresh = await catalogLoad;
            return { ok: true, catalog: fresh.catalog, fetchedAt: fresh.fetchedAt, stale: false };
        } catch (error) {
            const reason = error?.message ?? String(error);
            console.warn('[ModMarket] catalog could not be read', error);
            const fallback = readCached();
            return fallback
                ? { ok: true, catalog: fallback.catalog, fetchedAt: fallback.fetchedAt, stale: true, error: reason }
                : { ok: false, error: reason };
        }
    };

    /* A mod's README as text, from the catalog's link (the site's /readmes/ only). */
    const getReadme = async (url) => {
        const link = marketLink(url, origin, '/readmes/');
        if (!link) return { ok: false, error: 'market-readme-url' };
        const file = path.join(cacheDir, 'readmes', `${crypto.createHash('sha1').update(link).digest('hex')}.md`);
        try {
            return { ok: true, text: fs.readFileSync(file, 'utf8') };
        } catch {
            // Not kept yet: read it. The file name carries the mod version, so a kept copy never goes stale.
        }
        try {
            const { response, timer } = await request(link);
            try {
                if (!response.ok) return { ok: false, error: `market-http:${response.status}` };
                const body = (await readBody(response, README_MAX_BYTES)).toString('utf8');
                writeAtomic(file, body);
                return { ok: true, text: body };
            } finally {
                clearTimeout(timer);
            }
        } catch (error) {
            return { ok: false, error: error?.message ?? String(error) };
        }
    };

    /*
     * Installs (or updates to) the catalog's version of `modId`: a mod of the market, else an Awesome-Folia
     * entry's release (folium-compound keeps the two sets of ids apart). One at a time: each install reloads the
     * mods. The answer is the installer's (`{ ok, id, mods }` or `{ ok: false, error }`).
     */
    const installNow = async (modId) => {
        const progress = (phase, extra = {}) => onProgress({ id: modId, phase, ...extra });
        let current = await getCatalog();
        if (!current.ok) {
            // No catalog at all (offline, nothing kept): say why, not that the mod is unknown.
            progress('error', { error: current.error });
            return { ok: false, error: current.error };
        }
        const isDelistedIn = (catalog) => catalog.delisted.some((item) => item.id === modId);
        const findIn = (catalog) => !isDelistedIn(catalog) && (
            catalog.mods.some((mod) => mod.id === modId)
            || catalog.awesome.some((item) => item.id === modId && item.download)
        );
        // An id the kept catalog does not list (or currently marks delisted) may have been added or relisted since
        // it was read: read the site once more before refusing it.
        if (!findIn(current.catalog)) {
            const fresh = await getCatalog({ force: true });
            if (fresh.ok && !fresh.stale) current = fresh;
        }
        if (isDelistedIn(current.catalog)) {
            progress('error', { error: 'market-mod-delisted' });
            return { ok: false, error: 'market-mod-delisted' };
        }
        const listed = current.catalog.mods.find((mod) => mod.id === modId) ?? null;
        const awesome = !listed ? current.catalog.awesome.find((item) => item.id === modId && item.download) ?? null : null;
        const entry = listed ?? (awesome ? { id: awesome.id, version: awesome.download.version, download: awesome.download } : null);
        if (!entry) {
            progress('error', { error: 'market-mod-not-found' });
            return { ok: false, error: 'market-mod-not-found' };
        }
        const packages = path.join(cacheDir, 'packages');
        const zipPath = path.join(packages, `${entry.id}-${entry.version}.zip`);
        // The market's own package from the market only; a release from GitHub, then the proxies (releaseRoutes).
        const routes = awesome ? releaseRoutes(entry.download.url, releaseProxies) : [{ url: entry.download.url, via: 'market' }];
        try {
            fs.mkdirSync(packages, { recursive: true });
            let buffer = null;
            let via = null;
            let firstError = null;
            for (const [index, route] of routes.entries()) {
                try {
                    progress('download', { received: 0, total: entry.download.size });
                    const bytes = await downloadPackage(route.url, {
                        redirect: awesome ? 'follow' : 'error',
                        // The last route (and the market's only one) has the whole DOWNLOAD_TIMEOUT_MS.
                        quick: index < routes.length - 1,
                        onBytes: (received, total) => progress('download', { received, total: total ?? entry.download.size }),
                    });
                    progress('verify');
                    if ((awesome && bytes.length !== entry.download.size) || sha256Of(bytes) !== entry.download.sha256) throw new Error('market-checksum-mismatch');
                    buffer = bytes;
                    via = route.via;
                    break;
                } catch (error) {
                    firstError ??= error;
                    if (routes.length > 1) console.warn(`[ModMarket] ${entry.id}: the release did not come through via ${route.via}`, error);
                }
            }
            // Every route failed: the first one's error (GitHub's), as before there were proxies.
            if (!buffer) throw firstError;
            writeAtomic(zipPath, buffer);
            progress('install');
            const result = await installModFromZip(zipPath, {
                expect: awesome
                    ? { id: entry.id, version: entry.version, unsigned: true }
                    : { id: entry.id, version: entry.version, digest: entry.digest, channel: entry.channel },
            });
            progress(result.ok ? 'done' : 'error', result.ok ? {} : { error: result.error });
            console.info(`[ModMarket] ${entry.id}@${entry.version}${awesome ? ` (GitHub release via ${via})` : ''}: ${result.ok ? 'installed' : `not installed (${result.error})`}`);
            return result;
        } catch (error) {
            const message = error?.message ?? String(error);
            // A stale cached catalog may still point at a package that was just delisted: re-check once on 404.
            if (!awesome && message === 'market-http:404') {
                const fresh = await getCatalog({ force: true });
                if (fresh.ok && !fresh.stale && isDelistedIn(fresh.catalog)) {
                    console.warn(`[ModMarket] ${modId}: package returned 404 and catalog now lists it as delisted`);
                    progress('error', { error: 'market-mod-delisted' });
                    return { ok: false, error: 'market-mod-delisted' };
                }
            }
            // A release is read from GitHub (or its proxies), not from the market: say so when it does not get through.
            const reason = awesome && /^market-(http|offline|timeout)/.test(message) ? `market-release-unreachable:${message}` : message;
            console.warn(`[ModMarket] ${modId}: install failed`, error);
            progress('error', { error: reason });
            return { ok: false, error: reason };
        } finally {
            fs.rmSync(zipPath, { force: true });
        }
    };

    const install = (modId) => {
        if (typeof modId !== 'string' || !MOD_ID_PATTERN.test(modId)) {
            return Promise.resolve({ ok: false, error: 'market-mod-not-found' });
        }
        const run = () => installNow(modId);
        const next = installQueue.then(run, run);
        installQueue = next.catch(() => undefined);
        return next;
    };

    return { getCatalog, getReadme, install };
};

module.exports = {
    CATALOG_FORMAT,
    createModMarket,
    feedbackUrlOf,
    githubRepositoryOf,
    issuesUrlOf,
    normalizeCatalog,
    resolveMarketOrigin,
    resolveReleaseProxies,
};
