import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fetchContributors, normalizeContributors, readContributors } from '../../dev/build/contributors.mjs';

// test/unit/buildContributors.test.ts
// Help gets GitHub's Contributors list, read at build time; this snapshot is the offline fallback.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SNAPSHOT = path.join(ROOT, 'dev/build/contributors.json');

describe('build contributors', () => {
    it('has a refreshed GitHub Contributors snapshot with logins, profile links and avatars', () => {
        const raw = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
        const list = normalizeContributors(raw);
        expect(list.length).toBeGreaterThan(30);
        expect(list[0]).toEqual({
            name: 'chthollyphile',
            url: 'https://github.com/chthollyphile',
            avatar: 'https://avatars.githubusercontent.com/u/30263107?v=4',
        });
        expect(new Set(list.map(contributor => contributor.name)).size).toBe(list.length);
        expect(list.every(contributor => contributor.avatar?.startsWith('https://avatars.githubusercontent.com/') && contributor.url?.startsWith('https://github.com/'))).toBe(true);
    });

    it('normalizes GitHub API entries and drops rows without a login or an untrusted link', () => {
        expect(normalizeContributors([
            { login: 'alice', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4', html_url: 'https://github.com/alice' },
            { login: 'no-avatar', avatar_url: 'http://tracker.example/pixel.png', html_url: 'https://github.com/no-avatar' },
            { login: '', avatar_url: 'https://avatars.githubusercontent.com/u/2', html_url: 'https://github.com/x' },
            null,
        ])).toEqual([
            { name: 'alice', url: 'https://github.com/alice', avatar: 'https://avatars.githubusercontent.com/u/1?v=4' },
            { name: 'no-avatar', url: 'https://github.com/no-avatar', avatar: null },
        ]);
        expect(normalizeContributors({ not: 'an array' })).toEqual([]);
    });

    it('requests the GitHub Contributors API with the optional token and normalizes its answer', async () => {
        const fetcher = vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => [{ login: 'alice', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4', html_url: 'https://github.com/alice' }],
        })) as unknown as typeof fetch;
        const list = await fetchContributors({ fetcher, token: 'secret-token' });
        expect(list).toEqual([{ name: 'alice', url: 'https://github.com/alice', avatar: 'https://avatars.githubusercontent.com/u/1?v=4' }]);
        expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/repos/chthollyphile/folia-major/contributors?per_page=100'), expect.objectContaining({
            headers: expect.objectContaining({ Authorization: 'Bearer secret-token' }),
        }));
    });

    it('falls back to the checked-in GitHub snapshot when the build has no network', async () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const list = await readContributors({ snapshotFile: SNAPSHOT, fetcher: (async () => { throw new Error('offline'); }) as unknown as typeof fetch });
        expect(list.length).toBeGreaterThan(30);
        expect(warning).toHaveBeenCalled();
        warning.mockRestore();
    });
});
