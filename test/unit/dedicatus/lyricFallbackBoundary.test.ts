import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildModuleGraph } from '../../../dev/mcp/ts-code-map/graph/modules.mjs';
import { checkBoundaries } from '../../../dev/dedicatus/checks/boundaries.mjs';

// test/unit/dedicatus/lyricFallbackBoundary.test.ts
// D133 (dev/dedicatus/rules.mjs): the host's anonymous lyric fallback package (packages/lyric-fallback, by its alias
// @folia/lyric-fallback) is taken only by its feature's directory, src/services/lyricFallback/, by value or by type; the
// package's own files and the tests may. Broken once each way in a temporary tree; the allowed ones report nothing.

const { fixtureFiles } = vi.hoisted(() => ({ fixtureFiles: [] as string[] }));
// The graph's file list comes from git ls-files; the temporary directory is no repository, so it is given.
vi.mock('../../../dev/mcp/ts-code-map/files.mjs', () => ({ listFiles: () => fixtureFiles }));

const files: Record<string, string> = {
    'packages/folium-source-kit/src/index.ts': 'export const qrcDecrypt = async (value: string) => value;\n',
    'packages/lyric-fallback/src/types.ts': 'export type FallbackSong = { id: string };\n',
    'packages/lyric-fallback/src/qq/index.ts': "import { qrcDecrypt } from '@folia/folium-source-kit';\nexport const qq = qrcDecrypt;\n",
    'packages/lyric-fallback/src/index.ts': "import { qq } from './qq/index';\nexport type { FallbackSong } from './types';\nexport const createFallbackPlatforms = () => [qq];\n",
    // Allowed: the feature's directory, and a test.
    'src/services/lyricFallback/register.ts': "import { createFallbackPlatforms } from '@folia/lyric-fallback';\nexport const platforms = createFallbackPlatforms;\n",
    'test/unit/lyricFallback/qq.test.ts': "import { createFallbackPlatforms } from '@folia/lyric-fallback';\nexport const x = createFallbackPlatforms;\n",
    // D133: elsewhere in the host, by value, by type, or past the alias into the package's files.
    'src/utils/lyrics/lyricMatchSources.ts': "import { createFallbackPlatforms } from '@folia/lyric-fallback';\nexport const y = createFallbackPlatforms;\n",
    'src/types/fallbackSong.ts': "import type { FallbackSong } from '@folia/lyric-fallback';\nexport type S = FallbackSong;\n",
    'src/services/onlineMusic/qqLyrics.ts': "import { qq } from '../../../packages/lyric-fallback/src/qq/index';\nexport const z = qq;\n",
    'sources/qq/core/fallback.ts': "import { createFallbackPlatforms } from '@folia/lyric-fallback';\nexport const w = createFallbackPlatforms;\n",
};

let root: string;
let found: { code: string; file: string; to: string }[];

beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'dedicatus-lyric-fallback-'));
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(root, file), text);
    }
    fixtureFiles.splice(0, fixtureFiles.length, ...Object.keys(files));
    found = checkBoundaries(buildModuleGraph(root)).map(({ code, file, to }) => ({ code, file, to }));
});

afterAll(() => {
    rmSync(root, { recursive: true, force: true });
});

describe('D133: the lyric fallback package is taken only by its feature', () => {
    it('reports the host and a source taking it elsewhere, by value or by type', () => {
        expect(found.filter(entry => entry.code === 'D133')).toEqual([
            { code: 'D133', file: 'sources/qq/core/fallback.ts', to: 'packages/lyric-fallback/src/index.ts' },
            { code: 'D133', file: 'src/services/onlineMusic/qqLyrics.ts', to: 'packages/lyric-fallback/src/qq/index.ts' },
            { code: 'D133', file: 'src/types/fallbackSong.ts', to: 'packages/lyric-fallback/src/index.ts' },
            { code: 'D133', file: 'src/utils/lyrics/lyricMatchSources.ts', to: 'packages/lyric-fallback/src/index.ts' },
        ]);
    });

    it('lets through the feature\'s directory, the package\'s own files and the tests', () => {
        const allowed = ['src/services/lyricFallback/', 'packages/', 'test/'];
        expect(found.filter(entry => allowed.some(prefix => entry.file.startsWith(prefix)))).toEqual([]);
    });

    it('puts the package in the graph through its alias', () => {
        const graph = buildModuleGraph(root);
        expect([...(graph.forward.get('src/services/lyricFallback/register.ts') ?? [])]).toEqual(['packages/lyric-fallback/src/index.ts']);
        expect([...(graph.forward.get('packages/lyric-fallback/src/qq/index.ts') ?? [])]).toEqual(['packages/folium-source-kit/src/index.ts']);
    });
});
