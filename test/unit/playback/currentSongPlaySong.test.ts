import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, OnlineLyricsState, UnifiedSong } from '@/types';
import { OnlineProviderError } from '@/types/onlineMusic';

// test/unit/playback/currentSongPlaySong.test.ts
// Pins what playSong writes for an online song, and in which order: the key of the song the player
// was asked for moves BEFORE the wait for the stored lyrics state, the store shows the song AFTER
// it, and later work of an overtaken play drops out when it compares its own key with that one.
// The hook runs without a renderer: React's hooks are replaced by plain stand-ins, the store is
// the real one, and the services that would wait on a network or a database are stubs that say
// when they were called. No request leaves the test.
// The second half pins the audio address of an online song: where it comes from, what happens to
// the blob URL of the song before, when the address counts as fetched, the cover, and what an
// address that cannot be had leaves behind.

// The failures that mean the player itself is out of reach, as the provider sorts them: a song it
// will not play, a call it refuses, and an app that is not on this computer are other cases.
const unreachableError = (error: unknown): boolean => {
    const { code, cause } = (error ?? {}) as { code?: string; cause?: string };
    return cause !== 'client-missing' && (code === 'unavailable' || code === 'network');
};

const env = vi.hoisted(() => ({
    blockedIds: new Set<string>(),
    external: false,
    /** Whether the external player asks for an advance of the app's own to stop where it is when it cannot be reached. */
    stopsAutoAdvance: false,
    externalPrepared: false,
    retryAudio: false,
    externalStarts: vi.fn((..._args: unknown[]) => externalHandle(Promise.resolve())),
    note: (_label: string) => {},
    /** 控制器每次翻译的实参：带平台名的那几句要看名字有没有真的交进去。 */
    translations: [] as { key: string; values?: Record<string, string | number> }[],
    lyricsStateFor: new Map<string, Promise<unknown>>(),
    /** Song ids whose audio address is held until the promise resolves. */
    audioGate: new Map<string, Promise<unknown>>(),
    /** An installed `beforePlay` hook that answers when this resolves, or none. */
    beforePlay: null as Promise<unknown> | null,
    detail: (_label: string) => {},
    /** What the audio source answers for a song id; a plain http address when nothing is set. */
    audioResultFor: new Map<string, unknown>(),
    prefetchedFor: new Map<string, unknown>(),
    coverFor: new Map<string, string>(),
    /** Song ids whose lyric load is held until the promise resolves. */
    lyricsGate: new Map<string, Promise<unknown>>(),
    /** How often a load that ended without lyrics asked a mod for some. */
    emptyLoadsSupplied: 0,
    lyricCallbacks: new Map<string, {
        isCurrent: () => boolean;
        onPureMusicChange: (isPureMusic: boolean) => void;
        onStateChange: (state: unknown) => void;
    }>(),
}));

vi.mock('react', () => ({
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
    useState: (value: unknown) => [value, vi.fn()],
    useEffect: vi.fn(),
}));
// A store read as a hook answers from its state at the moment of the call; everything else about
// the stores is real.
vi.mock('zustand', async importOriginal => {
    const { createStore } = await import('zustand/vanilla');
    const build = (initializer: never) => {
        const api = createStore(initializer);
        return Object.assign((selector?: (state: unknown) => unknown) => (selector ? selector(api.getState()) : api.getState()), api);
    };
    return { ...await importOriginal<typeof import('zustand')>(), create: (initializer?: never) => (initializer ? build(initializer) : build) };
});
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    // 翻译本身由 platformNamedStatusText.test.ts 用真的四份词条核对；这里记下实参，看名字有没有交进去。
    useTranslation: () => ({
        t: (key: string, values?: Record<string, string | number>) => {
            env.translations.push({ key, values });
            return key;
        },
    }),
}));
vi.mock('@/services/hostExtensionHooks', () => ({
    hasBeforePlayHook: () => Boolean(env.beforePlay),
    runBeforePlayHook: async (song: unknown) => { env.note('wait before-play hook'); await env.beforePlay; return song; },
    lyricsForNoLyrics: () => { env.emptyLoadsSupplied += 1; return null; },
    // A play that fails tells the extensions (Folium playback.failed); nothing listens here.
    notifyPlaybackFailed: () => undefined,
}));
vi.mock('@/services/onlineMusic/omni', () => ({ omni: { canPlaySong: (song: { id: string }) => !env.blockedIds.has(song.id), canPlayExternally: () => env.external, stopsAutoAdvanceWhenExternalUnreachable: (_song: unknown, error: unknown) => env.stopsAutoAdvance && unreachableError(error), isExternalPlaybackPrepared: () => env.externalPrepared, getProviderLabel: (id: string) => id } }));
vi.mock('@/services/onlineMusic/externalPlayback', async importOriginal => ({
    ...await importOriginal<typeof import('@/services/onlineMusic/externalPlayback')>(),
    startExternalPlayback: (...args: unknown[]) => env.externalStarts(...args),
    announceExternalPlayback: vi.fn(),
    isExternalRoute: () => env.external,
}));
vi.mock('@/services/onlineMusic/songAvailability', () => ({ askPlayedSong: () => null, isSongUnavailable: () => false }));
vi.mock('@/services/onlineMusic/resourceCache', () => ({
    hasCachedSongAudio: async () => null,
    getCachedSongCoverUrl: async (song: { id: string }) => { env.note(`wait cover ${song.id}`); return env.coverFor.get(song.id) ?? null; },
}));
vi.mock('@/services/prefetchService', () => ({
    getPrefetchedData: (song: { id: string }) => env.prefetchedFor.get(song.id) ?? null,
    prefetchNearbySongs: vi.fn(),
    clearPrefetchRuntime: vi.fn(),
}));
vi.mock('@/services/automix/profileService', () => ({ clearTrackProfileRuntime: vi.fn() }));
// The saved session, as the emptying of the player forgets it.
vi.mock('@/services/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/services/db')>(),
    removeFromCache: vi.fn(async () => undefined),
}));
// The real hand-over of blob URLs, with a line for each call.
vi.mock('@/services/playbackBlobUrls', async importOriginal => {
    const real = await importOriginal<typeof import('@/services/playbackBlobUrls')>();
    return { retireBlobUrl: (url: string | null) => { env.detail(`retire ${url}`); real.retireBlobUrl(url); } };
});
vi.mock('@/services/onlinePlayback', () => ({
    applyOnlineAudioSourceMetadata: (song: unknown) => song,
    loadOnlineSongAudioSource: async (song: { id: string }, _quality: unknown, prefetched: unknown, options?: { retry?: { onRetrying: (failure: { providerId: string }) => void } }) => {
        env.note(`wait audio source ${song.id}${prefetched ? ' (with what was prefetched)' : ''}`);
        if (env.retryAudio) options?.retry?.onRetrying({ providerId: 'bodian' });
        await env.audioGate.get(song.id);
        return env.audioResultFor.get(song.id) ?? { kind: 'ok', audioSrc: `https://audio.test/${song.id}` };
    },
    loadOnlineSongLyrics: async (song: { id: string }, _prefetched: unknown, _userId: unknown, callbacks: never) => {
        env.note(`wait lyrics ${song.id}`);
        env.lyricCallbacks.set(song.id, callbacks);
        await env.lyricsGate.get(song.id);
    },
}));
vi.mock('@/utils/onlineLyricsState', () => ({
    loadOnlineLyricsState: (song: { id: string }) => {
        env.note(`wait lyrics state ${song.id}`);
        return env.lyricsStateFor.get(song.id) ?? Promise.resolve(null);
    },
}));

const { usePlaybackQueueController } = await import('@/components/app/playback/start/usePlaybackQueueController');
const { usePlaybackRuntimeRefs } = await import('@/components/app/playback/usePlaybackRuntimeRefs');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { useStatusMessageStore, STATUS_LOADING_DELAY_MS, dropWaitingStatusLoaders } = await import('@/stores/useStatusMessageStore');
const { retireBlobUrl } = await import('@/services/playbackBlobUrls');
const { makeSongCurrent, dropPlaysInFlight } = await import('@/components/app/playback/currentSong');
const { dropProviderSongs } = await import('@/library/app/createLibraryAccountPort');
const { removeFromCache } = await import('@/services/db');
const { resetPlaybackStore, watchCurrentSong } = await import('./currentSongWatch');
const { onlineFailureOf } = await import('@/services/onlineMusic/failure/onlineFailureCase');
const unavailable = (caseId: 'sign-in-needed' | 'no-audio') => ({
    kind: 'unavailable', failure: onlineFailureOf({ operation: 'audio', providerId: 'bodian' }, { detail: { case: caseId } }),
});

const [songA, songB]: UnifiedSong[] = ['1', '2'].map(id => ({
    id, name: id === '1' ? 'A' : 'B', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: id },
}));
// A song of another platform than A and B.
const songQ: UnifiedSong = { id: '3', name: 'Q', artists: [], album: { id: '', name: '' }, durationMs: 1000, sourceRef: { kind: 'online', providerId: 'qq', mediaId: '3' } };
const keyA = 'online:bodian:1';
const keyB = 'online:bodian:2';
const keyQ = 'online:qq:3';

beforeEach(() => {
    vi.stubGlobal('window', { setTimeout: vi.fn(() => 1), setInterval: vi.fn(() => 2), clearTimeout: vi.fn(), clearInterval: vi.fn() });
    resetPlaybackStore();
    env.blockedIds.clear();
    env.external = false;
    env.stopsAutoAdvance = false;
    env.externalPrepared = false;
    env.retryAudio = false;
    // A fixture replaced by a case returns to the start a play expects: the handle `waited` lets
    // the play path show the song, and every case's calls stay its own.
    env.externalStarts.mockReset().mockImplementation(() => externalHandle(Promise.resolve()));
    env.lyricsStateFor.clear();
    env.audioGate.clear();
    env.beforePlay = null;
    env.lyricCallbacks.clear();
    env.lyricsGate.clear();
    env.emptyLoadsSupplied = 0;
    env.audioResultFor.clear();
    env.prefetchedFor.clear();
    env.coverFor.clear();
    env.translations.length = 0;
    useStatusMessageStore.setState({ message: null });
    dropWaitingStatusLoaders();
});
afterEach(() => {
    env.note = () => {};
    env.detail = () => {};
    vi.restoreAllMocks();
    resetPlaybackStore();
    vi.unstubAllGlobals();
});

function mount({ address = false, localSongs = [] as LocalSong[], onPlayLocalSong = vi.fn(async () => {}) } = {}) {
    const refs = usePlaybackRuntimeRefs();
    const watch = watchCurrentSong(refs.currentSongRef, address ? refs : undefined);
    env.note = watch.note;
    env.detail = watch.detail;
    const interruptStage = vi.fn();
    const queue = usePlaybackQueueController({
        localSongs, onPlayLocalSong, localLibraryCatalog: {}, isNowPlayingStageActive: false,
        setLyrics: (lyrics: unknown) => watch.note(`lyrics=${lyrics ? 'set' : 'null'}`),
        setIsLyricsLoading: vi.fn(),
        navigateToPlaybackView: vi.fn(),
        persistLastPlaybackCache: vi.fn(async () => undefined),
        restoreCachedThemeForSong: vi.fn(async () => { watch.note('wait theme'); }),
        interruptStagePlaybackForMainTransition: interruptStage,
        audioRef: refs.audioRef,
        blobUrlRef: refs.blobUrlRef,
        shouldAutoPlayRef: refs.shouldAutoPlay,
        mainPlaybackSnapshotRef: { current: null },
        playbackAutoSkipCountRef: refs.playbackAutoSkipCountRef,
        pendingResumeTimeRef: refs.pendingResumeTimeRef,
        currentOnlineAudioUrlFetchedAtRef: refs.currentOnlineAudioUrlFetchedAtRef,
        lastAudioRecoverySourceRef: refs.lastAudioRecoverySourceRef,
    } as never);
    return { refs, watch, queue, interruptStage };
}

const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
};

// What `startExternalPlayback` hands the play path: the player's side of a start, still running.
// `waited` is what a player that declared nothing makes the play path wait for before it shows the
// song; it is the start here, and a test that needs the wait held passes its own.
const externalHandle = (started: Promise<void>, waited: Promise<void> = Promise.resolve()) => ({
    attempt: 1,
    askedAt: performance.now(),
    started,
    seeded: started.then(() => undefined, () => undefined),
    waited,
    timings: { prepareMs: 0, playMs: null, statusMs: null, lyricsMs: null, visibleMs: null, coverMs: null },
});

describe('the play that goes outside the app', () => {
    it('stops where it is when its own advance cannot reach a player that asks for it', async () => {
        env.external = true;
        env.stopsAutoAdvance = true;
        env.externalStarts.mockImplementation(() => externalHandle(Promise.reject(
            new OnlineProviderError('unavailable', 'The Spotify app cannot be reached', 'spotify'),
        )));
        const { PlayerState } = await import('@/types');
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB], false, { autoAdvance: true });

        // No one pressed anything: the player is not woken, and no failure is shown.
        expect(env.externalStarts).toHaveBeenCalledWith(songA, 0, { userAction: false });
        await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'info', text: 'status.externalPlayerUnreachable' })));
        // 这一句里有 {{platform}}：名字没交进去的话，界面上留着的就是花括号。
        expect(env.translations).toContainEqual({ key: 'status.externalPlayerUnreachable', values: { platform: 'bodian' } });
        expect(messages).not.toContainEqual(expect.objectContaining({ type: 'error' }));
        // A start the player refuses before the interface was on the song shows nothing of it: the
        // song it was on stays on screen, paused.
        expect(usePlaybackStore.getState().currentSong).toBeNull();
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        unsubscribe();
    });

    it('fails a song the app will not play as any other song that did not play', async () => {
        env.external = true;
        env.stopsAutoAdvance = true;
        env.externalStarts.mockImplementation(() => externalHandle(Promise.reject(
            new OnlineProviderError('not-playable', 'The Spotify app did not load the song', 'spotify'),
        )));
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB], false, { autoAdvance: true });

        // The song it could not play is said as such, and the countdown to the next one is the
        // ordinary one: the player was never unreachable.
        await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'error' })));
        expect(messages).not.toContainEqual(expect.objectContaining({ text: 'status.externalPlayerUnreachable' }));
        unsubscribe();
    });

    it('fails a song whose Spotify app is not on this computer the same way', async () => {
        env.external = true;
        env.stopsAutoAdvance = true;
        env.externalStarts.mockImplementation(() => externalHandle(Promise.reject(
            new OnlineProviderError('unavailable', 'The Spotify app is not installed', 'spotify', 'client-missing'),
        )));
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB], false, { autoAdvance: true });

        // A way to play that is not set up is no unreachable player: it opens the setup checklist.
        await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'error' })));
        expect(messages).not.toContainEqual(expect.objectContaining({ text: 'status.externalPlayerUnreachable' }));
        unsubscribe();
    });

    it('reports the failure of its own advance as before for a player that does not ask for it to stop', async () => {
        env.external = true;
        env.stopsAutoAdvance = false;
        env.externalStarts.mockImplementation(() => externalHandle(Promise.reject(new Error('The Soloist program is gone'))));
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB], false, { autoAdvance: true });

        // The player is still asked without waking it, but its failure is the usual one, not the stop.
        expect(env.externalStarts).toHaveBeenCalledWith(songA, 0, { userAction: false });
        await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'error' })));
        expect(messages).not.toContainEqual(expect.objectContaining({ text: 'status.externalPlayerUnreachable' }));
        unsubscribe();
    });

    it('still reports a failure for a click that could not be played when the app stays reachable', async () => {
        env.external = true;
        env.externalStarts.mockImplementation(() => externalHandle(Promise.reject(new Error('Spotify refused the call'))));
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB]);
        // Still reachable (a refusal about this call only): the failure is shown, not hidden.
        await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: 'error' })));
        unsubscribe();
    });
});

describe('playSong and the current song (online)', () => {
    it('does not request an audio URL or show link loading for prepared external playback, and reuses its prefetched metadata', async () => {
        env.external = true;
        env.externalPrepared = true;
        const prefetched = { lyrics: { lines: [] }, coverUrl: 'https://cover.test/next' };
        env.prefetchedFor.set('1', prefetched);
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { watch, queue } = mount();
        await queue.playSong(songA, [songA, songB]);
        expect(env.externalStarts).toHaveBeenCalledWith(songA, 0, { userAction: true });
        expect(watch.take().some(line => line.includes('wait audio source'))).toBe(false);
        expect(messages).not.toContainEqual(expect.objectContaining({ text: 'status.loadingSong' }));
        expect(messages).not.toContainEqual(expect.objectContaining({ text: 'status.preparingExternalPlayback' }));
        unsubscribe();
    });


    it('shows nothing of an external song until the player that answers has taken it', async () => {
        env.external = true;
        // A player whose start answers (Apple Music's companion): the play path shows the song only
        // once the player has it and the clock is seeded, which is the wait it has always taken.
        const taken = deferred<void>();
        env.externalStarts.mockImplementation(() => externalHandle(Promise.resolve(), taken.promise));
        const { queue } = mount();
        const playing = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalled());
        for (let tick = 0; tick < 10; tick++) await Promise.resolve();
        expect(usePlaybackStore.getState().currentSong).toBeNull();

        taken.resolve();
        await playing;
        expect(usePlaybackStore.getState().currentSong?.id).toBe('1');
    });

    it.each([true, false])('manual=%s prepared external queue step only shows feedback for manual input', async manual => {
        env.external = true;
        env.externalPrepared = true;
        usePlaybackStore.setState({ currentSong: songA, playQueue: [songA, songB] });
        const gate = deferred<void>();
        env.externalStarts.mockImplementationOnce(() => externalHandle(gate.promise, gate.promise));
        const { queue } = mount();
        await queue.handleNextTrack(manual ? undefined : { allowStopOnMissing: true, shouldNavigateToPlayer: false });
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalled());
        // The loader shows once the start has taken longer than its delay.
        if (manual) await vi.waitFor(() => expect(useStatusMessageStore.getState().message).toMatchObject({ activity: 'loading', text: 'status.loadingSong' }));
        else {
            await new Promise(resolve => setTimeout(resolve, STATUS_LOADING_DELAY_MS + 50));
            expect(useStatusMessageStore.getState().message).toBeNull();
        }
        gate.resolve();
        await vi.waitFor(() => expect(usePlaybackStore.getState().currentSong?.id).toBe('2'));
        if (manual) expect(useStatusMessageStore.getState().message).toMatchObject({ activity: 'success', text: 'status.loadingComplete' });
        else expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('shows neither loader nor result for a manual step that lands within the delay', async () => {
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB], false, { manualQueueStep: true });
        await new Promise(resolve => setTimeout(resolve, STATUS_LOADING_DELAY_MS + 50));
        expect(messages.filter(Boolean)).toEqual([]);
        unsubscribe();
    });

    it('shows no loader for a manual step that asked for a quiet load', async () => {
        // A manual queue step that asked for a quiet load (a skip after a failure whose toast is still
        // read): the loader is what would settle over that toast, so none is begun.
        env.external = true;
        env.externalPrepared = true;
        const gate = deferred<void>();
        env.externalStarts.mockImplementationOnce(() => externalHandle(gate.promise, gate.promise));
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const { queue } = mount();
        const play = queue.playSong(songA, [songA, songB], false, { manualQueueStep: true, quietLoadedToast: true });
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalled());
        // Longer than the loader waits before it shows: one begun here would be up by now.
        await new Promise(resolve => setTimeout(resolve, STATUS_LOADING_DELAY_MS + 50));
        expect(messages.filter(Boolean)).toEqual([]);
        gate.resolve();
        await play;
        expect(messages.filter(Boolean)).toEqual([]);
        unsubscribe();
    });

    it('lets a play overtaken within the delay leave no loader over the newer one', async () => {
        const gateA = deferred<void>();
        const gateB = deferred<void>();
        env.audioGate.set('1', gateA.promise);
        env.audioGate.set('2', gateB.promise);
        const { queue } = mount();
        const playA = queue.playSong(songA, [songA, songB], false, { manualQueueStep: true });
        // The older play waits on its audio, its loader not shown yet, when the newer one starts.
        await new Promise(resolve => setTimeout(resolve, STATUS_LOADING_DELAY_MS / 3));
        expect(useStatusMessageStore.getState().message).toBeNull();
        const playB = queue.playSong(songB, [songA, songB], false, { manualQueueStep: true });
        await vi.waitFor(() => expect(useStatusMessageStore.getState().message?.activity).toBe('loading'));
        gateB.resolve();
        await playB;
        // The older play still waits on its audio: what shows is the newer play's result, not a loader stuck over it.
        expect(useStatusMessageStore.getState().message).toMatchObject({ activity: 'success' });
        gateA.resolve();
        await playA;
    });

    it('clears a cancelled manual load after its external preparation returns', async () => {
        env.external = true;
        env.externalPrepared = true;
        const gate = deferred<void>();
        env.externalStarts.mockImplementationOnce(() => externalHandle(gate.promise, gate.promise));
        const { queue } = mount();
        const play = queue.playSong(songA, [songA, songB], false, { manualQueueStep: true });
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalled());
        await vi.waitFor(() => expect(useStatusMessageStore.getState().message?.activity).toBe('loading'));
        dropPlaysInFlight();
        gate.resolve();
        await play;
        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('keeps retry feedback in the same loader until it becomes success', async () => {
        env.retryAudio = true;
        const gate = deferred<void>();
        env.audioGate.set('1', gate.promise);
        const { queue } = mount();
        const play = queue.playSong(songA, [songA, songB], false, { manualQueueStep: true });
        await vi.waitFor(() => expect(useStatusMessageStore.getState().message?.text).toBe('status.songRetrying'));
        const id = useStatusMessageStore.getState().message?.activityId;
        expect(useStatusMessageStore.getState().message?.activity).toBe('loading');
        gate.resolve();
        await play;
        expect(useStatusMessageStore.getState().message).toMatchObject({ activity: 'success', activityId: id });
    });

    it('does not report success when a delegated local play was cancelled', async () => {
        const gate = deferred<void>();
        const local = { id: 'local-1', title: 'Local' } as LocalSong;
        const localSong = { ...songA, id: 'local-1', sourceRef: { kind: 'local' as const, mediaId: 'local-1' }, localRef: { songId: 'local-1' } } as UnifiedSong;
        const onPlayLocalSong = vi.fn(async () => { await gate.promise; });
        const { queue } = mount({ localSongs: [local], onPlayLocalSong });
        const play = queue.playSong(localSong, [localSong], false, { manualQueueStep: true });
        await vi.waitFor(() => expect(onPlayLocalSong).toHaveBeenCalled());
        dropPlaysInFlight();
        gate.resolve();
        await play;
        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('clears the automatic lyric loader when its song was dropped', async () => {
        const gate = deferred<void>();
        env.lyricsGate.set('1', gate.promise);
        const { refs, queue } = mount();
        const play = queue.playSong(songA, [songA]);
        await vi.waitFor(() => expect(env.lyricCallbacks.has('1')).toBe(true));
        const callbacks = env.lyricCallbacks.get('1') as unknown as { onAutoMatchStart: () => void };
        callbacks.onAutoMatchStart();
        await vi.waitFor(() => expect(useStatusMessageStore.getState().message?.activity).toBe('loading'));
        emptyThePlayer(refs);
        gate.resolve();
        await play;
        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('shows preparation feedback on a cold external start', async () => {
        env.external = true;
        const messages: unknown[] = [];
        const unsubscribe = useStatusMessageStore.subscribe(state => { messages.push(state.message); });
        const gate = deferred<void>();
        env.externalStarts.mockImplementationOnce(() => externalHandle(gate.promise, gate.promise));
        const { queue } = mount();
        const play = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ text: 'status.preparingExternalPlayback' })));
        gate.resolve();
        await play;
        expect(messages).not.toContainEqual(expect.objectContaining({ text: 'status.loadingSong' }));
        unsubscribe();
    });


    it('advances past a known unplayable row while retaining the playlist order', async () => {
        const songC = { ...songA, id: '3', name: 'C', sourceRef: { kind: 'online' as const, providerId: 'bodian', mediaId: '3' } };
        env.blockedIds.add('2');
        usePlaybackStore.setState({ currentSong: songA, playQueue: [songA, songB, songC] });
        const { queue } = mount();
        await queue.handleNextTrack();
        await vi.waitFor(() => expect(usePlaybackStore.getState().currentSong?.id).toBe('3'));
        expect(usePlaybackStore.getState().playQueue.map(song => song.id)).toEqual(['1', '2', '3']);
    });


    it('starts the current external song over from the beginning at the head of the queue', async () => {
        env.external = true;
        usePlaybackStore.setState({ currentSong: songA, playQueue: [songA, songB] });
        const { queue } = mount();
        env.externalStarts.mockClear();

        // A press of previous at the head of the queue replays the song on screen from its start: that
        // is what docs/spotify-official-client.md promises of "previous" there, and the player is left
        // on this song either way.
        queue.handlePrevTrack();
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalledTimes(1));
        expect(env.externalStarts).toHaveBeenCalledWith(songA, 0, { userAction: true });

        // The player's own step back (pulled to Folia's queue) asks for the same replay, and gets it.
        env.externalStarts.mockClear();
        queue.handlePrevTrack({ replayCurrentAtStart: true });
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalledTimes(1));
        expect(env.externalStarts).toHaveBeenCalledWith(songA, 0, { userAction: true });
    });

    it('steps back in the queue as usual when the player was stepped back and a song is before the current one', async () => {
        env.external = true;
        usePlaybackStore.setState({ currentSong: songB, playQueue: [songA, songB] });
        const { queue } = mount();
        env.externalStarts.mockClear();

        queue.handlePrevTrack({ replayCurrentAtStart: true });
        await vi.waitFor(() => expect(env.externalStarts).toHaveBeenCalledTimes(1));
        expect(env.externalStarts).toHaveBeenCalledWith(songA, 0, { userAction: true });
    });

    it('rejects a known unplayable external click before replacing the sounding song', async () => {
        env.external = true;
        const { queue } = mount();
        await queue.playSong(songA, [songA, songB]);
        env.blockedIds.add('2');
        await queue.playSong(songB, [songA, songB]);
        expect(env.externalStarts).toHaveBeenCalledTimes(1);
        expect(usePlaybackStore.getState().currentSong?.id).toBe('1');
    });

    it('lets a mod supply lyrics when a load that found none ends, only for the song still asked for', async () => {
        const { queue } = mount();
        const lyricsA = deferred<void>();
        env.lyricsGate.set('1', lyricsA.promise);
        const playA = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(env.lyricCallbacks.has('1')).toBe(true));

        await queue.playSong(songB, [songA, songB]);
        expect(env.emptyLoadsSupplied).toBe(1);

        // A's load ends after B was asked for: nothing is supplied for A.
        lyricsA.resolve();
        await playA;
        expect(env.emptyLoadsSupplied).toBe(1);
    });

    it('asks for the song before it waits for the lyrics state, and shows it after', async () => {
        const { refs, watch, queue } = mount();
        await queue.playSong(songA, [songA, songB]);
        watch.take();

        await queue.playSong(songB, [songA, songB]);

        expect(watch.take()).toEqual([
            `wait audio source 2 | song=A key=${keyA}`,
            // The key has moved; the store still shows the song before.
            `wait lyrics state 2 | song=A key=${keyB}`,
            `lyrics=null | song=A key=${keyB}`,
            `song=B key=${keyB}`,
            `cover=null key=${keyB}`,
            `audio=null key=${keyB}`,
            `queue=[A,B] key=${keyB}`,
            `wait cover 2 | song=B key=${keyB}`,
            `audio=https://audio.test/2 key=${keyB}`,
            `wait lyrics 2 | song=B key=${keyB}`,
            `wait theme | song=B key=${keyB}`,
        ]);
        expect(refs.currentSongRef.current).toBe(keyB);
        expect(usePlaybackStore.getState().currentSong).toMatchObject({ id: '2', onlineLyricsState: undefined });
        // What the lyric loader was given to ask "is this still my song".
        expect(env.lyricCallbacks.get('1')?.isCurrent()).toBe(false);
        expect(env.lyricCallbacks.get('2')?.isCurrent()).toBe(true);
    });

    it('writes nothing more for a play that was overtaken while it waited for the lyrics state', async () => {
        const { refs, watch, queue } = mount();
        const stateA = deferred<OnlineLyricsState | null>();
        const stateB = deferred<OnlineLyricsState | null>();
        env.lyricsStateFor.set('1', stateA.promise);
        env.lyricsStateFor.set('2', stateB.promise);

        const playA = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait lyrics state 1'));
        const playB = queue.playSong(songB, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait lyrics state 2'));
        watch.take();

        stateA.resolve(null);
        await playA;
        // B is the latest play, so A stops here: A is not shown, and it writes no queue and no audio source.
        expect(watch.take()).toEqual([]);

        stateB.resolve(null);
        await playB;
        expect(usePlaybackStore.getState().currentSong).toMatchObject({ id: '2' });
        expect(usePlaybackStore.getState().audioSrc).toBe('https://audio.test/2');
        expect(refs.currentSongRef.current).toBe(keyB);
    });

    it('puts the key back on the song that is shown when it gives up for a newer play that asks for no song', async () => {
        const { refs, watch, queue } = mount();
        await queue.playSong(songA, [songA, songB]);
        const stateB = deferred<OnlineLyricsState | null>();
        env.lyricsStateFor.set('2', stateB.promise);
        const playB = queue.playSong(songB, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait lyrics state 2'));
        expect(refs.currentSongRef.current).toBe(keyB);

        // A newer play that ends before it asks for its song: a local file whose record is gone.
        await queue.playSong({ ...songA, id: 'gone', name: 'Gone', isLocal: true, localRef: { songId: 'gone' }, sourceRef: undefined } as never);
        watch.take();
        stateB.resolve(null);
        await playB;

        expect(watch.take()).toEqual([]);
        expect(usePlaybackStore.getState().currentSong).toMatchObject({ id: '1' });
        // B is never shown, so the key does not stay on it: A's recovery and lyric loader go on.
        expect(refs.currentSongRef.current).toBe(keyA);
        expect(env.lyricCallbacks.get('1')?.isCurrent()).toBe(true);
    });

    it('patches the song from the lyric loader without moving the key, and never onto another song', async () => {
        const { refs, watch, queue } = mount();
        await queue.playSong(songA, [songA, songB]);
        await queue.playSong(songB, [songA, songB]);
        watch.take();

        // A's loader answers late: the store is on B, so nothing changes.
        env.lyricCallbacks.get('1')?.onPureMusicChange(true);
        env.lyricCallbacks.get('2')?.onStateChange({ lyricsSource: 'imported' });

        expect(watch.take()).toEqual([`song~B key=${keyB}`, `song~B key=${keyB}`]);
        expect(usePlaybackStore.getState().currentSong).toMatchObject({
            id: '2', onlineLyricsState: { lyricsSource: 'imported' },
        });
        expect(usePlaybackStore.getState().currentSong?.isPureMusic).toBeUndefined();
        expect(refs.currentSongRef.current).toBe(keyB);
    });

    // What signing out of the songs' provider does to the player: its songs leave, plays on their way give up.
    const emptyThePlayer = (refs: ReturnType<typeof mount>['refs']) => dropProviderSongs({
        automixRef: { current: null },
        audioRef: refs.audioRef,
        shouldAutoPlay: refs.shouldAutoPlay,
        setLyrics: () => {},
        setIsLyricsLoading: () => {},
    }, 'bodian');

    it('writes nothing when the player was emptied while the play waited for the before-play hook', async () => {
        const { refs, watch, queue, interruptStage } = mount();
        const hook = deferred<void>();
        env.beforePlay = hook.promise;

        const play = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait before-play hook'));
        emptyThePlayer(refs);
        watch.take();

        hook.resolve();
        await play;

        // It stops before its first step after the hook.
        expect(interruptStage).not.toHaveBeenCalled();
        expect(watch.take()).toEqual([]);
        expect(usePlaybackStore.getState().currentSong).toBeNull();
    });

    it('writes nothing when the player was emptied while the play was still fetching its address', async () => {
        const { refs, watch, queue } = mount();
        const address = deferred<void>();
        env.audioGate.set('1', address.promise);

        const play = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait audio source 1'));
        emptyThePlayer(refs);
        watch.take();

        address.resolve();
        await play;

        expect(watch.take()).toEqual([]);
        expect(usePlaybackStore.getState().currentSong).toBeNull();
        expect(refs.currentSongRef.current).toBeNull();
    });

    it('writes nothing when the player was emptied while the play waited for the lyrics state', async () => {
        const { refs, watch, queue } = mount();
        const stateA = deferred<OnlineLyricsState | null>();
        env.lyricsStateFor.set('1', stateA.promise);

        const play = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait lyrics state 1'));
        emptyThePlayer(refs);
        watch.take();

        stateA.resolve(null);
        await play;

        expect(watch.take()).toEqual([]);
        expect(usePlaybackStore.getState().currentSong).toBeNull();
        expect(refs.currentSongRef.current).toBeNull();
    });

    it('a sign-out of the platform of the song that plays leaves a play of another platform, still waiting for its lyrics state, to land', async () => {
        const { refs, watch, queue } = mount();
        await queue.playSong(songA, [songA]);
        const stateQ = deferred<OnlineLyricsState | null>();
        env.lyricsStateFor.set('3', stateQ.promise);

        const play = queue.playSong(songQ, [songA, songQ]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait lyrics state 3'));
        emptyThePlayer(refs);
        // The ask for the other platform's song stands: only the song shown is taken away.
        expect(refs.currentSongRef.current).toBe(keyQ);
        expect(usePlaybackStore.getState().currentSong).toBeNull();

        stateQ.resolve(null);
        await play;

        expect(usePlaybackStore.getState().currentSong).toMatchObject({ id: '3' });
        expect(usePlaybackStore.getState().audioSrc).toBe('https://audio.test/3');
        expect(refs.currentSongRef.current).toBe(keyQ);
    });

    it('forgets the saved song and queue when nothing is left, so the next launch brings nothing back', () => {
        const { refs } = mount();
        usePlaybackStore.setState({ currentSong: songA, playQueue: [songA, songB] });
        vi.mocked(removeFromCache).mockClear();
        emptyThePlayer(refs);
        expect(vi.mocked(removeFromCache).mock.calls.map(([key]) => key).sort()).toEqual(['last_queue', 'last_song']);
    });
});

describe('playSong and the audio address (online)', () => {
    const copyOf = (id: string) => ({ kind: 'ok', audioSrc: `blob:copy-${id}`, blobUrl: `blob:copy-${id}` });
    const status = () => useStatusMessageStore.getState().message;

    beforeEach(() => {
        // Empties the list of blob URLs handed over by an earlier test.
        retireBlobUrl(null);
        vi.spyOn(Date, 'now').mockReturnValue(5000);
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => env.detail(`revoke ${url}`));
    });

    it('a fresh http address: the blob URL of the song before is handed over and not revoked, and the address counts as fetched now', async () => {
        const { refs, watch, queue } = mount({ address: true });
        env.audioResultFor.set('1', copyOf('1'));
        await queue.playSong(songA, [songA, songB]);
        refs.pendingResumeTimeRef.current = 42;
        refs.lastAudioRecoverySourceRef.current = 'https://audio.test/failed';
        watch.take();

        await queue.playSong(songB, [songA, songB]);

        expect(watch.take()).toEqual([
            `wait audio source 2 | song=A key=${keyA}`,
            `wait lyrics state 2 | song=A key=${keyB}`,
            `lyrics=null | song=A key=${keyB}`,
            `song=B key=${keyB}`,
            `cover=null key=${keyB}`,
            // The address is cleared first; A's blob URL is still the one to hand over.
            `audio=null key=${keyB} blobRef=blob:copy-1 fetchedAt=null`,
            'retire blob:copy-1',
            `queue=[A,B] key=${keyB}`,
            `wait cover 2 | song=B key=${keyB}`,
            `audio=https://audio.test/2 key=${keyB} blobRef=null fetchedAt=5000`,
            `wait lyrics 2 | song=B key=${keyB}`,
            `wait theme | song=B key=${keyB}`,
        ]);
        expect(refs.pendingResumeTimeRef.current).toBeNull();
        expect(refs.lastAudioRecoverySourceRef.current).toBeNull();
        expect(refs.shouldAutoPlay.current).toBe(true);
    });

    it('a copy from the media cache: its blob URL is the one to hand over next, and it has no fetch time', async () => {
        const { refs, watch, queue } = mount({ address: true });
        env.audioResultFor.set('2', copyOf('2'));
        await queue.playSong(songA, [songA, songB]);
        expect(refs.currentOnlineAudioUrlFetchedAtRef.current).toBe(5000);
        watch.take();

        await queue.playSong(songB, [songA, songB]);

        expect(watch.take().filter(line => line.startsWith('audio') || line.startsWith('retire') || line.startsWith('revoke'))).toEqual([
            `audio=null key=${keyB} blobRef=null fetchedAt=null`,
            'retire null',
            `audio=blob:copy-2 key=${keyB} blobRef=blob:copy-2 fetchedAt=null`,
        ]);
    });

    it('a prefetched address keeps the time it was prefetched at, and the prefetched cover is used when none is cached', async () => {
        const { watch, queue } = mount({ address: true });
        env.prefetchedFor.set('1', { audioUrl: 'https://audio.test/1', audioUrlFetchedAt: 1234, coverUrl: 'https://cover.test/prefetched-1' });
        env.prefetchedFor.set('2', { audioUrl: 'https://audio.test/2', audioUrlFetchedAt: 2345, coverUrl: 'https://cover.test/prefetched-2' });
        env.coverFor.set('2', 'blob:cached-cover-2');

        await queue.playSong(songA, [songA, songB]);
        await queue.playSong(songB, [songA, songB]);

        expect(watch.take().filter(line => /^(audio=h|cover=\S+:|wait audio)/.test(line))).toEqual([
            'wait audio source 1 (with what was prefetched) | song=null key=null',
            `cover=https://cover.test/prefetched-1 key=${keyA}`,
            `audio=https://audio.test/1 key=${keyA} blobRef=null fetchedAt=1234`,
            `wait audio source 2 (with what was prefetched) | song=A key=${keyA}`,
            `cover=blob:cached-cover-2 key=${keyB}`,
            `audio=https://audio.test/2 key=${keyB} blobRef=null fetchedAt=2345`,
        ]);
    });

    it('an address that is neither a blob nor http has no fetch time', async () => {
        const { watch, queue } = mount({ address: true });
        env.audioResultFor.set('1', { kind: 'ok', audioSrc: 'folia-ytm://audio/1?k=one' });

        await queue.playSong(songA, [songA]);

        expect(watch.take().filter(line => line.startsWith('audio=f'))).toEqual([
            `audio=folia-ytm://audio/1?k=one key=${keyA} blobRef=null fetchedAt=null`,
        ]);
    });

    it('a play overtaken while it fetched a copy revokes that copy at once and writes nothing', async () => {
        const { watch, queue } = mount({ address: true });
        const address = deferred<void>();
        env.audioGate.set('1', address.promise);
        env.audioResultFor.set('1', copyOf('1'));

        const playA = queue.playSong(songA, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait audio source 1'));
        await queue.playSong(songB, [songA, songB]);
        watch.take();

        address.resolve();
        await playA;

        expect(watch.take()).toEqual(['revoke blob:copy-1']);
        expect(usePlaybackStore.getState().audioSrc).toBe('https://audio.test/2');
    });

    it('a play that gives up after asking leaves the intent to play, the time to resume at and the fetch time to the song the key goes back to, and gives its copy back', async () => {
        const { refs, watch, queue } = mount({ address: true });
        await queue.playSong(songA, [songA, songB]);
        // A is paused, was recovered once, and its address counts as fetched.
        refs.shouldAutoPlay.current = false;
        refs.pendingResumeTimeRef.current = 42;
        refs.lastAudioRecoverySourceRef.current = 'https://audio.test/failed';
        expect(refs.currentOnlineAudioUrlFetchedAtRef.current).toBe(5000);
        env.audioResultFor.set('2', copyOf('2'));
        const stateB = deferred<OnlineLyricsState | null>();
        env.lyricsStateFor.set('2', stateB.promise);
        const playB = queue.playSong(songB, [songA, songB]);
        await vi.waitFor(() => expect(watch.log.at(-1)).toContain('wait lyrics state 2'));
        // A newer play that ends before it asks for its song: a local file whose record is gone.
        await queue.playSong({ ...songA, id: 'gone', name: 'Gone', isLocal: true, localRef: { songId: 'gone' }, sourceRef: undefined } as never);
        watch.take();

        stateB.resolve(null);
        await playB;

        expect(watch.take()).toEqual(['revoke blob:copy-2']);
        expect(refs.currentSongRef.current).toBe(keyA);
        expect([
            refs.shouldAutoPlay.current, refs.pendingResumeTimeRef.current,
            refs.lastAudioRecoverySourceRef.current, refs.currentOnlineAudioUrlFetchedAtRef.current,
        ]).toEqual([false, 42, 'https://audio.test/failed', 5000]);
    });

    it('a play overtaken while it read the cached cover gives its copy back', async () => {
        const { refs, watch, queue } = mount({ address: true });
        env.audioResultFor.set('2', copyOf('2'));
        const note = env.note;
        // Another song is asked for while B reads its cover, after B was shown.
        env.note = label => {
            note(label);
            if (label.startsWith('wait cover 2')) makeSongCurrent(songA);
        };

        await queue.playSong(songB, [songA, songB]);

        expect(watch.take().filter(line => /^(audio=b|revoke)/.test(line))).toEqual(['revoke blob:copy-2']);
        expect(refs.blobUrlRef.current).toBeNull();
    });

    it('an address refused for a reason the listener must act on: no song, no address, no autoplay, and the reason is said', async () => {
        const { refs, watch, queue } = mount({ address: true });
        env.audioResultFor.set('1', unavailable('sign-in-needed'));
        refs.shouldAutoPlay.current = true;

        await queue.playSong(songA, [songA, songB]);

        expect(watch.take()).toEqual(['wait audio source 1 | song=null key=null']);
        expect(status()).toMatchObject({ type: 'error', text: 'failure.signInNeeded', providerId: 'bodian' });
        expect(refs.shouldAutoPlay.current).toBe(false);
    });

    it('an address that cannot be had: with no song to skip to it says so, with one it asks before skipping', async () => {
        const { watch, queue } = mount({ address: true });
        env.audioResultFor.set('1', unavailable('no-audio'));

        await queue.playSong(songA, [songA]);
        expect(status()).toMatchObject({ type: 'error', text: 'failure.noAudio' });

        await queue.playSong(songA, [songA, songB]);
        expect(status()).toMatchObject({ type: 'error', text: 'failure.noAudio', countdown: { text: 'failure.skipCountdown' }, persistent: true });
        expect(watch.take().filter(line => !line.startsWith('wait audio source 1'))).toEqual([]);
    });
});
