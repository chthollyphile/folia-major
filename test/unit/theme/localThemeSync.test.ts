import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import * as fusion from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import * as nano from '../../../public/folia-models/Malvi-Nano-6/malvi6.mjs';
import { createLocalInference } from '@/services/localTheme/inference';
import { applyAiThemeDecorationPreference } from '@/utils/aiThemeDecorations';
import { coreSwatches } from '@/utils/melaninChroma';
import { asMelaninTheme } from '@/services/localTheme/melaninTheme';
import { getCachedThemeStateForSong } from '@/services/themeCache';
import { saveToCache } from '@/services/db';
import { appDatabase } from '@/services/appDatabase';
import { FALLBACK_AI_DUAL_THEME } from '@/services/themeSanitizer';
import { getThemeSyncRegistryRecords } from '@/services/sync/themeSyncRegistry';
import { getSyncedThemeForSong, pushMissingLocalThemesToRemote, saveSyncedThemeForSong } from '@/services/sync/syncRepository';
import type { SyncedThemeRecord } from '@/services/sync/syncTypes';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import type { SongResult } from '@/types';

// Exercise the actual sync serializer and IndexedDB registry. Only the HTTP boundary is simulated.
const config = vi.hoisted(() => ({ enabled: true, workerBaseUrl: 'https://sync.invalid' }));
vi.mock('@/services/sync/syncConfig', () => ({
    getSyncConfig: () => config, isSyncConfigured: () => config.enabled, setSyncStatus: vi.fn(),
}));

const lyrics = '🌙 Silver moon,  silver moon!\n晚风卷起蓝色的纸船，晚风又穿过河湾。';
const song: SongResult = {
    id: 61, name: 'Local demo', album: { id: 1, name: 'Album', coverUrl: 'file:///private-cover.png' },
    artists: [], durationMs: 5000, sourceRef: { kind: 'local', mediaId: 'sample' },
};
const emptyServer = { schemaVersion: 1, settingsUpdatedAt: null, themesUpdatedAt: null, themeCount: 0 };
const cacheKey = `dual_theme_${getPlaybackSongKey(song)}`;

const mockServer = () => {
    const writes: SyncedThemeRecord[][] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === '/themes/put') {
            const body = JSON.parse(String(init.body)) as { themes: SyncedThemeRecord[] };
            expect(Object.keys(body)).toEqual(['themes']);
            expect(JSON.stringify(body)).not.toContain('private-cover.png');
            expect(JSON.stringify(body)).not.toContain(JSON.stringify(lyrics).slice(1, -1));
            writes.push(body.themes);
            return new Response(null, { status: 204 });
        }
        if (path === '/themes/get') return Response.json({ themes: writes.at(-1) });
        if (path === '/themes/manifest') return Response.json({ schemaVersion: 1, bucketCount: 0, buckets: [] });
        if (path === '/themes/bucket') return Response.json({ themes: [] });
        throw new Error('Unexpected sync request');
    });
    return writes;
};

afterEach(() => {
    vi.unstubAllGlobals();
    config.enabled = true;
});

it('round-trips the paired theme and selected words through the normal song sync API', async ({ onTestFinished }) => {
    const writes = mockServer();
    const input = { lyrics, title: song.name };
    const { theme, melanin } = createLocalInference().fusion(fusion, { song: input, primary: '#367b93', seed: 438215, capture: true });
    const pair = asMelaninTheme({ ...theme, extensions: { melanin } });
    expect(pair.light.wordColors?.length).toBeGreaterThan(0);
    await saveToCache(cacheKey, pair);
    expect(await saveSyncedThemeForSong(song, pair, 'manual')).toBe(true);
    expect(writes).toEqual([[{
        source: 'manual', fingerprint: expect.any(String), updatedAt: expect.any(String),
        theme: {
            extensions: { melanin },
            light: { ...theme.light, provider: 'Melanin' },
            dark: { ...theme.dark, provider: 'Melanin' },
        },
    }]]);
    const remote = await getSyncedThemeForSong(song);
    expect(remote).toEqual(pair);
    const cached = await getCachedThemeStateForSong(song);
    if (!remote || cached.kind !== 'dual') throw new Error('Missing saved pair');
    for (const level of [0, 50, 100, 0]) {
        const expected = fusion.generate({ ...input, colors: ['#367b93'], seed: 438215, chroma: level / 100 }).theme;
        for (const restored of [remote, cached.theme]) {
            for (const side of ['light', 'dark'] as const) {
                const shown = applyAiThemeDecorationPreference(restored[side], true, true, 100, level, restored, side);
                expect(coreSwatches(shown)).toEqual(coreSwatches(expected[side]));
            }
        }
    }
    const scan = vi.spyOn(appDatabase.theme_registry, 'toArray');
    onTestFinished(() => { scan.mockRestore(); });
    expect(await getCachedThemeStateForSong(song)).toEqual({ kind: 'dual', theme: pair });
    expect(scan).not.toHaveBeenCalled();
});

it('queues a Malvi edit made with sync off and later uploads only the saved colors and theme', async () => {
    const writes = mockServer();
    const { wordColors } = nano.analyze(lyrics, { phrases: true });
    const edited = asMelaninTheme(FALLBACK_AI_DUAL_THEME, wordColors);
    expect(wordColors.light.length).toBeGreaterThan(0);
    expect(edited.extensions).toEqual({ melanin: { selection: { light: 'words', dark: 'words' } } });
    expect(edited.light).toEqual({ ...FALLBACK_AI_DUAL_THEME.light, provider: 'Melanin', wordColors: wordColors.light });
    expect(edited.dark).toEqual({ ...FALLBACK_AI_DUAL_THEME.dark, provider: 'Melanin', wordColors: wordColors.dark });
    config.enabled = false;
    await saveToCache(cacheKey, edited);
    expect(await saveSyncedThemeForSong(song, edited, 'edited')).toBe(false);
    expect(writes).toEqual([]);
    expect(await getThemeSyncRegistryRecords()).toMatchObject([{ cacheKey, source: 'edited' }]);
    config.enabled = true;
    expect((await pushMissingLocalThemesToRemote(emptyServer)).uploadedCount).toBe(1);
    expect(writes).toEqual([[{
        source: 'edited', fingerprint: expect.any(String), updatedAt: expect.any(String), theme: edited,
    }]]);
    expect(await getSyncedThemeForSong(song)).toEqual(edited);
});
