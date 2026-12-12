// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/onlineMusic/cachedPlaybackLyricsController.test.ts
// The playback controller reads the playing online song's cached lyrics the way the other playback paths do
// (readCachedPlaybackLyrics): putting the song's own lyrics back (the lyric window's "clear") over an entry saved
// before chorus origins (#1333) shows the lyrics fetched again, not the old chorus marks.

const mocks = vi.hoisted(() => {
    const entries = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        value: {
            getItem: (key: string) => (entries.has(key) ? entries.get(key)! : null),
            setItem: (key: string, value: string) => { entries.set(key, String(value)); },
            removeItem: (key: string) => { entries.delete(key); },
            clear: () => { entries.clear(); },
            key: (index: number) => Array.from(entries.keys())[index] ?? null,
            get length() { return entries.size; },
        },
        configurable: true,
        writable: true,
    });
    return { cached: vi.fn(), save: vi.fn() };
});

vi.mock('@/services/db', () => ({
    getFromCache: async () => null,
    saveToCache: (...args: unknown[]) => mocks.save(...args),
    removeFromCache: async () => {},
    getLocalSong: async () => null,
    getLocalSongs: async () => [],
    saveLocalSong: async () => {},
    saveLocalSongs: async () => {},
    getSessionData: async () => ({}),
    clearSession: async () => {},
    getCacheEntriesByPrefix: async () => [],
    getFromCacheWithMigration: async () => null,
}));
vi.mock('@/services/onlineMusic/resourceCache', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getSongCacheWithLegacyMigration: (...args: unknown[]) => mocks.cached(...args),
}));

import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useLibraryPlaybackController } from '@/components/app/playback/start/useLibraryPlaybackController';
import { resetCachedPlaybackLyricsRefreshes } from '@/services/onlineMusic/cachedPlaybackLyrics';
import { omni } from '@/services/onlineMusic/omni';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { Line, LyricData, SongResult } from '@/types';
import { ensureLyricDataRenderHints } from '@/utils/lyrics/renderHints';

const song: SongResult = {
    id: 'HASH', name: 'Song', artists: [], album: { id: 1, name: 'Album' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: 'HASH' },
};

const line = (startTime: number, extra: Partial<Line> = {}): Line => ({
    startTime, endTime: startTime + 4, fullText: `l${startTime}`, words: [{ text: `l${startTime}`, startTime, endTime: startTime + 4 }], ...extra,
});
const lyricsOf = (lines: Line[]): LyricData => ensureLyricDataRenderHints({ lines, isWordByWord: false })!;

const stale = lyricsOf([line(0), line(4, { isChorus: true, chorusEffect: 'bars' })]);
const fresh = lyricsOf([line(0), line(4, { isChorus: true, chorusEffect: 'bars', chorusOrigin: 'source' })]);

type Controller = { handleClearOnlineLyricsState: () => Promise<void> };

const setLyrics = vi.fn();
let controller: Controller;
let root: Root;

const Probe: React.FC = () => {
    const anyRef = useRef<unknown>(null);
    const lyricsLoadingWrites = useRef(0);
    controller = useLibraryPlaybackController({
        likedSongIds: new Set<string>(),
        setLyrics,
        setIsLyricsLoading: () => {},
        setLikedSongIds: () => {},
        navigateToPlaybackView: () => {},
        persistLastPlaybackCache: async () => {},
        restoreCachedThemeForSong: async () => {},
        interruptStagePlaybackForMainTransition: () => null,
        blobUrlRef: anyRef,
        shouldAutoPlayRef: anyRef,
        currentSongRef: anyRef,
        currentOnlineAudioUrlFetchedAtRef: anyRef,
        lyricsLoadingWritesRef: lyricsLoadingWrites,
    } as never) as unknown as Controller;
    return null;
};

beforeEach(async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    resetCachedPlaybackLyricsRefreshes();
    vi.clearAllMocks();
    mocks.save.mockResolvedValue(undefined);
    for (const method of ['log', 'info', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
    usePlaybackStore.setState({ currentSong: song, playQueue: [song], lyrics: null });
    root = createRoot(document.createElement('div'));
    await act(async () => { root.render(React.createElement(Probe)); });
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    usePlaybackStore.setState({ currentSong: null, playQueue: [], lyrics: null });
    vi.restoreAllMocks();
});

describe('the playback controller and lyrics cached before chorus origins', () => {
    it('shows an old cached entry fetched again when the song goes back to its own lyrics', async () => {
        mocks.cached.mockResolvedValue(stale);
        const getLyrics = vi.spyOn(omni, 'getLyrics').mockResolvedValue({ lyrics: fresh, isPureMusic: false } as never);

        await act(async () => { await controller.handleClearOnlineLyricsState(); });

        expect(getLyrics).toHaveBeenCalledTimes(1);
        expect(mocks.save).toHaveBeenCalledWith('lyric_online:kugou:HASH', expect.objectContaining({ lines: expect.any(Array) }));
        expect(setLyrics).toHaveBeenCalledTimes(1);
        expect((setLyrics.mock.calls[0][0] as LyricData).lines[1]).toMatchObject({ chorusOrigin: 'source' });
    });

    it('shows a current cached entry as it is, without asking the source', async () => {
        mocks.cached.mockResolvedValue(fresh);
        const getLyrics = vi.spyOn(omni, 'getLyrics');

        await act(async () => { await controller.handleClearOnlineLyricsState(); });

        expect(getLyrics).not.toHaveBeenCalled();
        expect(setLyrics).toHaveBeenCalledWith(fresh);
    });
});
