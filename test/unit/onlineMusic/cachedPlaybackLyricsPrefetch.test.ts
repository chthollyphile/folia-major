import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Line, LyricData, SongResult } from '@/types';
import { ensureLyricDataRenderHints } from '@/utils/lyrics/renderHints';

// test/unit/onlineMusic/cachedPlaybackLyricsPrefetch.test.ts
// The prefetch pass reads a song's cached lyrics the way the playback paths do (readCachedPlaybackLyrics): an entry
// saved before chorus origins (#1333) is fetched again, so the next song does not start with the old chorus marks.

const mocks = vi.hoisted(() => ({
    cached: vi.fn(),
    getLyrics: vi.fn(),
    save: vi.fn(),
}));

vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getSongCacheWithLegacyMigration: (...args: unknown[]) => mocks.cached(...args),
    // The audio is in the media cache: the prefetch asks no source for an address.
    hasCachedSongAudio: async () => true,
}));
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        getLyrics: (...args: unknown[]) => mocks.getLyrics(...args),
        canPlaySong: () => true,
        canPlayExternally: () => false,
        isSourceSwitchedOn: () => true,
    },
}));
vi.mock('@/utils/onlineLyricsState', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadOnlineLyricsState: async () => null,
}));
vi.mock('@/services/db', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    saveToCache: (...args: unknown[]) => mocks.save(...args),
}));
vi.mock('@/services/automix/profileService', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ensureTrackProfile: () => {},
    setAnalysisScope: () => {},
}));

import { resetCachedPlaybackLyricsRefreshes } from '@/services/onlineMusic/cachedPlaybackLyrics';
import { clearPrefetchRuntime, getPrefetchedData, prefetchNearbySongs } from '@/services/prefetchService';

const songOf = (id: string): SongResult => ({
    id, name: id, artists: [], album: { id: 1, name: 'Album' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: id },
});
const playing = songOf('PLAYING');
const next = songOf('NEXT');

const line = (startTime: number, extra: Partial<Line> = {}): Line => ({
    startTime, endTime: startTime + 4, fullText: `l${startTime}`, words: [{ text: `l${startTime}`, startTime, endTime: startTime + 4 }], ...extra,
});
const lyricsOf = (lines: Line[]): LyricData => ensureLyricDataRenderHints({ lines, isWordByWord: false })!;

const stale = lyricsOf([line(0), line(4, { isChorus: true, chorusEffect: 'bars' })]);
const fresh = lyricsOf([line(0), line(4, { isChorus: true, chorusEffect: 'bars', chorusOrigin: 'source' })]);

describe('the prefetch pass and lyrics cached before chorus origins', () => {
    beforeEach(() => {
        clearPrefetchRuntime();
        resetCachedPlaybackLyricsRefreshes();
        vi.clearAllMocks();
        mocks.save.mockResolvedValue(undefined);
        vi.useFakeTimers();
        // No requestIdleCallback: the pass takes its timer path.
        vi.stubGlobal('window', {});
        for (const method of ['log', 'info', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
    });
    afterEach(() => {
        clearPrefetchRuntime();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('fetches an old cached entry again and keeps the new lyrics for the next song', async () => {
        mocks.cached.mockResolvedValue(stale);
        mocks.getLyrics.mockResolvedValue({ lyrics: fresh, isPureMusic: false });

        await prefetchNearbySongs(playing, [playing, next], 'high');
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.getLyrics).toHaveBeenCalledTimes(1);
        expect(mocks.save).toHaveBeenCalledWith('lyric_online:kugou:NEXT', expect.objectContaining({ lines: expect.any(Array) }));
        expect(getPrefetchedData(next, 'high')?.lyrics?.lines[1]).toMatchObject({ chorusOrigin: 'source' });
    });

    it('takes a current cached entry as it is, without asking the source', async () => {
        mocks.cached.mockResolvedValue(fresh);

        await prefetchNearbySongs(playing, [playing, next], 'high');
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.getLyrics).not.toHaveBeenCalled();
        expect(getPrefetchedData(next, 'high')?.lyrics).toBe(fresh);
    });
});
