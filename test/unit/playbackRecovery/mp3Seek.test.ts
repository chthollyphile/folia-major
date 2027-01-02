import { afterEach, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { useTranscodeFallback } from '@/hooks/useTranscodeFallback';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { getFileFromLocalSong } from '@/services/localMusicService';
import { PlayerState, type LocalSong } from '@/types';
import { clearPlaybackRepresentationsForTests, getPlaybackRepresentation } from '@/services/playbackRecovery/representationRegistry';

vi.mock('@/services/localMusicService', () => ({ getFileFromLocalSong: vi.fn() }));
vi.mock('@/i18n/config', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/stores/useStatusMessageStore', () => ({ setStatusMessage: vi.fn() }));
vi.mock('@/stores/useAudioSettingsStore', () => ({
    useAudioSettingsStore: Object.assign(() => true, { getState: () => ({ mediaCacheLimitGb: 1 }) }),
}));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<object>(),
    useCallback: (fn: unknown) => fn,
    useEffect: vi.fn(),
    useRef: (current: unknown) => ({ current }),
}));

afterEach(() => {
    clearPlaybackRepresentationsForTests();
    usePlaybackStore.setState(usePlaybackStore.getInitialState(), true);
    vi.unstubAllGlobals();
});

const original = 'blob:original';
const copy = 'folia-transcode://media/copy';

function SeekHarness(fileName = 'sample.MP3') {
    const song = {
        id: 1, name: fileName, artists: [], album: { id: 1, name: '' }, durationMs: 165000,
        localRef: { songId: 'a' }, playbackSourceRevision: 'a:1:2',
    };
    const element = { currentSrc: original, currentTime: 20, paused: false };
    const request = vi.fn().mockResolvedValue({ ok: true, representation: {
        songKey: 'local:a', sourceRevision: song.playbackSourceRevision, url: copy,
    } });
    vi.stubGlobal('window', { electron: { requestTranscodeFallback: request } });
    vi.mocked(getFileFromLocalSong).mockResolvedValue(new File(['x'], fileName, { lastModified: 2 }));
    usePlaybackStore.setState({ audioSrc: element.currentSrc, currentSong: song, playerState: PlayerState.PLAYING });

    const resume = { current: null };
    const autoplay = { current: false };
    const replace = vi.fn((_element: HTMLAudioElement, _source: string, url: string) => {
        element.currentSrc = url;
        usePlaybackStore.setState({ audioSrc: url });
        return true;
    });
    const skip = vi.fn();
    const { handleMp3Seek, handleTranscodeFallback, seekTo } = useTranscodeFallback({
        audioSrc: element.currentSrc, localSongs: [{ id: 'a', fileName } as LocalSong],
        currentTime: motionValue(20), pendingResumeTimeRef: resume, shouldAutoPlayRef: autoplay,
        getRecoveryTarget: () => ({ role: 'active', deck: 'A', source: element.currentSrc, song }),
        replaceRecoverySource: replace, clearFailedWarmSource: vi.fn(), abortTransition: vi.fn(),
        isTransitionAudible: () => false, handleTailEnded: vi.fn(), skipAfterPlaybackFailure: skip,
    });
    const exporting = vi.fn(() => false);
    const seek = () => handleMp3Seek(element as HTMLAudioElement, exporting);
    const jump = (time: number) => seekTo(element as HTMLAudioElement, time);
    const fail = () => handleTranscodeFallback(element as HTMLAudioElement);
    return { song, element, request, replace, skip, resume, autoplay, seek, fail, exporting, jump };
}

it('shares one copy across seeks and honours the latest position and pause', async () => {
    const { element, request, replace, resume, autoplay, seek } = SeekHarness();
    const first = seek();
    element.currentTime = 140;
    element.paused = true;
    await Promise.all([first, seek()]);
    expect(request).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(element, original, copy);
    expect(resume.current).toBe(140);
    expect(autoplay.current).toBe(false);
});

it.each([false, true])('preserves autoplay and accepts a later seek (loading: %s)', async loading => {
    const { song, element, seek, resume, autoplay, jump } = SeekHarness();
    element.paused = loading;
    autoplay.current = loading;
    usePlaybackStore.setState({ isLoadingToPlay: loading });
    await seek();
    expect(resume.current).toBe(20);
    expect(autoplay.current).toBe(true);
    expect(getPlaybackRepresentation(song)).toBeFalsy();
    jump(140);
    expect(resume.current).toBe(140);
});

it('falls back once if the copy is evicted, without transcoding either resume seek', async () => {
    const { element, seek, fail, request, replace, resume } = SeekHarness();
    await seek();
    resume.current = null;
    await seek();
    element.currentTime = 100;
    expect(fail()).toBe(true);
    expect(replace).toHaveBeenLastCalledWith(element, copy, original);
    expect(resume.current).toBe(100);
    await seek();
    expect(request).toHaveBeenCalledOnce();
});

it.each(['failure', 'track change', 'export'])('does not replace or skip on %s', async reason => {
    const { request, seek, skip, resume, replace, exporting } = SeekHarness();
    if (reason === 'failure') request.mockResolvedValueOnce({ ok: false });
    const pending = seek();
    if (reason === 'track change') usePlaybackStore.setState({ audioSrc: 'blob:next' });
    if (reason === 'export') exporting.mockReturnValue(true);
    await pending;
    expect(skip).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(resume.current).toBeNull();
});

it.each([['song.flac', 20], ['song.mp3', 0]] as const)('skips %s at %is', async (file, time) => {
    const { element, seek, request } = SeekHarness(file);
    element.currentTime = time;
    await seek();
    expect(request).not.toHaveBeenCalled();
});
