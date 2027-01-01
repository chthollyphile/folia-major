// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ModsIpc from '@/mods/ipc';

// test/unit/mod-system/sourceSwitchesClear.test.ts
// "Clear data" of a source in the window (src/mods/runtime/sourceSwitches.ts clearSourceData): after the main process
// cleared its side, what the source keeps in this window goes under the prefixes the main process answers — the page
// store in localStorage and the cache entries (account snapshot, user data, playlists) in every IndexedDB cache table.
// Another source's keys stay; a refused clear removes nothing.

const ipc = vi.hoisted(() => ({
    invokeClearSourceData: vi.fn<(sourceId: string) => Promise<Record<string, unknown>>>(),
}));
vi.mock('@/mods/ipc', async importOriginal => ({
    ...(await importOriginal<typeof ModsIpc>()),
    invokeClearSourceData: ipc.invokeClearSourceData,
}));

const PREFIXES = ['online_provider:gone:', 'online_provider_gone_'];
const TABLES = ['api_cache', 'user_cache', 'media_cache', 'metadata_cache'];

const seed = async () => {
    const { putCacheEntry } = await import('@/services/repositories/cacheRepository');
    const { appDatabase } = await import('@/services/appDatabase');
    await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
    localStorage.clear();
    localStorage.setItem('online_provider:gone:cookie', 'x');
    localStorage.setItem('online_provider:kept:cookie', 'y');
    // In user_cache (`_user_`), metadata_cache (`_playlist_tracks_`) and api_cache (the rest).
    await putCacheEntry('online_provider_gone_user_home_snapshot', { version: 1 });
    await putCacheEntry('online_provider_gone_playlist_tracks_7', [1, 2]);
    await putCacheEntry('online_provider_gone_lyrics_settings', { on: true });
    await putCacheEntry('online_provider_kept_user_home_snapshot', { version: 1 });
};

const cachedKeys = async () => {
    const { appDatabase } = await import('@/services/appDatabase');
    const keys = await Promise.all(TABLES.map(name => appDatabase.table(name).toCollection().primaryKeys()));
    return keys.flat().map(String).sort();
};

beforeEach(() => {
    ipc.invokeClearSourceData.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('clearing a source\'s data in the window', () => {
    it('removes its page store keys and its cache entries in every table, and leaves another source\'s', async () => {
        await seed();
        ipc.invokeClearSourceData.mockResolvedValue({ ok: true, pageStorePrefixes: PREFIXES });
        const { clearSourceData } = await import('@/mods/runtime/sourceSwitches');
        const answer = await clearSourceData('gone');
        expect(answer).toMatchObject({ ok: true, removedKeys: 4 });
        expect(localStorage.getItem('online_provider:gone:cookie')).toBeNull();
        expect(localStorage.getItem('online_provider:kept:cookie')).toBe('y');
        expect(await cachedKeys()).toEqual(['online_provider_kept_user_home_snapshot']);
    });

    it('a partial clear in the main process still clears the window\'s side', async () => {
        await seed();
        ipc.invokeClearSourceData.mockResolvedValue({ ok: false, error: 'clear-partial', failed: ['folder:x'], pageStorePrefixes: PREFIXES });
        const { clearSourceData } = await import('@/mods/runtime/sourceSwitches');
        await clearSourceData('gone');
        expect(await cachedKeys()).toEqual(['online_provider_kept_user_home_snapshot']);
    });

    it('a refused or declined clear removes nothing', async () => {
        await seed();
        ipc.invokeClearSourceData.mockResolvedValue({ ok: false, error: 'clear-declined' });
        const { clearSourceData } = await import('@/mods/runtime/sourceSwitches');
        expect(await clearSourceData('gone')).toMatchObject({ ok: false, removedKeys: 0 });
        expect(localStorage.getItem('online_provider:gone:cookie')).toBe('x');
        expect(await cachedKeys()).toHaveLength(4);
    });
});
