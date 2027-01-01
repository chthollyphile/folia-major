import fs from 'node:fs';
import path from 'node:path';

// dev/build/contributors.mjs
// Reads the curated all-contributors list in CONTRIBUTORS.md for Vite's build-time define.

/** @typedef {{ name: string; url: string | null; avatar: string | null }} BuildContributor */

const decodeEntities = (text) => text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, value) => String.fromCodePoint(Number.parseInt(value[0].toLowerCase() === 'x' ? value.slice(1) : value, value[0].toLowerCase() === 'x' ? 16 : 10)));

const attribute = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/**
 * Parses the generated all-contributors table. Only its table area counts; unrelated links elsewhere
 * in the document (the how-to section) must not become contributors.
 * @param {string} markdown
 * @returns {BuildContributor[]}
 */
export function parseContributors(markdown) {
    const start = markdown.indexOf('<!-- ALL-CONTRIBUTORS-LIST:START -->');
    const end = markdown.indexOf('<!-- ALL-CONTRIBUTORS-LIST:END -->');
    if (start < 0 || end < start) return [];
    const area = markdown.slice(start, end);
    const contributors = [];
    for (const match of area.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)) {
        const cell = match[1];
        const name = /<sub>\s*<b>([\s\S]*?)<\/b>\s*<\/sub>/i.exec(cell)?.[1]?.trim();
        const image = /<img\b[^>]*>/i.exec(cell)?.[0] ?? '';
        const link = /<a\b[^>]*>/i.exec(cell)?.[0] ?? '';
        const avatar = attribute(image, 'src');
        const url = attribute(link, 'href');
        if (!name) continue;
        contributors.push({
            name: decodeEntities(name),
            url: url && /^https?:\/\//i.test(url) ? decodeEntities(url) : null,
            avatar: avatar && /^https:\/\//i.test(avatar) ? decodeEntities(avatar) : null,
        });
    }
    return contributors;
}

/** The build-facing read: an empty/unparseable list fails the build instead of showing a blank section. */
export function readContributors(file) {
    const contributors = parseContributors(fs.readFileSync(file, 'utf8'));
    if (contributors.length === 0) throw new Error(`No contributors found in ${file}`);
    // The table's first link can be a personal site. Join the original login by GitHub avatar ID,
    // keeping table membership, display order and each contributor's chosen homepage intact.
    const config = JSON.parse(fs.readFileSync(path.join(path.dirname(file), '.all-contributorsrc'), 'utf8'));
    const avatarId = avatar => /^https:\/\/avatars\.githubusercontent\.com\/u\/(\d+)(?:\?|$)/.exec(avatar)?.[1];
    const accounts = new Map();
    for (const { avatar_url, login } of config.contributors) {
        const id = avatarId(avatar_url);
        if (id && login) accounts.set(id, login);
    }
    return contributors.map(person => ({
        ...person,
        login: accounts.get(avatarId(person.avatar)) ?? null,
    }));
}
