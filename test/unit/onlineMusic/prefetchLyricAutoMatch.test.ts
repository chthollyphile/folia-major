import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AutoMatchModule from '@/utils/lyrics/autoMatchBestLyric';
import type { SongResult } from '@/types';

// test/unit/onlineMusic/prefetchLyricAutoMatch.test.ts
// The prefetch pass matches the next online song's lyrics ahead of time. It does not ask the match to search again
// without the album, as local and Navidrome songs do: an online song's album is its platform's own, and searching
// again could hold the song's start by up to one search timeout per source.

const mocks = vi.hoisted(() => ({
    autoMatch: vi.fn(),
    getLyrics: vi.fn(),
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', async importOriginal => ({
    ...await importOriginal<typeof AutoMatchModule>(),
    autoMatchBestLyric: (...args: unknown[]) => mocks.autoMatch(...args),
}));
vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getSongCacheWithLegacyMigration: async () => null,
    // The audio is in the media cache: the prefetch asks no source for an address.
    hasCachedSongAudio: async () => true,
}));
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        getLyrics: (...args: unknown[]) => mocks.getLyrics(...args),
        canPlaySong: () => true,
        canPlayExternally: () => false,
        isSourceSwitchedOn: () => true,
        prefersOwnWordByWordLyrics: () => false,
        getAlternateArtistName: async () => null,
        getLyricSearchAlias: async () => null,
    },
}));
vi.mock('@/utils/onlineLyricsState', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadOnlineLyricsState: async () => null,
}));
vi.mock('@/services/db', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    saveToCache: async () => undefined,
}));
vi.mock('@/services/automix/profileService', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ensureTrackProfile: () => {},
    setAnalysisScope: () => {},
}));

import { resetCachedPlaybackLyricsRefreshes } from '@/services/onlineMusic/cachedPlaybackLyrics';
import { clearPrefetchRuntime, prefetchNearbySongs } from '@/services/prefetchService';
import { useLyricSettingsStore } from '@/stores/useLyricSettingsStore';

const songOf = (id: string): SongResult => ({
    id, name: id, artists: [{ id: 1, name: 'Artist' }], album: { id: 1, name: 'Album' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: id },
});
const playing = songOf('PLAYING');
const next = songOf('NEXT');

describe('the prefetch pass matching an online song\'s lyrics', () => {
    beforeEach(() => {
        clearPrefetchRuntime();
        resetCachedPlaybackLyricsRefreshes();
        vi.clearAllMocks();
        useLyricSettingsStore.setState({ autoUseBestLyric: true });
        mocks.getLyrics.mockResolvedValue({ lyrics: null, isPureMusic: false });
        mocks.autoMatch.mockResolvedValue(null);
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

    it('does not ask the match to search again without the album', async () => {
        await prefetchNearbySongs(playing, [playing, next], 'high');
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.autoMatch).toHaveBeenCalledOnce();
        const [title, , , options] = mocks.autoMatch.mock.calls[0];
        expect(title).toBe('NEXT');
        expect(options).toMatchObject({ album: 'Album' });
        expect(options.retryWithoutAlbum).not.toBe(true);
    });

    it('continues cross-source matching when own getLyrics throws', async () => {
        const matched = {
            lines: [{ startTime: 0, endTime: 1, fullText: 'matched', words: [] }],
            isWordByWord: false,
        };
        mocks.getLyrics.mockRejectedValueOnce(new Error('kugou network error'));
        mocks.autoMatch.mockResolvedValueOnce({ lyrics: matched, source: 'qq', id: 'qq-1' });

        await prefetchNearbySongs(playing, [playing, next], 'high');
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.autoMatch).toHaveBeenCalledOnce();
        const [, , , options] = mocks.autoMatch.mock.calls[0];
        expect(options.songHasLyrics).toBe(false);
        expect(options.providerCandidate).toBeUndefined();
    });
});
