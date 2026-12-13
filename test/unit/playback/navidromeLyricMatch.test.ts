import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { NavidromeSong } from '@/types/navidrome';
import { clearLyricPrematches, lyricPrematchView } from '@/services/lyricPrematch';

// test/unit/playback/navidromeLyricMatch.test.ts
// A Navidrome song's lyric match when it plays (best lyric, else the first ready source's first hit) and the same
// match made ahead of time for the next song: kept in memory, written only when the song plays, never made for a song
// the server gave lyrics, one already matched online, or one excluded from matching.

const mocks = vi.hoisted(() => ({
    autoMatchBestLyric: vi.fn(),
    findNavidromeLyricFallback: vi.fn(),
    navidromeBestLyricMatchData: vi.fn(),
    getFromCacheWithMigration: vi.fn(),
    saveToCache: vi.fn(),
    hydrateNavidromeLyricPayload: vi.fn(),
    serverLyrics: null as { lines: unknown[]; isWordByWord: boolean } | null,
    lyricSettings: { autoUseBestLyric: true, preferredAlternativeLyricSource: 'amll' },
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({ autoMatchBestLyric: mocks.autoMatchBestLyric }));
vi.mock('@/components/app/playback/start/navidromeLyricFallback', () => ({ findNavidromeLyricFallback: mocks.findNavidromeLyricFallback }));
vi.mock('@/components/app/playback/start/navidromeBestLyricMatch', () => ({
    navidromeBestLyricMatchData: mocks.navidromeBestLyricMatchData,
    navidromeSongHasServerLyrics: async () => Boolean(mocks.serverLyrics),
}));
vi.mock('@/services/db', () => ({
    getFromCacheWithMigration: mocks.getFromCacheWithMigration,
    saveToCache: mocks.saveToCache,
}));
vi.mock('@/utils/appNavidromeLyrics', () => ({ hydrateNavidromeLyricPayload: mocks.hydrateNavidromeLyricPayload }));
vi.mock('@/services/navidromeService', () => ({ getNavidromeConfig: () => ({ serverUrl: 'https://navi.test' }) }));
vi.mock('@/stores/useLyricSettingsStore', () => ({ useLyricSettingsStore: { getState: () => mocks.lyricSettings } }));

import { matchNavidromeSongLyricsOnPlay, prematchNavidromeSongLyrics } from '@/components/app/playback/start/navidromeLyricMatch';

const lyrics = { lines: [{ fullText: 'Line', startTime: 0, endTime: 1, words: [] }], isWordByWord: true };

const carrier = (id = 'n1'): NavidromeSong => ({
    id,
    name: 'Song',
    artists: [{ id: 'a', name: 'Singer' }],
    album: { id: 'b', name: 'Album' },
    duration: 200000,
    isNavidrome: true,
    navidromeData: { id },
} as unknown as NavidromeSong);

const unified = (navidromeSong: NavidromeSong): SongResult => ({
    ...navidromeSong,
    navidromeData: navidromeSong,
    sourceRef: { kind: 'navidrome', mediaId: navidromeSong.navidromeData.id },
} as unknown as SongResult);

const best = { lyrics, source: 'qq', id: 'mid', song: { id: 'mid' } };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Navidrome lyric match, at play and ahead of time', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearLyricPrematches();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        mocks.serverLyrics = null;
        mocks.lyricSettings.autoUseBestLyric = true;
        mocks.getFromCacheWithMigration.mockResolvedValue(null);
        mocks.navidromeBestLyricMatchData.mockImplementation(async match => ({ matchedLyrics: match.lyrics, lyricsSource: 'online' }));
        mocks.findNavidromeLyricFallback.mockResolvedValue(null);
    });

    it('matches the next song at prefetch priority, stores nothing, and the play takes the match and stores it', async () => {
        mocks.autoMatchBestLyric.mockResolvedValue(best);
        const song = carrier();

        await prematchNavidromeSongLyrics(unified(song));
        await flush();

        expect(mocks.autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(mocks.autoMatchBestLyric.mock.calls[0][3]).toMatchObject({ fallbackPriority: 'prefetch' });
        expect(mocks.saveToCache).not.toHaveBeenCalled();

        const outcome = await matchNavidromeSongLyricsOnPlay(song);

        expect(mocks.autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(outcome).toMatchObject({ isAutoMatched: true, lyrics, autoMatchedLyrics: lyrics, matchedLyricsSource: 'qq' });
        expect(mocks.saveToCache).toHaveBeenCalledWith('navidrome_match_n1', expect.objectContaining({ matchedLyrics: lyrics }));
    });

    it('sends one request when the song starts playing while its prematch is under way', async () => {
        let answer!: (value: typeof best) => void;
        mocks.autoMatchBestLyric.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
        const song = carrier();

        await prematchNavidromeSongLyrics(unified(song));
        const played = matchNavidromeSongLyricsOnPlay(song);
        await flush();
        answer(best);

        await expect(played).resolves.toMatchObject({ isAutoMatched: true, lyrics });
        expect(mocks.autoMatchBestLyric).toHaveBeenCalledOnce();
    });

    it('matches at play as before when the prematch failed', async () => {
        mocks.autoMatchBestLyric.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(best);
        const song = carrier();

        await prematchNavidromeSongLyrics(unified(song));
        await flush();
        const outcome = await matchNavidromeSongLyricsOnPlay(song);

        expect(mocks.autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect(mocks.autoMatchBestLyric.mock.calls[1][3]).toMatchObject({ fallbackPriority: 'foreground' });
        expect(outcome).toMatchObject({ isAutoMatched: true, lyrics });
    });

    it('falls back to the first ready source\'s hit, at the same priority, and marks an instrumental best match', async () => {
        mocks.lyricSettings.autoUseBestLyric = false;
        mocks.findNavidromeLyricFallback.mockResolvedValue({ source: 'qq', song: { id: 'hit' }, lyrics: { lyrics, isPureMusic: false } });
        await prematchNavidromeSongLyrics(unified(carrier()));
        await flush();
        expect(mocks.findNavidromeLyricFallback.mock.calls[0][2]).toBe('prefetch');
        await expect(matchNavidromeSongLyricsOnPlay(carrier())).resolves.toMatchObject({
            isAutoMatched: true, lyrics, matchedLyricsSource: 'qq', matchedIsPureMusic: false,
        });
        expect(mocks.saveToCache).toHaveBeenCalledWith('navidrome_match_n1', expect.objectContaining({ matchedSongId: 'hit', matchedLyrics: lyrics }));

        mocks.lyricSettings.autoUseBestLyric = true;
        mocks.autoMatchBestLyric.mockResolvedValue({ isPureMusic: true });
        await expect(matchNavidromeSongLyricsOnPlay(carrier('n2'))).resolves.toMatchObject({
            isAutoMatched: true, lyrics: null, autoMatchedLyrics: null, matchedIsPureMusic: true,
        });
    });

    it('does not prematch a song the server gave lyrics, one matched online already, or one excluded from matching', async () => {
        mocks.serverLyrics = lyrics;
        await prematchNavidromeSongLyrics(unified(carrier('server')));
        mocks.serverLyrics = null;
        mocks.getFromCacheWithMigration.mockResolvedValueOnce({ lyricsSource: 'online', matchedLyrics: lyrics });
        await prematchNavidromeSongLyrics(unified(carrier('matched')));
        mocks.getFromCacheWithMigration.mockResolvedValueOnce({ noAutoMatch: true });
        await prematchNavidromeSongLyrics(unified(carrier('excluded')));
        mocks.getFromCacheWithMigration.mockResolvedValueOnce({ matchedIsPureMusic: true });
        await prematchNavidromeSongLyrics(unified(carrier('instrumental')));
        await flush();

        expect(mocks.autoMatchBestLyric).not.toHaveBeenCalled();
        expect(mocks.findNavidromeLyricFallback).not.toHaveBeenCalled();
        expect(lyricPrematchView()).toEqual([]);
    });
});
