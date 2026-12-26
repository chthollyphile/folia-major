import fs from 'node:fs';

// dev/build/contributors.mjs
// Reads the repository's GitHub Contributors list at build time. If GitHub cannot be reached,
// the checked-in snapshot keeps builds deterministic instead of showing an empty section.

export const GITHUB_CONTRIBUTORS_URL = 'https://api.github.com/repos/chthollyphile/folia-major/contributors?per_page=100';

/** @param {unknown} payload @returns {{ name: string; url: string | null; avatar: string | null }[]} */
export function normalizeContributors(payload) {
    if (!Array.isArray(payload)) return [];
    const contributors = [];
    for (const entry of payload) {
        if (!entry || typeof entry !== 'object') continue;
        const raw = /** @type {{ login?: unknown; avatar_url?: unknown; html_url?: unknown }} */ (entry);
        if (typeof raw.login !== 'string' || raw.login.trim() === '') continue;
        const avatar = typeof raw.avatar_url === 'string' && raw.avatar_url.startsWith('https://avatars.githubusercontent.com/') ? raw.avatar_url : null;
        const url = typeof raw.html_url === 'string' && raw.html_url.startsWith('https://github.com/') ? raw.html_url : null;
        contributors.push({ name: raw.login.trim(), url, avatar });
    }
    return contributors;
}

/** @param {{ fetcher?: typeof fetch; token?: string; timeoutMs?: number }} options */
export async function fetchContributors({ fetcher = fetch, token, timeoutMs = 5000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetcher(GITHUB_CONTRIBUTORS_URL, {
            headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': 'folia-major-build',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            signal: controller.signal,
        });
        if (!response.ok) throw new Error(`GitHub contributors request failed: ${response.status}`);
        return normalizeContributors(await response.json());
    } finally {
        clearTimeout(timer);
    }
}

/** @param {string} file */
export function readContributorsSnapshot(file) {
    return normalizeContributors(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/**
 * Tries the live GitHub Contributors list first and falls back to the checked-in snapshot.
 * @param {{ snapshotFile: string; fetcher?: typeof fetch; token?: string; timeoutMs?: number }} options
 */
export async function readContributors({ snapshotFile, ...fetchOptions }) {
    try {
        const live = await fetchContributors(fetchOptions);
        if (live.length > 0) return live;
        throw new Error('GitHub returned no contributors');
    } catch (error) {
        console.warn('[contributors] GitHub fetch failed, using snapshot:', error);
        const snapshot = readContributorsSnapshot(snapshotFile);
        if (snapshot.length === 0) throw new Error(`No contributors found in ${snapshotFile}`, { cause: error });
        return snapshot;
    }
}
