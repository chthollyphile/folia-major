// @vitest-environment jsdom
// @builtin-sources
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAmllDbPlatformChorusRanges, getLyricSourceAccess, searchLyricMatchResults, searchLyricsByMatchSource } from '@/utils/lyrics/lyricMatchSources';
import { calculateMatchScoreDetails } from '@/utils/lyrics/matchScore';
import { registerLyricSource, registerLyricSourceFallback, setLyricSourceFallbackPolicy, type LyricSourceEntry, type LyricSourceFallbackAccess } from '@/utils/lyrics/lyricSources';
import { getOnlineMusicProvider, registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { declareSource } from '@/services/onlineMusic/sourceDeclarations';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { searchOnlineMetadata } from '@/services/onlineMetadataSearchService';
import type { SongResult, UnifiedSong } from '@/types';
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

// The other names a source lists for its artists (lyrics@1.getArtistAliases) are asked through the same access as its
// search: watched for its breaker like the search, never of a fallback, and not at all of a source without the member.
describe('lyricMatchSources · the artists\' other names', () => {
    const qqLyrics = () => getOnlineMusicProvider('qq')!.lyrics as unknown as Record<string, unknown>;
    let had = false;
    let original: unknown;
    beforeEach(() => {
        had = 'getArtistAliases' in qqLyrics();
        original = qqLyrics().getArtistAliases;
    });
    afterEach(() => {
        if (had) qqLyrics().getArtistAliases = original;
        else delete qqLyrics().getArtistAliases;
    });

    it('asks the source through its access, and tells the breaker how it went, as for a search', async () => {
        const outcomes: unknown[] = [];
        undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access, noteSourceOutcome: (_id, outcome) => outcomes.push(outcome) }));
        undo.push(registerLyricSourceFallback(fallbackEntry('qq'), fakeAccess()));
        const aliases = vi.fn(async () => { throw new Error('offline'); });
        qqLyrics().getArtistAliases = aliases;
        const access = getLyricSourceAccess('qq', 'metadata');
        await expect(access.artistAliases!([found])).rejects.toThrow('offline');
        expect(aliases).toHaveBeenCalledWith([found]);
        expect(outcomes).toEqual([{ ok: false, error: expect.any(Error) }]);
    });

    it('ranks the lyric match window with them', async () => {
        const near = { id: 'mari', name: 'マリーゴールド (金盏花)', artists: [{ id: 'window-aimyon', name: '爱缪' }], album: { id: 1, name: 'マリーゴールド' }, durationMs: 308_000 } as SongResult;
        // The song by her as written, on another album (85): above the one QQ writes as 爱缪 (74) until her aliases are read (100).
        const other = { id: 'other', name: 'マリーゴールド', artists: [{ id: 'aimyon-jp', name: 'あいみょん' }], album: { id: 2, name: 'Other Album' }, durationMs: 308_000 } as SongResult;
        vi.spyOn(getOnlineMusicProvider('qq')!.search!, 'searchSongs').mockResolvedValue({ items: [other, near] as UnifiedSong[], hasMore: false, nextOffset: 2 });
        const windowTarget = { title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド', durationMs: 308_000 };
        delete qqLyrics().getArtistAliases;
        expect((await searchLyricsByMatchSource('qq', 'q', windowTarget)).map(song => song.id)).toEqual(['other', 'mari']);
        const aliases = vi.fn(async () => ({ 'window-aimyon': ['あいみょん'] }));
        qqLyrics().getArtistAliases = aliases;
        expect((await searchLyricsByMatchSource('qq', 'q', windowTarget)).map(song => song.id)).toEqual(['mari', 'other']);
        expect(aliases).toHaveBeenCalledTimes(1);
        // The window shows each row's score with the aliases the rows were ranked with: the first row is not shown at 74.
        const ranked = await searchLyricMatchResults('qq', 'q', windowTarget);
        expect(ranked.songs.map(song => song.id)).toEqual(['mari', 'other']);
        expect(calculateMatchScoreDetails(windowTarget, ranked.songs[0], 'lyrics', ranked.aliases).score).toBe(100);
    });

    it('has no aliases to ask of a source without the member, nor of a fallback', () => {
        delete qqLyrics().getArtistAliases;
        expect(getLyricSourceAccess('qq', 'metadata').artistAliases).toBeUndefined();
        const fallback = fakeAccess();
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fallback));
        expect(getLyricSourceAccess('netease', 'metadata').artistAliases).toBeUndefined();
    });
});
