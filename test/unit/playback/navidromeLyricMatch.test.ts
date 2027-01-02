import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { NavidromeSong } from '@/types/navidrome';
import { clearLyricPrematches, lyricPrematchView } from '@/services/lyricPrematch';
import type * as NavidromeBestLyricMatch from '@/components/app/playback/start/navidromeBestLyricMatch';

// test/unit/playback/navidromeLyricMatch.test.ts
// A Navidrome song's lyric match when it plays (best lyric, else the first ready source's first hit) and the same
// match made ahead of time for the next song: kept in memory, written only when the song plays, never made for a song
// the server gave lyrics (judged as the play judges), one already matched online, or one excluded from matching. Only
// a hit is handed to the play, and only one made for the same inputs (tags, lyric settings, sources taking part).

const mocks = vi.hoisted(() => ({
    autoMatchBestLyric: vi.fn(),
    findNavidromeLyricFallback: vi.fn(),
    navidromeBestLyricMatchData: vi.fn(),
    getFromCacheWithMigration: vi.fn(),
    saveToCache: vi.fn(),
    hydrateNavidromeLyricPayload: vi.fn(),
    serverLyrics: null as { lines: unknown[]; isWordByWord: boolean } | null,
    lyricSettings: { autoUseBestLyric: true, preferredAlternativeLyricSource: 'amll' },
    lyricSources: ['qq'] as string[],
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({ autoMatchBestLyric: mocks.autoMatchBestLyric }));
vi.mock('@/components/app/playback/start/navidromeLyricFallback', () => ({ findNavidromeLyricFallback: mocks.findNavidromeLyricFallback }));
// The real judgment of the server's lyrics (it reads them through the stand-in below); the match data is a stand-in.
vi.mock('@/components/app/playback/start/navidromeBestLyricMatch', async importOriginal => ({
    ...await importOriginal<typeof NavidromeBestLyricMatch>(),
    navidromeBestLyricMatchData: mocks.navidromeBestLyricMatchData,
}));
vi.mock('@/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: mocks.lyricSources, skipped: [] }),
}));
vi.mock('@/services/db', () => ({
    getFromCacheWithMigration: mocks.getFromCacheWithMigration,
    saveToCache: mocks.saveToCache,
}));
vi.mock('@/utils/appNavidromeLyrics', () => ({
    hydrateNavidromeLyricPayload: mocks.hydrateNavidromeLyricPayload,
    resolvePreferredNavidromeLyrics: async () => mocks.serverLyrics,
}));
vi.mock('@/services/navidromeService', () => ({ getNavidromeConfig: () => ({ serverUrl: 'https://navi.test' }) }));
vi.mock('@/stores/useLyricSettingsStore', () => ({ useLyricSettingsStore: { getState: () => mocks.lyricSettings } }));

import {
    matchNavidromeSongLyricsOnPlay,
    prematchNavidromeSongLyrics,
    readNavidromeSongOwnLyrics,
} from '@/components/app/playback/start/navidromeLyricMatch';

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
        mocks.lyricSettings.preferredAlternativeLyricSource = 'amll';
        mocks.lyricSources = ['qq'];
        mocks.getFromCacheWithMigration.mockResolvedValue(null);
        mocks.navidromeBestLyricMatchData.mockImplementation(async match => ({ matchedLyrics: match.lyrics, lyricsSource: 'online' }));
        mocks.findNavidromeLyricFallback.mockResolvedValue(null);
    });

    // A library song's album is its own tag, not the platform's: a source is searched again without it (autoMatchBestLyric).
    it('asks the match to search again without the album, at play and ahead of time', async () => {
        mocks.autoMatchBestLyric.mockResolvedValue(null);
        await prematchNavidromeSongLyrics(unified(carrier()));
        await flush();
        await matchNavidromeSongLyricsOnPlay(carrier('n2'));
        expect(mocks.autoMatchBestLyric).toHaveBeenCalledTimes(2);
        for (const call of mocks.autoMatchBestLyric.mock.calls) expect(call[3]).toMatchObject({ retryWithoutAlbum: true });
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

        mocks.lyricSettings.autoUseBestLyric = false;
        mocks.saveToCache.mockClear();
        mocks.findNavidromeLyricFallback.mockResolvedValueOnce({
            source: 'qq',
            song: { id: 'pure' },
            lyrics: { lyrics: { lines: [{ fullText: '此歌曲为没有填词的纯音乐，请您欣赏', startTime: 0, endTime: 5, words: [] }], isWordByWord: false }, isPureMusic: true },
        });
        await expect(matchNavidromeSongLyricsOnPlay(carrier('n3'))).resolves.toMatchObject({
            isAutoMatched: true, lyrics: null, autoMatchedLyrics: null, matchedLyricsSource: 'qq', matchedIsPureMusic: true,
        });
        expect(mocks.saveToCache).toHaveBeenCalledWith('navidrome_match_n3', expect.objectContaining({
            matchedSongId: 'pure', matchedLyrics: undefined, matchedIsPureMusic: true,
        }));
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

    it('asks again at play when the prematch found nothing: a source may have been out of reach for a moment', async () => {
        mocks.autoMatchBestLyric.mockResolvedValueOnce(null).mockResolvedValueOnce(best);
        const song = carrier();
        await prematchNavidromeSongLyrics(unified(song));
        await flush();
        expect(lyricPrematchView()).toEqual([]);

        await expect(matchNavidromeSongLyricsOnPlay(song)).resolves.toMatchObject({ isAutoMatched: true, lyrics });
        expect(mocks.autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect(mocks.autoMatchBestLyric.mock.calls[1][3]).toMatchObject({ fallbackPriority: 'foreground' });
    });

    it('matches again at play when the lyric settings or the sources taking part changed since the prematch', async () => {
        mocks.autoMatchBestLyric.mockResolvedValue(best);
        const changes: Array<() => void> = [
            () => { mocks.lyricSettings.preferredAlternativeLyricSource = 'qq'; },
            () => { mocks.lyricSettings.autoUseBestLyric = false; },
            () => { mocks.lyricSources = ['kugou']; },
        ];
        for (const [index, change] of changes.entries()) {
            mocks.lyricSettings.autoUseBestLyric = true;
            mocks.lyricSettings.preferredAlternativeLyricSource = 'amll';
            mocks.lyricSources = ['qq'];
            mocks.autoMatchBestLyric.mockClear();
            mocks.findNavidromeLyricFallback.mockClear();
            const song = carrier(`n${index}`);
            await prematchNavidromeSongLyrics(unified(song));
            await flush();
            change();
            await matchNavidromeSongLyricsOnPlay(song);
            expect(mocks.autoMatchBestLyric.mock.calls.length + mocks.findNavidromeLyricFallback.mock.calls.length).toBe(2);
        }
    });

    it('judges the server\'s lyrics as the play does: any lyrics the server gave keep the match from being made', async () => {
        // Lyrics the server gave with no line of text: the play shows them and matches nothing.
        mocks.serverLyrics = { lines: [], isWordByWord: false };
        const song = carrier('empty-lines');
        await expect(readNavidromeSongOwnLyrics({ serverUrl: 'https://navi.test' } as never, song, null)).resolves.toBe(mocks.serverLyrics);

        await prematchNavidromeSongLyrics(unified(song));
        await flush();
        expect(mocks.autoMatchBestLyric).not.toHaveBeenCalled();
        expect(lyricPrematchView()).toEqual([]);
    });

    it('fetches the server\'s lyrics onto the song before it reads them', async () => {
        mocks.hydrateNavidromeLyricPayload.mockImplementationOnce(async () => { mocks.serverLyrics = lyrics; });
        await expect(readNavidromeSongOwnLyrics({ serverUrl: 'https://navi.test' } as never, carrier(), null)).resolves.toBe(lyrics);
        expect(mocks.hydrateNavidromeLyricPayload).toHaveBeenCalledOnce();
    });
});
