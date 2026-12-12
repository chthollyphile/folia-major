'use strict';

// electron/githubProxies.cjs
// The public GitHub proxies the app falls back to when GitHub itself cannot be read (common on mainland China
// networks): the update check reads its metadata through them (updateCheckMirrors.cjs), the mod market an
// Awesome-Folia release asset (modSystem/market.cjs). A proxy is someone else's server: each user of this list
// checks what comes back against something GitHub or the catalog pinned, so a proxy can make a read fail, never
// change what is accepted.

// In the order they are tried one after another; the update check asks all at once. ghfast.top refuses requests from
// outside mainland China, the gh-proxy.com family and ghproxy.net answer from anywhere.
const GITHUB_PROXY_PREFIXES = Object.freeze([
    'https://ghfast.top/',
    'https://edgeone.gh-proxy.com/',
    'https://gh-proxy.com/',
    'https://ghproxy.net/',
]);

/** The same GitHub URL through each proxy: they take the full URL after their own address. Not a GitHub URL: none. */
const githubProxyUrls = (githubUrl, prefixes = GITHUB_PROXY_PREFIXES) => {
    if (typeof githubUrl !== 'string' || !githubUrl.startsWith('https://github.com/')) {
        return [];
    }
    return prefixes.map((prefix) => `${prefix}${githubUrl}`);
};

module.exports = { GITHUB_PROXY_PREFIXES, githubProxyUrls };
