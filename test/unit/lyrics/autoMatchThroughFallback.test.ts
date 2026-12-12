import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { fetchAmllDbLyrics } from '@/utils/lyrics/providers/amllDbProvider';
import {
    registerLyricSourceFallback,
    setLyricSourceFallbackPolicy,
    type LyricSourceEntry,
    type LyricSourceFallbackAccess,
} from '@/utils/lyrics/lyricSources';
import type { SongResult } from '@/types';

// test/unit/lyrics/autoMatchThroughFallback.test.ts
// The automatic lyric pick end to end with no source mod at all and two fake fallbacks standing in (crossSource.ts
// routes both there): it searches and fetches through them, lends the chorus ranges of one that shares them to the
// fetch of the one asked after it, and fetches a song picked in the metadata dialog by its id (knownById) with no
// search. Nothing is reached: the fallbacks are fakes and AMLL DB answers nothing.

vi.mock('@/utils/lyrics/providers/amllDbProvider', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    fetchAmllDbLyrics: vi.fn(async () => null),
    searchAmllDbSongs: vi.fn(async () => []),
}));

const entry = (id: string): LyricSourceEntry => ({ id, labelKey: `lyricProvider.${id}`, platform: true, metadataMatch: true, localMetadataIdentity: true });
const song = (providerId: string, id: number | string): SongResult => ({
    id, name: 'Song Title', artists: [{ id: 1, name: 'Singer' }], album: { id: 2, name: 'Album' }, durationMs: 180_000,
    sourceRef: { kind: 'online', providerId, mediaId: String(id) },
} as SongResult);
const lines = (isWordByWord: boolean) => ({
    lines: [
        { fullText: 'Verse', startTime: 0, endTime: 10, words: [] },
        { fullText: 'Chorus', startTime: 84, endTime: 90, words: [] },
    ],
    isWordByWord,
});
const CHORUS = [{ startTime: 84, endTime: 142 }];

const neteaseFallback = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => [song('netease', 101)]),
    // Lines only, with its chorus ranges: kept as the fallback, its ranges lent on.
    fetch: vi.fn(async () => ({ lyrics: lines(false) as never, isPureMusic: false, chorusRanges: CHORUS })),
    songKey: candidate => String(candidate.id),
    knownById: songId => (/^\d+$/.test(String(songId)) ? Number(songId) : null),
    sharesChorusRanges: true,
    getChorusRanges: vi.fn(async () => CHORUS),
    getSongDetail: vi.fn(async () => null),
});
const qqFallback = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => [{ ...song('qq', 7), qqMid: 'mid7' }]),
    fetch: vi.fn(async () => ({ lyrics: lines(true) as never, isPureMusic: false })),
    songKey: candidate => String(candidate.qqMid ?? candidate.id),
    getChorusRanges: vi.fn(async () => []),
    getSongDetail: vi.fn(async () => null),
});

describe('autoMatchBestLyric through the fallbacks', () => {
    const undo: Array<() => void> = [];
    let netease: LyricSourceFallbackAccess;
    let qq: LyricSourceFallbackAccess;

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        netease = neteaseFallback();
        qq = qqFallback();
        // Asked straight through: no gate here.
        undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access }));
        undo.push(registerLyricSourceFallback(entry('netease'), netease));
        undo.push(registerLyricSourceFallback(entry('qq'), qq));
    });

    afterEach(() => {
        undo.splice(0).reverse().forEach(step => step());
        vi.restoreAllMocks();
    });

    it('searches and fetches through them, and lends the chorus ranges of one that shares them', async () => {
        const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'netease' });
        expect(netease.search).toHaveBeenCalled();
        expect(netease.fetch).toHaveBeenCalledWith(expect.objectContaining({ id: 101 }), { chorusRanges: [] });
        // AMLL DB was asked under the NetEase id the fallback found, and had nothing.
        expect(vi.mocked(fetchAmllDbLyrics)).toHaveBeenCalled();
        expect(qq.search).toHaveBeenCalled();
        expect(qq.fetch).toHaveBeenCalledWith(expect.objectContaining({ qqMid: 'mid7' }), { chorusRanges: CHORUS });
        expect(match).toMatchObject({ source: 'qq', id: 7, qqMid: 'mid7' });
        expect(match && 'lyrics' in match && match.lyrics.isWordByWord).toBe(true);
    });

    it('fetches the song picked in the metadata dialog by its id, with no search', async () => {
        const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, {
            metadataCandidate: { source: 'netease', songId: '101' },
            exactMatchOnly: true,
        });
        expect(netease.search).not.toHaveBeenCalled();
        expect(netease.fetch).toHaveBeenCalledWith(expect.objectContaining({ id: 101 }), { chorusRanges: [] });
        expect(qq.fetch).not.toHaveBeenCalled();
        expect(match).toMatchObject({ source: 'netease', id: 101 });
    });
});
