const fs = require('node:fs');
const path = require('node:path');

// electron/lyricFallbackRelay.cjs
// The desktop's lyric relay in its fallback use (IPC lyric-proxy-fetch marked `use: 'fallback'`, proxyLyricRequest in
// main.cjs): the same rules as every web relay (shared/lyricRelay.mjs), for the platforms this build carries. A packaged
// build reads them from its own package.json, `foliaLyricFallbackPlatforms`, written at build time from the build
// parameter FOLIA_LYRIC_FALLBACK_PLATFORMS (build/bundledSources.mjs), the list the window was built with too; a missing
// or broken field lets none through (warned once): an installer that does not say is not taken to carry any. Run from
// the source tree (npm run dev:electron) it is the parameter as the environment gives it now, else the table's desktop
// defaults. It never throws: a failure is the relay's own answer.

/** The platforms a packaged build declares, or null where it declares none (an unreadable or broken field). */
const readDeclaredPlatforms = (appPath, readFile = file => fs.readFileSync(file, 'utf8')) => {
    try {
        const declared = JSON.parse(readFile(path.join(appPath, 'package.json'))).foliaLyricFallbackPlatforms;
        if (Array.isArray(declared) && declared.every(id => typeof id === 'string')) return declared;
    } catch {
        // No package.json to read: none declared.
    }
    return null;
};

/**
 * The platforms the desktop relay lets through for the fallback.
 * @param {{ packaged: boolean, appPath: string, env: Record<string, string | undefined>, readFile?: (file: string) => string }} where
 * @returns {Promise<string[]>}
 */
const desktopLyricFallbackPlatforms = async ({ packaged, appPath, env, readFile }) => {
    const { LYRIC_FALLBACK_PLATFORMS, LYRIC_RELAY_TABLE, parseLyricFallbackPlatforms } = await import('../shared/lyricRelay.mjs');
    if (packaged) {
        const declared = readDeclaredPlatforms(appPath, readFile);
        if (declared) return declared.filter(id => LYRIC_FALLBACK_PLATFORMS.includes(id));
        console.warn('[LyricFallback] the installer declares no foliaLyricFallbackPlatforms: the relay lets no fallback request through');
        return [];
    }
    return parseLyricFallbackPlatforms(env.FOLIA_LYRIC_FALLBACK_PLATFORMS, LYRIC_RELAY_TABLE.defaults.desktop);
};

const hostOf = (url) => {
    try {
        return new URL(url).host;
    } catch {
        return 'an unreadable address';
    }
};

/**
 * The relay's fallback use, as the IPC answers it: `{ ok, status, statusText, headers, bodyText, relay? }`.
 * @param {{ packaged: boolean, appPath: string, env: Record<string, string | undefined>, readFile?: (file: string) => string,
 *   fetchImpl?: typeof fetch }} where
 */
const createDesktopLyricFallbackRelay = (where) => {
    let platforms = null;
    return async (targetUrl, init) => {
        const { lyricFallbackResponseHeaders, relayLyricFallbackRequest } = await import('../shared/lyricRelay.mjs');
        platforms ??= desktopLyricFallbackPlatforms(where);
        const given = init?.headers && typeof init.headers === 'object' ? init.headers : {};
        const answer = await relayLyricFallbackRequest({
            targetUrl,
            method: typeof init?.method === 'string' ? init.method : 'GET',
            readHeader: (name) => {
                const found = Object.keys(given).find(key => key.toLowerCase() === name.toLowerCase());
                return found === undefined || typeof given[found] !== 'string' ? undefined : given[found];
            },
            body: typeof init?.body === 'string' ? init.body : undefined,
            platforms: await platforms,
            ...(where.fetchImpl ? { fetchImpl: where.fetchImpl } : {}),
        });
        if (answer.relay) console.warn(`[LyricFallback] relay ${answer.relay} (${answer.reason}): ${hostOf(targetUrl)}`);
        const headers = Object.fromEntries(Object.entries(lyricFallbackResponseHeaders(answer)).map(([name, value]) => [name.toLowerCase(), value]));
        return {
            ok: !answer.relay && answer.status >= 200 && answer.status < 300,
            status: answer.status,
            statusText: answer.reason,
            headers,
            bodyText: new TextDecoder().decode(answer.body),
            ...(answer.relay ? { relay: answer.relay } : {}),
        };
    };
};

module.exports = { createDesktopLyricFallbackRelay, desktopLyricFallbackPlatforms, readDeclaredPlatforms };
