import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAmllDbLyrics, searchAmllDbSongs } from '@/utils/lyrics/providers/amllDbProvider';
import { fetchLyricsForMatchSource, searchAmllDbLyricCandidates } from '@/utils/lyrics/lyricMatchSources';
import {
    registerLyricSourceFallback,
    setLyricSourceFallbackPolicy,
    type LyricSourceFallbackAccess,
} from '@/utils/lyrics/lyricSources';
import type { AmllApiSongItem } from '@/utils/lyrics/providers/amllApi';

// test/unit/lyrics/lyricMatchSources.test.ts
// Covers source-specific lyric matching orchestration.

vi.mock('../../manual/kugouLyricProvider', () => ({
    searchKugouLyrics: vi.fn(),
    fetchKugouLyrics: vi.fn(),
}));

vi.mock('@/utils/lyrics/providers/amllDbProvider', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/lyrics/providers/amllDbProvider')>(),
    fetchAmllDbLyrics: vi.fn(),
    searchAmllDbSongs: vi.fn(),
}));

vi.mock('@/utils/lyrics/chorusEffects', () => ({
    applyChorusRangesByTime: vi.fn((lyrics) => lyrics),
}));

const createWordByWordLyrics = () => ({
    lines: [{
        fullText: 'Test lyric',
        startTime: 0,
        endTime: 1,
        words: [],
    }],
    isWordByWord: true as const,
});

const songItem = (overrides: Partial<AmllApiSongItem> = {}): AmllApiSongItem => ({
    id: 1,
    filename: '1-1-a.ttml',
    createdAt: 1,
    musicNames: ['Song Title'],
    artistNames: ['Artist Name'],
    albumNames: ['Album'],
    ncmMusicIds: [],
    qqMusicIds: [],
    appleMusicIds: [],
    spotifyIds: [],
    isrcs: [],
    authorIds: [],
    authorUsernames: [],
    ...overrides,
});

const target = { title: 'Song Title', artist: 'Artist Name, Guest', durationMs: 200000 };

describe('lyricMatchSources', () => {
    const searchAmllDbSongsMock = vi.mocked(searchAmllDbSongs);
    const fetchAmllDbLyricsMock = vi.mocked(fetchAmllDbLyrics);

    beforeEach(() => {
        vi.resetAllMocks();
    });

    describe('searchAmllDbLyricCandidates', () => {
        it('searches the official API with musicName and first artist, without probing lyrics', async () => {
            searchAmllDbSongsMock.mockResolvedValue([
                songItem({ id: 3, musicNames: ['Other Song'], artistNames: ['Someone'], ncmMusicIds: ['300'] }),
                songItem({ id: 2, createdAt: 2, ncmMusicIds: ['101'] }),
                songItem({ id: 1, createdAt: 1, ncmMusicIds: ['101'] }),
                songItem({ id: 4, qqMusicIds: ['000zi9gH0OEMMu'] }),
                songItem({ id: 5, spotifyIds: ['only-spotify'] }),
            ]);

            const results = await searchAmllDbLyricCandidates('Song Title - Artist Name, Guest - Album', target);

            expect(searchAmllDbSongsMock).toHaveBeenCalledTimes(1);
            expect(searchAmllDbSongsMock).toHaveBeenCalledWith({ musicName: 'Song Title', artistName: 'Artist Name' }, 50);
            expect(fetchAmllDbLyricsMock).not.toHaveBeenCalled();
            expect(results.map(result => [result.amllDbPlatform, result.id])).toEqual([
                ['ncm', 101],
                ['qq', '000zi9gH0OEMMu'],
                ['ncm', 300],
            ]);
        });

        it('retries with the title alone when title + artist finds nothing', async () => {
            searchAmllDbSongsMock
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([songItem({ ncmMusicIds: ['101'] })]);

            const results = await searchAmllDbLyricCandidates('Song Title - Artist Name', target);

            expect(searchAmllDbSongsMock.mock.calls.map(([params]) => params)).toEqual([
                { musicName: 'Song Title', artistName: 'Artist Name' },
                { musicName: 'Song Title' },
            ]);
            expect(results.map(result => result.id)).toEqual([101]);
        });

        it('searches free-form manual input as a title first, then as a keyword query', async () => {
            searchAmllDbSongsMock.mockResolvedValue([]);

            await expect(searchAmllDbLyricCandidates('  some lyric line  ', target)).resolves.toEqual([]);
            expect(searchAmllDbSongsMock.mock.calls.map(([params]) => params)).toEqual([
                { musicName: 'some lyric line' },
                { q: 'some lyric line' },
            ]);
        });

        it('fails, without the title-only retry, when the request fails (a failure is not "nothing there")', async () => {
            searchAmllDbSongsMock.mockResolvedValue(null);

            await expect(searchAmllDbLyricCandidates('Song Title - Artist Name', target)).rejects.toThrow();
            expect(searchAmllDbSongsMock).toHaveBeenCalledTimes(1);
        });
    });

    describe('fetchLyricsForMatchSource (amll)', () => {
        it('tries the QQ mid before the numeric id', async () => {
            fetchAmllDbLyricsMock.mockResolvedValue(createWordByWordLyrics());

            const result = await fetchLyricsForMatchSource('amll', {
                id: 105094238,
                qqMid: '000zi9gH0OEMMu',
                name: 'Song Title',
                artists: [],
                album: { id: 0, name: '' },
                durationMs: 0,
                amllDbPlatform: 'qq',
            });

            expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('qq', ['000zi9gH0OEMMu', '105094238']);
            expect(result).toMatchObject({ matchedLyricsProviderPlatform: 'qq', isPureMusic: false });
        });
    });

    describe('fetchLyricsForMatchSource pure-music handling', () => {
        const undo: Array<() => void> = [];

        afterEach(() => {
            undo.splice(0).reverse().forEach(step => step());
        });

        it('drops notice-only lyrics when the fetched result is pure music', async () => {
            const noticeLyrics = {
                lines: [{ fullText: '此歌曲为没有填词的纯音乐，请您欣赏', startTime: 0, endTime: 5, words: [] }],
                isWordByWord: false,
            };
            const fetch = vi.fn<LyricSourceFallbackAccess['fetch']>()
                .mockResolvedValueOnce({ lyrics: noticeLyrics, isPureMusic: true })
                .mockResolvedValueOnce({ lyrics: noticeLyrics, isPureMusic: false });
            undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access }));
            undo.push(registerLyricSourceFallback(
                { id: 'test-pure-music', labelKey: 'lyricProvider.qq', platform: true },
                {
                    search: async () => [],
                    fetch,
                    songKey: song => String(song.id),
                    getChorusRanges: async () => [],
                    getSongDetail: async () => null,
                },
            ));
            const selected = { id: 168753, name: 'Main Theme', artists: [], album: { id: 0, name: '' }, durationMs: 88_000 };

            expect(await fetchLyricsForMatchSource('test-pure-music', selected)).toEqual({ lyrics: null, isPureMusic: true });
            expect(await fetchLyricsForMatchSource('test-pure-music', selected)).toEqual({ lyrics: null, isPureMusic: true });
        });
    });
});
