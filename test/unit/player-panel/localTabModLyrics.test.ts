// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LocalTab from '@/components/panelTab/LocalTab';
import { supplyLyricsAfterEmptyLoad } from '@/components/app/playback/createLyricsSetter';
import i18n from '@/i18n/config';
import { getLocalSong } from '@/services/db';
import { installLyricsTransformHook, rerunLyricsTransform } from '@/services/hostExtensionHooks';
import { setActiveLocalLyricsSource, setLyricsState, usePlaybackStore } from '@/stores/usePlaybackStore';
import type { LocalSong, LyricData, UnifiedSong } from '@/types';

// test/unit/player-panel/localTabModLyrics.test.ts
// A local song whose lyric load ended with none can get lyrics from a mod afterwards (lyrics.transform on an empty
// base, at the end of the load or on folium.lyrics.refresh()). The local tab's lyrics row then names the mod as where
// they come from, not "none", and goes back to "none" when they are gone.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/services/db', () => ({ getLocalSong: vi.fn() }));
vi.mock('@/services/localLibraryEntityRepository', () => ({ getLocalLibraryAssignment: vi.fn(async () => undefined) }));

const record: LocalSong = {
    id: 'a',
    fileName: 'a.flac',
    filePath: 'Library/a.flac',
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded', albumName: 'Tag Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
};

const playing = {
    id: 'a', name: 'Tag Title', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId: 'a' }, sourceRef: { kind: 'local', mediaId: 'a' },
} as unknown as UnifiedSong;

const modLine = { startTime: 0, endTime: 1, fullText: 'from the mod', words: [] };
/** A mod that has lyrics for the song only once it fetched them. */
let modHasLyrics = false;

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
/** What the lyrics row (the tab's first) says the lyrics come from. */
const lyricOrigin = () => host!.querySelector('[role="group"] .ml-auto')?.textContent;

beforeEach(() => {
    modHasLyrics = false;
    vi.mocked(getLocalSong).mockResolvedValue(record);
    installLyricsTransformHook((lyrics: LyricData) => (
        modHasLyrics && lyrics.lines.length === 0 ? { ...lyrics, lines: [modLine] } as LyricData : lyrics
    ));
    // The load ended with no lyrics and no source.
    act(() => {
        setLyricsState(null);
        setActiveLocalLyricsSource(null);
    });
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    installLyricsTransformHook(null);
});

describe('the local tab names lyrics a mod supplied after an empty load', () => {
    it('says the mod, not none, when they come at the end of the load', async () => {
        render();
        await settle();
        expect(lyricOrigin()).toBe(i18n.t('localMusic.statusNone'));

        modHasLyrics = true;
        act(() => supplyLyricsAfterEmptyLoad());
        expect(usePlaybackStore.getState().lyrics?.lines.map(line => line.fullText)).toEqual(['from the mod']);
        expect(lyricOrigin()).toBe(i18n.t('localMusic.lyricOriginMod'));
    });

    it('says the mod when they come later, on a refresh, and none again once they are gone', async () => {
        render();
        await settle();
        act(() => supplyLyricsAfterEmptyLoad());
        expect(lyricOrigin()).toBe(i18n.t('localMusic.statusNone'));

        // folium.lyrics.refresh() once the mod has fetched them (hostActions.refreshLyrics).
        modHasLyrics = true;
        act(() => setLyricsState(rerunLyricsTransform(usePlaybackStore.getState().lyrics)));
        expect(lyricOrigin()).toBe(i18n.t('localMusic.lyricOriginMod'));

        modHasLyrics = false;
        act(() => setLyricsState(rerunLyricsTransform(usePlaybackStore.getState().lyrics)));
        expect(usePlaybackStore.getState().lyrics).toBeNull();
        expect(lyricOrigin()).toBe(i18n.t('localMusic.statusNone'));
    });

    it('keeps naming the song\'s own lyrics when a mod only rewrites them', async () => {
        vi.mocked(getLocalSong).mockResolvedValue({ ...record, hasLocalLyrics: true, localLyricsOrigin: 'sidecar', localLyricsContent: '[00:01]la' });
        installLyricsTransformHook((lyrics: LyricData) => ({ ...lyrics, lines: [modLine] }) as LyricData);
        render();
        await settle();
        act(() => {
            setActiveLocalLyricsSource('local');
            setLyricsState(rerunLyricsTransform({ lines: [{ ...modLine, fullText: 'la' }] } as LyricData));
        });
        expect(lyricOrigin()).toBe(i18n.t('localMusic.lyricOriginFile'));
    });
});
