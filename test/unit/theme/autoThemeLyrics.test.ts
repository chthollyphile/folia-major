// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useSongThemeAutoGeneration } from '@/hooks/useSongThemeAutoGeneration';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import type { LyricData, SongResult } from '@/types';

// Drive the real playback subscriptions through the gap between audio start and final lyrics.
vi.mock('@/services/themeCache', () => ({ getCachedThemeStateForSong: async () => ({ kind: 'none' }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song: SongResult = { id: 21, name: 'Sea', album: { id: 1, name: 'Coast' }, artists: [], durationMs: 60_000 };
const lyrics: LyricData = { lines: [{ fullText: '海面倒映着晚霞', startTime: 0, endTime: 1, words: [] }] };
const tick = async () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
let root: ReturnType<typeof createRoot>;
const mount = () => {
    vi.useFakeTimers();
    const generate = vi.fn(async () => ({ status: 'failed' as const }));
    const Probe = () => {
        useSongThemeAutoGeneration({
            enabled: true, isLyricsLoading: false, themeGenerationSource: 'fusion', generateAITheme: generate,
        });
        return null;
    };
    root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Probe)));
    return generate;
};

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    usePlaybackStore.setState({ currentSong: null, pendingLyricMatch: null, lyrics: null });
});

it('waits for the remaining online match even after the player can start', async () => {
    usePlaybackStore.setState({ currentSong: song, pendingLyricMatch: { songKey: getPlaybackSongKey(song) }, lyrics: null });
    const generate = mount();
    await tick();
    expect(generate).not.toHaveBeenCalled();
    act(() => usePlaybackStore.setState({ pendingLyricMatch: null, lyrics }));
    await tick();
    expect(generate).toHaveBeenCalledExactlyOnceWith(lyrics, song, expect.objectContaining({ source: 'auto' }));
});

it('can try the same title again on the next play after model load failure', async () => {
    usePlaybackStore.setState({ currentSong: song, pendingLyricMatch: null, lyrics: null });
    const generate = mount();
    await tick();
    expect(generate).toHaveBeenCalledExactlyOnceWith(null, song, expect.objectContaining({ source: 'auto' }));
    act(() => usePlaybackStore.setState({ currentSong: null }));
    act(() => usePlaybackStore.setState({ currentSong: song }));
    await tick();
    expect(generate).toHaveBeenCalledTimes(2);
});
