import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { contributorAvatars } from '../../dev/build/contributorAvatars.mjs';
import { parseContributors, readContributors } from '../../dev/build/contributors.mjs';

// test/unit/buildContributors.test.ts
// The list the Help page gets is read from CONTRIBUTORS.md by Vite at build time.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('build contributors', () => {
    it('emits one relative desktop asset per known GitHub ID without fetching profile links', async () => {
        const person = { avatar: 'https://avatars.githubusercontent.com/u/30263107?v=4', url: 'https://example.org' };
        const { contributors, plugin } = await contributorAvatars([person, person, { avatar: person.url }], ROOT, true);
        const emitFile = vi.fn();
        plugin.generateBundle.call({ emitFile });
        expect(emitFile).toHaveBeenCalledExactlyOnceWith({
            type: 'asset', fileName: 'avatars/30263107.webp', source: expect.any(Uint8Array),
        });
        expect(contributors.map(entry => entry.localAvatar)).toEqual(['./avatars/30263107.webp', './avatars/30263107.webp', null]);
    });

    it('requests only a 256px thumbnail for a new account and keeps its remote URL on failure', async () => {
        const person = { avatar: 'https://avatars.githubusercontent.com/u/123456789012345?size=100' };
        const fetch = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array([255, 216, 255, 224])))
            .mockResolvedValueOnce(new Response(null, { status: 404 }));
        vi.stubGlobal('fetch', fetch);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const first = await contributorAvatars([person], ROOT, true);
            expect(fetch).toHaveBeenCalledWith('https://avatars.githubusercontent.com/u/123456789012345?size=256', expect.objectContaining({ redirect: 'error' }));
            expect(first.contributors[0].localAvatar).toBe('./avatars/123456789012345.jpg');
            const missing = await contributorAvatars([person], ROOT, true);
            expect(missing.contributors[0]).toEqual({ ...person, localAvatar: null });
            expect(warn).toHaveBeenCalledOnce();
        } finally {
            warn.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('includes a searchable account for every person, even when their homepage is a personal site', () => {
        const list = readContributors(path.join(ROOT, 'CONTRIBUTORS.md'));
        expect(list.every(person => !!person.login)).toBe(true);
        expect(new Set(list.map(person => person.login)).size).toBe(list.length);
        expect(list.find(person => person.url === 'https://tonysmith.vercel.app/')?.login).toBe('tonysmith1sme');
    });

    it('reads the curated CONTRIBUTORS.md table, including paths, links and avatars', () => {
        const list = parseContributors(fs.readFileSync(path.join(ROOT, 'CONTRIBUTORS.md'), 'utf8'));
        expect(list.length).toBeGreaterThan(30);
        expect(list[0]).toEqual({
            name: '冬霧',
            url: 'https://github.com/chthollyphile',
            avatar: 'https://avatars.githubusercontent.com/u/30263107?v=4&size=100',
        });
        // GitHub 头像路径包含账号 ID，显示名和个人主页都可能相同。
        expect(new Set(list.map(contributor => new URL(contributor.avatar ?? '').pathname)).size).toBe(list.length);
        expect(list.every(contributor => contributor.avatar?.startsWith('https://') && /^https?:\/\//.test(contributor.url ?? ''))).toBe(true);
    });

    it('parses only the all-contributors table area and decodes names and URLs', () => {
        const markdown = [
            '# Contributors',
            '<td><sub><b>Outside</b></sub></td>',
            '<!-- ALL-CONTRIBUTORS-LIST:START -->',
            '<table><tr>',
            '<td><a href="https://github.com/alice"><img src="https://avatars.githubusercontent.com/u/1?v=4&amp;size=100" alt="Alice"/><br/><sub><b>Alice &amp; Co</b></sub></a></td>',
            '<td><a href="http://alice.example"><img src="https://avatars.githubusercontent.com/u/2" alt="Alice"/><br/><sub><b>Alice &amp; Co</b></sub></a></td>',
            '<td><a href="javascript:alert(1)"><img src="http://tracker.example/pixel.png"/><br/><sub><b>No links</b></sub></a></td>',
            '</tr></table>',
            '<!-- ALL-CONTRIBUTORS-LIST:END -->',
            '<td><sub><b>After</b></sub></td>',
        ].join('\n');
        expect(parseContributors(markdown)).toEqual([
            { name: 'Alice & Co', url: 'https://github.com/alice', avatar: 'https://avatars.githubusercontent.com/u/1?v=4&size=100' },
            { name: 'Alice & Co', url: 'http://alice.example', avatar: 'https://avatars.githubusercontent.com/u/2' },
            { name: 'No links', url: null, avatar: null },
        ]);
        expect(parseContributors('no list here')).toEqual([]);
    });
});
