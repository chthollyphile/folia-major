import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FallbackPlatformFactory, FallbackRequest, FallbackSong } from '@folia/lyric-fallback';
import table from '../../../../shared/lyricFallbackHosts.mjs';
import {
    LYRIC_FALLBACK_PACKAGE_SRC,
    lyricFallbackPlatformDirs,
    lyricFallbackPlatformsModuleCode,
} from '../../../../dev/build/lyricFallbackPlatforms.mjs';
import kugouLyricCandidates from '../../lyricFallback/fixtures/kugou/lyric-candidates.json';

// test/unit/dedicatus/contracts/lyricFallbackPlatforms.test.ts
// The anonymous lyric fallback's platforms (packages/lyric-fallback/src/<id>/) against the build's lists and the relay's
// table (shared/lyricFallbackHosts.mjs), spec §8:
// - every platform directory is one the build parameter knows (`platforms`) and the desktop's default list carries: a
//   directory the lists leave out would never be bundled, nor its requests let through;
// - its index.ts gives `createFallback`, by which the build's list (virtual:folia-lyric-fallback-platforms) takes it, for
//   a platform of its own id;
// - the build's list imports only the directories of the platforms the build carries;
// - every rule of the relay's table for a platform with a directory is used by that platform's requests, as it makes
//   them (each of its calls asked once of a fake that answers nothing useful): the table lets through nothing the
//   fallback does not ask. A platform with rules but no directory yet is not checked (its rules came ahead of it).
//   A call that takes two steps reaches its second only past a first answer that leads there: such a first step is
//   answered with the platform's recorded answer (LEADING_ANSWERS).

const platformDirs = lyricFallbackPlatformDirs();

/** The answers that lead a two-step call on, by address: KuGou's lyric search, whose candidate is then downloaded. */
const LEADING_ANSWERS: Record<string, unknown> = {
    'https://krcs.kugou.com/search': kugouLyricCandidates,
};

const addressOf = (request: FallbackRequest): string => {
    const url = new URL(request.url);
    return `${url.origin}${url.pathname}`;
};

const createOf = async (id: string): Promise<FallbackPlatformFactory | undefined> => (
    await import(/* @vite-ignore */ path.join(LYRIC_FALLBACK_PACKAGE_SRC, id, 'index.ts')) as { createFallback?: FallbackPlatformFactory }
).createFallback;

/** The addresses (origin and path) a platform's calls are sent to, each call asked once, whatever comes of it. */
const addressesAsked = async (id: string): Promise<string[]> => {
    const sent: FallbackRequest[] = [];
    const platform = (await createOf(id))!({
        request: async (request) => {
            sent.push(request);
            const leading = LEADING_ANSWERS[addressOf(request)];
            return { status: 200, text: leading === undefined ? '{}' : JSON.stringify(leading) };
        },
    });
    const song: FallbackSong = {
        id: '1', publicId: '1', title: 'Song', artists: [{ id: '1', name: 'Singer' }], durationMs: 200_000,
        lyricIds: { [id]: '1' }, data: { songId: 1, hash: '1' },
    };
    await Promise.allSettled([
        platform.search('Song Singer', 1),
        platform.lyrics(song),
        platform.detail('1'),
        platform.chorus('1'),
    ]);
    return sent.map(addressOf);
};

describe('the lyric fallback\'s platforms', () => {
    it('has a directory at least, and each is on the build parameter\'s lists', () => {
        expect(platformDirs.length).toBeGreaterThan(0);
        for (const id of platformDirs) {
            expect(table.platforms, id).toContain(id);
            expect(table.defaults.desktop, id).toContain(id);
        }
    });

    it.each(platformDirs)('takes %s from its index.ts\'s createFallback, a platform of its own id', async (id) => {
        const create = await createOf(id);
        expect(typeof create).toBe('function');
        const platform = create!({ request: async () => ({ status: 200, text: '{}' }) });
        expect(platform.id).toBe(id);
    });

    it('bundles only the directories of the platforms a build carries', () => {
        const importsOf = (code: string) => [...code.matchAll(/from "([^"]+)"/g)]
            .map(match => path.basename(path.dirname(match[1])));
        expect(importsOf(lyricFallbackPlatformsModuleCode([]))).toEqual([]);
        expect(importsOf(lyricFallbackPlatformsModuleCode(table.platforms))).toEqual(table.platforms.filter(id => platformDirs.includes(id)));
        for (const id of platformDirs) {
            const others = table.platforms.filter(other => other !== id);
            expect(importsOf(lyricFallbackPlatformsModuleCode(others))).not.toContain(id);
            expect(importsOf(lyricFallbackPlatformsModuleCode([id]))).toEqual([id]);
        }
    });

    it('lets through, for a platform with a directory, only what its requests use', async () => {
        for (const id of platformDirs) {
            const asked = await addressesAsked(id);
            for (const rule of table.rules.filter(candidate => candidate.platform === id)) {
                for (const route of rule.paths) expect(asked, `${rule.origin}${route}`).toContain(`${rule.origin}${route}`);
            }
        }
    });
});
