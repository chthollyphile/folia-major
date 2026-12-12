// @vitest-environment jsdom
// @builtin-sources
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAmllDbPlatformChorusRanges, getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import { registerLyricSource, registerLyricSourceFallback, setLyricSourceFallbackPolicy, type LyricSourceEntry, type LyricSourceFallbackAccess } from '@/utils/lyrics/lyricSources';
import { getOnlineMusicProvider, registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { declareSource } from '@/services/onlineMusic/sourceDeclarations';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { searchOnlineMetadata } from '@/services/onlineMetadataSearchService';
import type { SongResult } from '@/types';
import type { OnlineMusicProvider } from '@/types/onlineMusic';

// test/unit/lyrics/lyricMatchSourcesFallback.test.ts
// lyricMatchSources.ts hands out a platform's access by crossSource's route (spec §3.1): its source's while the
// source takes part, the fallback's where the fallback stands in, per feature; and AMLL DB borrows the chorus of a
// lyric kept under a NetEase id through the same route (spec §4). The fallback is a fake: nothing is reached.

const fallbackEntry = (id: string): LyricSourceEntry => ({
    id, labelKey: `lyricProvider.${id}`, platform: true, metadataMatch: true, localMetadataIdentity: true,
});

const found: SongResult = {
    id: 101, name: 'Song Title', artists: [{ id: 1, name: 'Singer' }], album: { id: 2, name: 'Album' }, durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '101' },
} as SongResult;

const fakeAccess = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => [found]),
    fetch: vi.fn(async () => null),
    songKey: song => String(song.id),
    getChorusRanges: vi.fn(async () => [{ startTime: 84.5, endTime: 142.3 }]),
    getSongDetail: vi.fn(async () => null),
});

const target = { title: 'Song Title', artist: 'Singer', durationMs: 180_000 };
const undo: Array<() => void> = [];

beforeEach(() => {
    // The fallbacks may be asked (the policy fails closed until one is installed), straight through: no gate here.
    undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access }));
});

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
    setSourceStates({});
    vi.restoreAllMocks();
});

describe('lyricMatchSources · the access by the route', () => {
    it('hands out the fallback\'s access for a platform with no source, for the lyric and the metadata match', async () => {
        const access = fakeAccess();
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), access));
        expect(getLyricSourceAccess('netease')).toBe(access);
        expect(getLyricSourceAccess('netease', 'metadata')).toBe(access);
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const candidates = await searchOnlineMetadata('netease', 'Song Title Singer', target);
        expect(access.search).toHaveBeenCalledWith('Song Title Singer', 10, target);
        expect(candidates.map(candidate => candidate.songId)).toEqual([101]);
    });

    it('hands out the source\'s own access while the source takes part, and the fallback\'s once it is gone', () => {
        const access = fakeAccess();
        undo.push(registerLyricSourceFallback(fallbackEntry('qq'), access));
        expect(getLyricSourceAccess('qq')).not.toBe(access);
        const qq = getOnlineMusicProvider('qq')!;
        unregisterOnlineMusicProvider('qq');
        undo.push(() => registerOnlineMusicProvider(qq));
        expect(getLyricSourceAccess('qq')).toBe(access);
    });

    it('routes each feature apart: a source that matches metadata but declares no cross-source lyrics', () => {
        const access = fakeAccess();
        const provider = { id: 'netease', displayName: 'N', capabilities: {} } as unknown as OnlineMusicProvider;
        registerOnlineMusicProvider(provider);
        undo.push(() => unregisterOnlineMusicProvider('netease'));
        undo.push(declareSource('netease', { songs: { access: 'anonymous', metadataMatch: true }, checksAvailability: false }));
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), access));
        expect(getLyricSourceAccess('netease', 'metadata')).not.toBe(access);
        expect(getLyricSourceAccess('netease')).toBe(access);
    });

    it('never hands out the fallback of a platform the user switched off', () => {
        const access = fakeAccess();
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), access));
        setSourceStates({ netease: 'disabled' });
        expect(getLyricSourceAccess('netease')).not.toBe(access);
        expect(getLyricSourceAccess('netease', 'metadata')).not.toBe(access);
    });
});

describe('lyricMatchSources · the AMLL DB chorus through the route', () => {
    it('borrows the chorus of a lyric kept under a NetEase id from the fallback while no NetEase source is there', async () => {
        await expect(getAmllDbPlatformChorusRanges('ncm', 101)).resolves.toEqual([]);
        const access = fakeAccess();
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), access));
        await expect(getAmllDbPlatformChorusRanges('ncm', 101)).resolves.toEqual([{ startTime: 84.5, endTime: 142.3 }]);
        expect(access.getChorusRanges).toHaveBeenCalledWith(101);
    });

    it('asks the source while it takes part, and nobody once the platform is switched off', async () => {
        const access = fakeAccess();
        const getChorusRanges = vi.fn(async () => [{ startTime: 1, endTime: 2 }]);
        const provider = {
            id: 'netease', displayName: 'N', capabilities: {},
            lyrics: { getLyrics: async () => ({ lyrics: null, isPureMusic: false }), getChorusRanges },
        } as unknown as OnlineMusicProvider;
        registerOnlineMusicProvider(provider);
        undo.push(() => unregisterOnlineMusicProvider('netease'));
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), access));
        // The source does not declare cross-source lyrics: the fallback's chorus.
        await expect(getAmllDbPlatformChorusRanges('ncm', 101)).resolves.toEqual([{ startTime: 84.5, endTime: 142.3 }]);
        // Now it does (its lyric source entry, as the adapter puts it in place): its own chorus.
        undo.push(registerLyricSource({ id: 'netease', labelKey: 'mod.netease', platform: true }));
        await expect(getAmllDbPlatformChorusRanges('ncm', 101)).resolves.toEqual([{ startTime: 1, endTime: 2 }]);
        expect(getChorusRanges).toHaveBeenCalledWith(101);
        setSourceStates({ netease: 'disabled' });
        await expect(getAmllDbPlatformChorusRanges('ncm', 101)).resolves.toEqual([]);
        expect(getChorusRanges).toHaveBeenCalledTimes(1);
        expect(access.getChorusRanges).toHaveBeenCalledTimes(1);
    });
});
