import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutoMatchBestLyricMatch } from '@/utils/lyrics/autoMatchBestLyric';

// test/unit/playback/navidromeBestLyricMatch.test.ts
// What a Navidrome song's automatic best-lyric match stores: a NetEase match lends the song its artists, album and
// cover; one taken on a cover's timing alone (the original's lyrics for a cover) lends its lyrics only.

const omni = vi.hoisted(() => ({
    getMatchingProviderSummaries: vi.fn(() => [{ providerId: 'netease' }]),
    getSongDetail: vi.fn(),
}));
vi.mock('@/services/onlineMusic/omni', () => ({ omni }));
// The lyric parser runs in a worker, which the test environment has none of: the parse stands in here, the plain
// lyrics given read as one line.
vi.mock('@/utils/appNavidromeLyrics', () => ({
    resolvePreferredNavidromeLyrics: async (song: { cachedPlainLyrics?: string }) => (song.cachedPlainLyrics?.trim()
        ? { lines: [{ fullText: song.cachedPlainLyrics.trim(), startTime: 0, endTime: 1, words: [] }], isWordByWord: false }
        : null),
}));

import { navidromeBestLyricMatchData, navidromeSongHasServerLyrics } from '@/components/app/playback/start/navidromeBestLyricMatch';

afterEach(() => {
    omni.getSongDetail.mockReset();
});

describe('navidromeBestLyricMatchData', () => {
    const lyrics = { lines: [{ fullText: 'Line', startTime: 0, endTime: 1, words: [] }], isWordByWord: true };
    const original = { id: 101, name: 'Lemon', artists: [{ id: 1, name: '米津玄師' }], album: { id: 2, name: 'Lemon', coverUrl: 'http://example.test/lemon.jpg' }, durationMs: 200000 };
    const match = (extra: Partial<AutoMatchBestLyricMatch> = {}): AutoMatchBestLyricMatch => ({
        lyrics, source: 'netease', id: 101, song: original, ...extra,
    });

    it('takes a NetEase match\'s artists, album and cover', async () => {
        omni.getSongDetail.mockResolvedValue(original);
        await expect(navidromeBestLyricMatchData(match(), 'netease')).resolves.toMatchObject({
            matchedLyrics: lyrics,
            matchedSongId: 101,
            matchedArtists: '米津玄師',
            matchedAlbumName: 'Lemon',
            matchedCoverUrl: 'https://example.test/lemon.jpg',
            useOnlineCover: true,
        });
    });

    it('takes only the lyrics of an original taken on a cover\'s timing alone', async () => {
        omni.getSongDetail.mockResolvedValue(original);
        const data = await navidromeBestLyricMatchData(match({ coverTimingOnly: true }), 'netease');
        expect(data).toMatchObject({ matchedLyrics: lyrics, matchedLyricsSource: 'netease', lyricsSource: 'online', useOnlineLyrics: true });
        expect(data).not.toHaveProperty('matchedArtists');
        expect(data).not.toHaveProperty('matchedAlbumName');
        expect(data).not.toHaveProperty('matchedCoverUrl');
        expect(data).not.toHaveProperty('useOnlineCover');
        expect(omni.getSongDetail).not.toHaveBeenCalled();
    });
});

// The manual best-lyric match of a Navidrome song passes this as songHasLyrics: the server's own lyrics are not
// replaced by an original's taken on a cover's timing alone.
describe('navidromeSongHasServerLyrics', () => {
    it('tells a song the server gave lyrics from one it gave none', async () => {
        await expect(navidromeSongHasServerLyrics({ cachedPlainLyrics: '[00:01.00]A line' })).resolves.toBe(true);
        await expect(navidromeSongHasServerLyrics({ cachedPlainLyrics: '  ' })).resolves.toBe(false);
        await expect(navidromeSongHasServerLyrics({})).resolves.toBe(false);
    });
});
