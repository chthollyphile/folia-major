// @vitest-environment jsdom
import React, { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LocalTab from '@/components/panelTab/LocalTab';
import i18n from '@/i18n/config';
import { getLocalSong } from '@/services/db';
import { isLocalSongLyricSearchStopped } from '@/services/localLyricsMatch';
import { notifyLocalLyricSearchStopChanged } from '@/services/localMusicEvents';
import { setActiveLocalLyricsSource } from '@/stores/usePlaybackStore';
import { useLyricSettingsStore } from '@/stores/useLyricSettingsStore';
import type { LocalSong, UnifiedSong } from '@/types';

// test/unit/player-panel/localTabSearchStopped.test.ts
// The local tab names a song with no lyrics whose automatic lyric search stopped after misses in a row ("not found ·
// automatic search stopped"), with how to resume as its tooltip: as the lone lyrics row and under a choice of several.
// It reads again when the stop changes (stopped, or let go), when the sources taking part in lyric matching change,
// and when "best lyric" is turned on or off: what the song would ask then is not what it asked.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/services/db', () => ({ getLocalSong: vi.fn() }));
vi.mock('@/services/localLibraryEntityRepository', () => ({ getLocalLibraryAssignment: vi.fn(async () => undefined) }));
vi.mock('@/services/localLyricsMatch', () => ({ isLocalSongLyricSearchStopped: vi.fn() }));
// The sources taking part in lyric matching, as a store the test changes.
const lyricSources = vi.hoisted(() => {
    let ready = ['qq'];
    const listeners = new Set<() => void>();
    return {
        get: () => ready,
        set: (next: string[]) => { ready = next; listeners.forEach(listener => listener()); },
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
});
vi.mock('@/hooks/useCrossSourceParticipants', () => ({
    useCrossSourceParticipants: () => ({ ready: useSyncExternalStore(lyricSources.subscribe, lyricSources.get), skipped: [] }),
}));

const record = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'a',
    fileName: 'a.mp3',
    filePath: 'Library/a.mp3',
    title: 'a',
    titleOrigin: 'import',
    importedMetadata: { title: 'a', titleSource: 'filename', artistNames: [] },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/mpeg',
    addedAt: 1,
    ...patch,
});

const playing = {
    id: 'a', name: 'a', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId: 'a' }, sourceRef: { kind: 'local', mediaId: 'a' },
} as unknown as UnifiedSong;

let root: Root | null = null;
let host: HTMLElement | null = null;

const render = () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(React.createElement(LocalTab, {
        currentSong: playing,
        onMatchOnline: () => {},
        onUpdateLocalLyrics: async () => true,
        onChangeLyricsSource: () => {},
        replayGainMode: 'off',
        onChangeReplayGainMode: () => {},
        lyricTimelineOffsetMs: 0,
        onLyricTimelineOffsetChange: () => {},
        isDaylight: false,
    })));
};
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const stoppedLabel = () => Array.from(host!.querySelectorAll('span'))
    .find(span => span.textContent === i18n.t('localMusic.lyricOriginSearchStopped'));

beforeEach(() => {
    vi.mocked(getLocalSong).mockReset();
    vi.mocked(isLocalSongLyricSearchStopped).mockReset();
    act(() => setActiveLocalLyricsSource(null));
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('the local tab on a song whose lyric search stopped', () => {
    it('says so with how to resume as the tooltip, and reads again when it is let go', async () => {
        vi.mocked(getLocalSong).mockResolvedValue(record());
        vi.mocked(isLocalSongLyricSearchStopped).mockResolvedValue(true);
        render();
        await settle();
        expect(stoppedLabel()?.title).toBe(i18n.t('localMusic.lyricOriginSearchStoppedHint'));

        vi.mocked(isLocalSongLyricSearchStopped).mockResolvedValue(false);
        act(() => notifyLocalLyricSearchStopChanged(['a']));
        await settle();
        expect(stoppedLabel()).toBeUndefined();
        expect(host!.textContent).toContain(i18n.t('localMusic.statusNone'));
    });

    it('reads again when a source joins or leaves, and when "best lyric" is turned on or off', async () => {
        vi.mocked(getLocalSong).mockResolvedValue(record());
        vi.mocked(isLocalSongLyricSearchStopped).mockResolvedValue(true);
        render();
        await settle();
        expect(stoppedLabel()).toBeDefined();
        const reads = () => vi.mocked(isLocalSongLyricSearchStopped).mock.calls.length;
        const before = reads();

        // A source joins: the song would ask it, and searches again.
        vi.mocked(isLocalSongLyricSearchStopped).mockResolvedValue(false);
        act(() => lyricSources.set(['qq', 'kugou']));
        await settle();
        expect(reads()).toBe(before + 1);
        expect(stoppedLabel()).toBeUndefined();

        const bestLyric = useLyricSettingsStore.getState().autoUseBestLyric;
        vi.mocked(isLocalSongLyricSearchStopped).mockResolvedValue(true);
        act(() => useLyricSettingsStore.setState({ autoUseBestLyric: !bestLyric }));
        await settle();
        expect(reads()).toBe(before + 2);
        expect(stoppedLabel()).toBeDefined();
        act(() => useLyricSettingsStore.setState({ autoUseBestLyric: bestLyric }));
        act(() => lyricSources.set(['qq']));
    });

    it('says so under a choice of several lyric sources too, with the same tooltip', async () => {
        vi.mocked(getLocalSong).mockResolvedValue(record({
            hasLocalLyrics: true, localLyricsContent: '[00:01.00]la', hasEmbeddedLyrics: true, embeddedLyricsContent: '[00:01.00]la',
        }));
        vi.mocked(isLocalSongLyricSearchStopped).mockResolvedValue(true);
        // The online source chosen, and nothing matched there.
        act(() => setActiveLocalLyricsSource('online'));
        render();
        await settle();
        expect(stoppedLabel()?.title).toBe(i18n.t('localMusic.lyricOriginSearchStoppedHint'));
    });
});
