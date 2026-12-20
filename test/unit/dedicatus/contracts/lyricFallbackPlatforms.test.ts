import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FallbackPlatformFactory, FallbackRequest, FallbackSong } from '@folia/lyric-fallback';
import table from '../../../../shared/lyricFallbackHosts.mjs';
import { lyricFallbackBody, lyricFallbackTarget } from '../../../../shared/lyricRelay.mjs';
import {
    LYRIC_FALLBACK_PACKAGE_SRC,
    lyricFallbackPlatformDirs,
    lyricFallbackPlatformsModuleCode,
} from '../../../../dev/build/lyricFallbackPlatforms.mjs';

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
//   answered with the platform's recorded answer, named in its fixtures' `leading.json` (below);
// - and the other way round, every request those calls make is one the relay lets through, its address going out as the
//   platform made it (the query written out again comes out the same, a signed one's signature with it): the table
//   refuses nothing the fallback asks.

const platformDirs = lyricFallbackPlatformDirs();

// The platforms' recorded answers (test/unit/lyricFallback/fixtures/<id>/). A platform with a call of two steps lists in
// its `leading.json` the addresses of those first steps, each with the fixture of its own that answers it:
// { "<origin and path>": "<fixture file>" }.
const FIXTURES_DIR = '../../lyricFallback/fixtures';
const FIXTURES = import.meta.glob<unknown>('../../lyricFallback/fixtures/*/*.json', { eager: true, import: 'default' });

/** The answers that lead `id`'s two-step calls on, by address; none where its fixtures list none. */
const leadingAnswersOf = (id: string): Record<string, unknown> => {
    const leading = (FIXTURES[`${FIXTURES_DIR}/${id}/leading.json`] ?? {}) as Record<string, string>;
    return Object.fromEntries(Object.entries(leading).map(([address, file]) => {
        const answer = FIXTURES[`${FIXTURES_DIR}/${id}/${file}`];
        if (answer === undefined) throw new Error(`${id}/leading.json names ${file}, which is not among its fixtures`);
        return [address, answer];
    }));
};

const addressOf = (request: FallbackRequest): string => {
    const url = new URL(request.url);
    return `${url.origin}${url.pathname}`;
};

const createOf = async (id: string): Promise<FallbackPlatformFactory | undefined> => (
    await import(/* @vite-ignore */ path.join(LYRIC_FALLBACK_PACKAGE_SRC, id, 'index.ts')) as { createFallback?: FallbackPlatformFactory }
).createFallback;

/** A song of the least shape: every id '1'. */
const plainSong = (id: string): FallbackSong => ({
    id: '1', publicId: '1', title: 'Song', artists: [{ id: '1', name: 'Singer' }], durationMs: 200_000,
    lyricIds: { [id]: '1' }, data: { songId: 1, hash: '1', albumAudioId: '1' },
});

/** The first song a platform reads from its recorded search answer (fixtures/<id>/search.json): ids as the platform has them. */
const recordedSong = async (id: string): Promise<FallbackSong> => {
    const answer = FIXTURES[`${FIXTURES_DIR}/${id}/search.json`];
    if (answer === undefined) throw new Error(`${id} has no recorded search answer (search.json)`);
    const platform = (await createOf(id))!({ request: async () => ({ status: 200, text: JSON.stringify(answer) }) });
    const [song] = await platform.search('Song', 5);
    if (!song) throw new Error(`${id} reads no song from its search.json`);
    return song;
};

// A query with what a URL escapes, so that the address made and the one sent are compared where they could differ.
const ESCAPED_QUERY = 'Song & Singer + 晴天 100%=a/b?';
// A query longer than a platform takes, whose cut lands inside an emoji (a lone half of a surrogate pair).
const CUT_QUERY = `${'a'.repeat(199)}😀 and more`;

/** The requests a platform's calls make for `song` and `query`, each call asked once, whatever comes of it. */
const requestsMade = async (id: string, song: FallbackSong = plainSong(id), query = ESCAPED_QUERY): Promise<FallbackRequest[]> => {
    const sent: FallbackRequest[] = [];
    const leadingAnswers = leadingAnswersOf(id);
    const platform = (await createOf(id))!({
        request: async (request) => {
            sent.push(request);
            const leading = leadingAnswers[addressOf(request)];
            return { status: 200, text: leading === undefined ? '{}' : JSON.stringify(leading) };
        },
    });
    await Promise.allSettled([
        platform.search(query, 1),
        platform.lyrics(song),
        platform.detail(song.lyricIds?.[id] ?? song.id),
        platform.chorus(song.lyricIds?.[id] ?? song.id),
    ]);
    return sent;
};

/** Whether the relay lets every one of `made` through for `id`, its address going out as it was made. */
const expectPassedUnchanged = (id: string, made: FallbackRequest[]) => {
    expect(made.length).toBeGreaterThan(0);
    for (const request of made) {
        const target = lyricFallbackTarget(request.url, request.method ?? 'GET', [id]);
        expect(target, request.url).toMatchObject({ ok: true, href: request.url });
        if (target.ok) expect(lyricFallbackBody(target.rule, request.body).ok, request.url).toBe(true);
    }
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
            const asked = (await requestsMade(id)).map(addressOf);
            for (const rule of table.rules.filter(candidate => candidate.platform === id)) {
                for (const route of rule.paths) expect(asked, `${rule.origin}${route}`).toContain(`${rule.origin}${route}`);
            }
        }
    });

    it.each(platformDirs)('lets through every request %s makes, its address as it was made', async (id) => {
        expectPassedUnchanged(id, await requestsMade(id));
    });

    it.each(platformDirs)('lets through every request %s makes for a song of its recorded search, and a query it cuts', async (id) => {
        expectPassedUnchanged(id, await requestsMade(id, await recordedSong(id), CUT_QUERY));
    });
});
