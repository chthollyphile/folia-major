// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AutoMatchModule from '@/utils/lyrics/autoMatchBestLyric';
import type * as OmniModule from '@/services/onlineMusic/omni';
import type * as OnlineLyricsStateModule from '@/utils/onlineLyricsState';
import type { LyricData, OnlineLyricsState, SongResult } from '@/types';

// test/unit/playback/onlineLyricsErrorResilience.test.ts
// Verifies the playback controller handles provider getLyrics errors without throwing unhandled rejections,
// showing false failure toasts, or aborting cross-source best-lyric matching.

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
    return {
        getLyrics: vi.fn(),
        autoMatch: vi.fn(),
        loadOnlineLyricsState: vi.fn<(song: SongResult) => Promise<OnlineLyricsState | null>>(),
        saveOnlineLyricsState: vi.fn<(song: SongResult, state: OnlineLyricsState) => Promise<void>>(async () => undefined),
        removeFromCache: vi.fn<(key: string) => Promise<void>>(async () => undefined),
    };
});

vi.mock('@/services/db', () => ({
    getFromCache: async () => null,
    saveToCache: async () => undefined,
    removeFromCache: (key: string) => mocks.removeFromCache(key),
    getLocalSong: async () => null,
    getLocalSongs: async () => [],
    saveLocalSong: async () => undefined,
    saveLocalSongs: async () => undefined,
    getSessionData: async () => ({}),
    clearSession: async () => undefined,
    getCacheEntriesByPrefix: async () => [],
    getFromCacheWithMigration: async () => null,
}));

vi.mock('@/services/onlineMusic/cachedPlaybackLyrics', () => ({
    readCachedPlaybackLyrics: async () => null,
}));

vi.mock('@/services/prefetchService', () => ({
    getPrefetchedData: () => null,
    prefetchNearbySongs: () => undefined,
}));

vi.mock('@/services/onlineMusic/omni', async importOriginal => {
    const actual = await importOriginal<typeof OmniModule>();
    return {
        ...actual,
        omni: {
            ...actual.omni,
            getLyrics: (...args: unknown[]) => mocks.getLyrics(...args),
            getAlternateArtistName: async () => null,
            getLyricSearchAlias: async () => null,
        },
    };
});

vi.mock('@/utils/lyrics/autoMatchBestLyric', async importOriginal => ({
    ...(await importOriginal<typeof AutoMatchModule>()),
    autoMatchBestLyric: (...args: unknown[]) => mocks.autoMatch(...args),
}));

vi.mock('@/utils/onlineLyricsState', async importOriginal => ({
    ...(await importOriginal<typeof OnlineLyricsStateModule>()),
    loadOnlineLyricsState: (song: SongResult) => mocks.loadOnlineLyricsState(song),
    saveOnlineLyricsState: (song: SongResult, state: OnlineLyricsState) => mocks.saveOnlineLyricsState(song, state),
}));

import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { makeSongCurrent } from '@/components/app/playback/currentSong';
import { useLibraryPlaybackController } from '@/components/app/playback/start/useLibraryPlaybackController';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { OnlineProviderError } from '@/types/onlineMusic';

const onlineSong: SongResult = {
    id: 'kg-hash-1',
    name: 'Test Song',
    artists: [{ id: 1, name: 'Test Artist' }],
    album: { id: 1, name: 'Test Album' },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: 'kg-hash-1' },
};

const shownLyrics: LyricData = {
    lines: [{ startTime: 0, endTime: 1, fullText: 'shown line', words: [] }],
    isWordByWord: false,
};

const matchedLyrics: LyricData = {
    lines: [{ startTime: 0, endTime: 1, fullText: 'matched line', words: [] }],
    isWordByWord: false,
};

type Controller = {
    loadCurrentSongLyricPreview: () => Promise<LyricData | null>;
    handleChangeOnlineLyricsSource: (source: 'online' | 'imported') => Promise<void>;
    handleOnlineLyricMatchComplete: (matchedFor: SongResult) => Promise<void>;
    handleClearOnlineLyricsState: () => Promise<void>;
    handleAutoMatchBestLyricForCurrentSong: () => Promise<boolean>;
};

let controller: Controller;
let root: Root;
const setLyricsSpy = vi.fn<(nextLyrics: LyricData | null) => void>();

const Probe: React.FC = () => {
    const blobUrlRef = useRef<string | null>(null);
    const shouldAutoPlayRef = useRef<boolean>(false);
    const currentOnlineAudioUrlFetchedAtRef = useRef<number | null>(null);
    const pendingResumeTimeRef = useRef<number | null>(null);
    const lastAudioRecoverySourceRef = useRef<string | null>(null);
    const lyricsLoadingWrites = useRef(0);
    controller = useLibraryPlaybackController({
        setLyrics: next => {
            setLyricsSpy(next);
            usePlaybackStore.setState({ lyrics: next });
        },
        setIsLyricsLoading: () => undefined,
        lyricsLoadingWritesRef: lyricsLoadingWrites,
        navigateToPlaybackView: () => undefined,
        persistLastPlaybackCache: async () => undefined,
        restoreCachedThemeForSong: async () => undefined,
        interruptStagePlaybackForMainTransition: () => null,
        blobUrlRef,
        shouldAutoPlayRef,
        currentOnlineAudioUrlFetchedAtRef,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
    }) as unknown as Controller;
    return null;
};

describe('online lyric controller resilience when omni.getLyrics throws', () => {
    beforeEach(async () => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.clearAllMocks();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        mocks.getLyrics.mockRejectedValue(new OnlineProviderError('network', 'kugou failed', 'kugou'));
        mocks.loadOnlineLyricsState.mockResolvedValue(null);
        mocks.autoMatch.mockResolvedValue(null);
        makeSongCurrent(onlineSong);
        usePlaybackStore.setState({ lyrics: shownLyrics, playQueue: [onlineSong] });
        useStatusMessageStore.setState({ message: null });
        root = createRoot(document.createElement('div'));
        await act(async () => { root.render(React.createElement(Probe)); });
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        vi.restoreAllMocks();
    });

    it('falls back to shown lyrics in loadCurrentSongLyricPreview without rejecting', async () => {
        let preview: LyricData | null = null;
        await act(async () => {
            preview = await controller.loadCurrentSongLyricPreview();
        });
        expect(preview).toEqual(shownLyrics);
    });

    it('completes handleChangeOnlineLyricsSource cleanly without showing an error toast', async () => {
        await act(async () => {
            await controller.handleChangeOnlineLyricsSource('online');
        });
        expect(setLyricsSpy).toHaveBeenCalledWith(shownLyrics);
        expect(useStatusMessageStore.getState().message?.type).toBe('success');
    });

    it('completes handleOnlineLyricMatchComplete cleanly with the matched override without calling omni.getLyrics', async () => {
        const overrideState: OnlineLyricsState = {
            lyricsSource: 'online',
            hasOnlineOverride: true,
            onlineOverrideLyrics: matchedLyrics,
            matchedLyricsSource: 'qq',
            matchedSongId: 'qq-1',
        };
        mocks.loadOnlineLyricsState.mockResolvedValueOnce(overrideState);

        await act(async () => {
            await controller.handleOnlineLyricMatchComplete(onlineSong);
        });

        expect(mocks.getLyrics).not.toHaveBeenCalled();
        expect(setLyricsSpy).toHaveBeenCalledWith(matchedLyrics);
        expect(useStatusMessageStore.getState().message?.type).toBe('success');
    });

    it('catches unexpected state-load errors in handleOnlineLyricMatchComplete without rejecting', async () => {
        mocks.loadOnlineLyricsState.mockRejectedValueOnce(new Error('idb unavailable'));

        await expect(act(async () => {
            await controller.handleOnlineLyricMatchComplete(onlineSong);
        })).resolves.toBeUndefined();

        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('clears manual lyrics cleanly in handleClearOnlineLyricsState even when provider getLyrics fails', async () => {
        await act(async () => {
            await controller.handleClearOnlineLyricsState();
        });
        expect(mocks.removeFromCache).toHaveBeenCalledOnce();
        expect(setLyricsSpy).toHaveBeenCalledWith(null);
        expect(useStatusMessageStore.getState().message?.type).toBe('success');
    });

    it('continues cross-source auto-match in handleAutoMatchBestLyricForCurrentSong when own getLyrics fails', async () => {
        mocks.autoMatch.mockResolvedValueOnce({ lyrics: matchedLyrics, source: 'qq', id: 'qq-1' });

        let matched = false;
        await act(async () => {
            matched = await controller.handleAutoMatchBestLyricForCurrentSong();
        });

        expect(matched).toBe(true);
        expect(mocks.autoMatch).toHaveBeenCalledWith('Test Song', 'Test Artist', 180_000, expect.objectContaining({
            songHasLyrics: false,
            providerCandidate: undefined,
        }));
        expect(setLyricsSpy).toHaveBeenCalledWith(matchedLyrics);
        expect(useStatusMessageStore.getState().message?.type).toBe('success');
    });
});
