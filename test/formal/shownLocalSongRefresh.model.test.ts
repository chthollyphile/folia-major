import { describe, expect, it, vi } from 'vitest';
import { makeSongCurrent } from '../../src/components/app/playback/currentSong';
import { refreshShownLocalSong, type ShownLocalSongRefreshDeps } from '../../src/components/app/playback/start/refreshShownLocalSong';
import {
    useLocalSongRestorableStore,
    watchCurrentLocalSongRestorable,
} from '../../src/components/app/local-song-edit/localSongEdit';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '../../src/services/localMusicEvents';
import type { LocalSong, SongResult } from '../../src/types';
import { explore, type FormalAction } from './explorer';

// test/formal/shownLocalSongRefresh.model.test.ts
// Two "only the latest one counts" pieces of the player's local-song editing, checked over every order of their actions.
//
// 1. refreshShownLocalSong (src/components/app/playback/start/refreshShownLocalSong.ts): the playing local song's record
//    is patched (its cover set to its own, to online X, to online Y, or taken away so that the song shows the cover its
//    album lends it (#1507); a patch that keeps the cover is a new patch of the same song all the same), each patch
//    starts a refresh; the record read and the cover fetch of every refresh come
//    back in any order; another song may be asked for in between. The controller's side is a stand-in that does what
//    useLibraryPlaybackController does: it remembers the source of the shown cover and lets the blob of a replaced cover
//    go. Promised (the file head): once it all came back, if the song still plays, the cover shown is the one its latest
//    record asks for and the shown song is built from that record (a lent album cover is shown on the song, never
//    picked as its own: no cover source is kept for it); nothing is written for it after another song was
//    asked for; a picture fetched and not shown is let go (no blob lives but the shown one); nothing is left waiting.
// 2. The restore answer (localSongEdit.ts, checkCurrentLocalSongRestorable / watchCurrentLocalSongRestorable): the
//    playing song changes between two local songs and an online one, the library or the song says it changed, the
//    answer of a song changes in the library, and the reads come back in any order. Promised: the answer in the store is
//    always for the playing song, and one it holds comes from the latest read; once the reads came back the answer is in.
//
// The playback store is a small stand-in (the real one loads a large graph, and only these few calls are used); the
// song rebuild (buildLocalQueue) is a stand-in that carries the record's cover source into album.coverUrl, as the real
// one does. Module counters only grow and are compared, never observed.

const store = vi.hoisted(() => {
    type Listener = (state: { currentSong: unknown; playQueue: unknown[] }) => void;
    const listeners = new Set<Listener>();
    const state = {
        currentSong: null as unknown,
        playQueue: [] as unknown[],
        setCurrentSong: (next: unknown) => {
            state.currentSong = typeof next === 'function' ? (next as (previous: unknown) => unknown)(state.currentSong) : next;
            listeners.forEach(listener => listener(state));
        },
        setPlayQueue: (next: unknown) => {
            state.playQueue = typeof next === 'function' ? (next as (previous: unknown[]) => unknown[])(state.playQueue) : next as unknown[];
        },
    };
    return { state, listeners };
});

vi.mock('../../src/stores/usePlaybackStore', () => ({
    setCurrentSong: (next: unknown) => store.state.setCurrentSong(next),
    usePlaybackStore: {
        getState: () => store.state,
        subscribe: (listener: (state: unknown) => void) => {
            store.listeners.add(listener);
            return () => { store.listeners.delete(listener); };
        },
    },
}));

const OWN_COVER = 'own-cover';
const ALBUM_COVER = 'album-cover';
type CoverChoice = 'own' | 'X' | 'Y' | 'none';
const sourceOf = (choice: Exclude<CoverChoice, 'none'>) => (choice === 'own' ? OWN_COVER : `https://online.test/${choice}`);

// A record without a cover of its own is built with the cover its album lends it, marked as lent, as the real one does
// with a catalog that carries album covers.
vi.mock('../../src/services/playbackAdapters', () => ({
    buildLocalQueue: (songs: LocalSong[]) => songs.map(song => {
        const own = song.useOnlineCover ? song.onlineMetadata?.coverUrl : song.localCoverAssetId && OWN_COVER;
        return {
            id: song.id, name: song.title, artists: [], durationMs: 1,
            isLocal: true, localRef: { songId: song.id }, sourceRef: { kind: 'local', mediaId: song.id },
            album: { id: 0, name: '', coverUrl: own || ALBUM_COVER },
            ...(own ? {} : { albumCoverFallback: true }),
        };
    }),
    isLocalAlbumCoverFallback: (song: { albumCoverFallback?: boolean } | null) => Boolean(song?.albumCoverFallback),
}));
vi.mock('../../src/services/coverCache', () => ({ getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}` }));

// The restore answer's reads: getLocalSong is held until the model lets it come back; the answer is the library's at
// that moment.
const library = vi.hoisted(() => ({
    restorable: {} as Record<string, boolean>,
    reads: [] as Array<{ call: number; songId: string; release: () => void }>,
    calls: 0,
    /** call → the answer that read gave. */
    answers: {} as Record<number, boolean>,
    /** The last read that came back while it was still the latest one made: its song and answer. */
    latestBack: null as { songId: string; answer: boolean } | null,
}));
vi.mock('../../src/services/db', () => ({
    getLocalSong: (songId: string) => new Promise((resolve) => {
        library.calls += 1;
        const call = library.calls;
        library.reads.push({
            call,
            songId,
            release: () => {
                if (call === library.calls) library.latestBack = { songId, answer: library.restorable[songId] ?? false };
                resolve({ id: songId, call });
            },
        });
    }),
}));
vi.mock('../../src/services/localLibraryEntityRepository', () => ({ getLocalLibraryAssignment: async () => undefined }));
vi.mock('../../src/services/localMetadataFill', () => ({ restoreAutoMatchedMetadata: async () => [] }));
vi.mock('../../src/stores/useStatusMessageStore', () => ({ setStatusMessage: () => {} }));
vi.mock('../../src/i18n/config', () => ({ default: { t: (key: string) => key } }));
// The whole judgement (a field to take back, or only an automatic match to forget) is one call on the record read.
vi.mock('../../src/utils/localSongFieldPlan', () => ({
    isLocalSongRestorableToFile: (song: { id: string; call: number }) => {
        const answer = library.restorable[song.id] ?? false;
        library.answers[song.call] = answer;
        return answer;
    },
}));

if (typeof window === 'undefined') vi.stubGlobal('window', new EventTarget());

const flush = async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

const localSong = (songId: string): SongResult => ({
    id: songId, name: songId, artists: [], album: { id: 0, name: '' }, durationMs: 1,
    isLocal: true, localRef: { songId }, sourceRef: { kind: 'local', mediaId: songId },
} as SongResult);
const ONLINE_SONG: SongResult = {
    id: 'o', name: 'o', artists: [], album: { id: 0, name: '' }, durationMs: 1,
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'o' },
};

// ---- 1. refreshShownLocalSong -------------------------------------------------------------------------------------

const MAX_PATCHES = 3;

interface RefreshSystem {
    record: CoverChoice;
    patches: number;
    switched: boolean;
    /** Refreshes begun, in order; the reads and fetches name them by this number. */
    begun: number;
    reads: Array<{ refresh: number; release: () => void }>;
    fetches: Array<{ refresh: number; source: string; release: () => void }>;
    /** The controller stand-in: the cover shown, the source it was picked from, the blobs not let go. */
    shownUrl: string | null;
    shownSource: string | null;
    blobSources: Record<string, string>;
    liveBlobs: Set<string>;
    blobsMade: number;
    writesAfterSwitch: string[];
    deps: ShownLocalSongRefreshDeps;
}

const recordOf = (choice: CoverChoice): LocalSong => ({
    id: 'a', title: `title-${choice}`, useOnlineCover: choice === 'X' || choice === 'Y',
    localCoverAssetId: choice === 'own' ? 'own-asset' : undefined,
    onlineMetadata: choice === 'X' || choice === 'Y' ? { coverUrl: sourceOf(choice) } : undefined,
} as unknown as LocalSong);

const setUpRefresh = (): RefreshSystem => {
    const system: RefreshSystem = {
        record: 'own', patches: 0, switched: false, begun: 0, reads: [], fetches: [],
        shownUrl: OWN_COVER, shownSource: OWN_COVER, blobSources: {}, liveBlobs: new Set(), blobsMade: 0,
        writesAfterSwitch: [],
        deps: undefined as unknown as ShownLocalSongRefreshDeps,
    };
    let current = 0;
    // What the refresh lets go of itself (a picture fetched for a refresh that was overtaken).
    URL.revokeObjectURL = (url: string) => { system.liveBlobs.delete(url); };
    system.deps = {
        readSong: () => new Promise((resolve) => {
            // The read gives the record as it is when it comes back.
            system.reads.push({ refresh: current, release: () => resolve(recordOf(system.record)) });
        }),
        readCatalog: async () => ({ entities: [], assignments: [] }),
        loadCover: (_cacheKey, coverUrl) => new Promise((resolve) => {
            system.fetches.push({
                refresh: current,
                source: coverUrl,
                release: () => {
                    system.blobsMade += 1;
                    const blob = `blob:${system.blobsMade}`;
                    system.blobSources[blob] = coverUrl;
                    system.liveBlobs.add(blob);
                    resolve(blob);
                },
            });
        }),
        shownCoverSource: songKey => (songKey === 'local:a' ? system.shownSource : undefined),
        showCover: (songKey, coverUrl, source) => {
            if (system.switched) system.writesAfterSwitch.push(`cover ${coverUrl}`);
            // As setManagedCachedCoverUrl: the blob of the cover it replaces is let go.
            if (system.shownUrl?.startsWith('blob:') && system.shownUrl !== coverUrl) system.liveBlobs.delete(system.shownUrl);
            system.shownUrl = coverUrl;
            system.shownSource = songKey === 'local:a' ? source : null;
        },
        followPureMusicMark: async () => {},
    };
    // Which refresh a read or a fetch belongs to: the one that was running when it was asked for.
    const begin = () => { system.begun += 1; current = system.begun; };
    (system as RefreshSystem & { begin: () => void }).begin = begin;
    store.state.playQueue = [];
    makeSongCurrent({ ...localSong('a'), album: { id: 0, name: '', coverUrl: OWN_COVER } } as SongResult);
    store.state.playQueue = [store.state.currentSong];
    return system;
};

const startRefresh = (system: RefreshSystem) => {
    (system as RefreshSystem & { begin: () => void }).begin();
    void refreshShownLocalSong(['a'], system.deps);
};

const shownSongIsA = () => (store.state.currentSong as SongResult | null)?.sourceRef?.kind === 'local';

const labelOfSource = (source: string | null) => {
    if (source === null) return 'none';
    if (source === OWN_COVER) return 'own';
    if (source === ALBUM_COVER) return 'album';
    return source.slice(-1);
};

const observeRefresh = (system: RefreshSystem) => {
    const shownSong = store.state.currentSong as SongResult | null;
    const strayBlobs = [...system.liveBlobs].filter(blob => blob !== system.shownUrl);
    return {
        record: system.record,
        patches: system.patches,
        playing: shownSongIsA() ? 'a' : 'other',
        // Relative: which pending read and fetch belong to the latest refresh begun.
        reads: system.reads.map(read => (read.refresh === system.begun ? 'latest' : 'older')),
        fetches: system.fetches.map(fetch => `${fetch.refresh === system.begun ? 'latest' : 'older'}:${labelOfSource(fetch.source)}`),
        shown: system.shownUrl?.startsWith('blob:') ? `blob:${labelOfSource(system.blobSources[system.shownUrl])}` : labelOfSource(system.shownUrl),
        shownSource: labelOfSource(system.shownSource),
        songCover: shownSongIsA() ? labelOfSource(shownSong?.album.coverUrl ?? null) : null,
        strayBlobs: strayBlobs.length,
        writesAfterSwitch: system.writesAfterSwitch,
    };
};

const refreshActions = (system: RefreshSystem): FormalAction<RefreshSystem>[] => {
    const actions: FormalAction<RefreshSystem>[] = [];
    if (system.patches < MAX_PATCHES && !system.switched) {
        (['own', 'X', 'Y', 'none'] as CoverChoice[]).forEach((choice) => {
            actions.push({
                label: `patch-${choice}`,
                run: async (s) => { s.record = choice; s.patches += 1; startRefresh(s); await flush(); },
            });
        });
    }
    system.reads.forEach((_read, index) => {
        actions.push({ label: `read-${index}`, run: async (s) => { s.reads.splice(index, 1)[0].release(); await flush(); } });
    });
    system.fetches.forEach((_fetch, index) => {
        actions.push({ label: `fetch-${index}`, run: async (s) => { s.fetches.splice(index, 1)[0].release(); await flush(); } });
    });
    if (!system.switched) {
        actions.push({
            label: 'switch',
            run: async (s) => {
                s.switched = true;
                makeSongCurrent(ONLINE_SONG);
                const before = { song: store.state.currentSong, queue: store.state.playQueue };
                const { setCurrentSong, setPlayQueue } = store.state;
                // From now on any write of the song or the queue is a write after the switch.
                store.state.setCurrentSong = (next) => {
                    setCurrentSong(next);
                    if (store.state.currentSong !== before.song) s.writesAfterSwitch.push('song');
                };
                store.state.setPlayQueue = (next) => {
                    setPlayQueue(next);
                    if (store.state.playQueue !== before.queue) s.writesAfterSwitch.push('queue');
                };
                await flush();
            },
        });
    }
    return actions;
};

const drainRefresh = async (system: RefreshSystem) => {
    while (system.reads.length > 0 || system.fetches.length > 0) {
        const next = system.reads.shift() ?? system.fetches.shift();
        next?.release();
        await flush();
    }
};

// ---- 2. the restore answer ------------------------------------------------------------------------------------------

const MAX_SWITCHES = 3;
const MAX_CHANGES = 2;
const SONGS = { a: localSong('a'), b: localSong('b'), online: ONLINE_SONG } as const;
type Playing = keyof typeof SONGS;

interface RestoreSystem {
    playing: Playing;
    switches: number;
    changes: number;
    stop: () => void;
}

const setUpRestore = async (): Promise<RestoreSystem> => {
    library.restorable = { a: true, b: false };
    library.reads = [];
    library.answers = {};
    library.latestBack = null;
    store.listeners.clear();
    useLocalSongRestorableStore.setState({ songId: null, canRestore: null });
    store.state.setCurrentSong(SONGS.a);
    const stop = watchCurrentLocalSongRestorable();
    await flush();
    return { playing: 'a', switches: 0, changes: 0, stop };
};

const observeRestore = (system: RestoreSystem) => {
    const lastRead = library.reads.length > 0 ? library.reads[library.reads.length - 1] : undefined;
    const lastCall = library.calls;
    const { songId, canRestore } = useLocalSongRestorableStore.getState();
    return {
        playing: system.playing,
        switches: system.switches,
        changes: system.changes,
        restorable: library.restorable,
        // Relative: the pending reads, and whether the latest read made has come back and what it said.
        reads: library.reads.map(read => `${read.songId}${read.call === lastCall ? ':latest' : ''}`),
        latestRead: lastRead?.call === lastCall ? 'pending' : (library.answers[lastCall] ?? 'none'),
        latestBack: library.latestBack,
        store: { songId, canRestore },
    };
};

const restoreActions = (system: RestoreSystem): FormalAction<RestoreSystem>[] => {
    const actions: FormalAction<RestoreSystem>[] = [];
    if (system.switches < MAX_SWITCHES) {
        (Object.keys(SONGS) as Playing[]).filter(song => song !== system.playing).forEach((song) => {
            actions.push({
                label: `play-${song}`,
                run: async (s) => { s.playing = song; s.switches += 1; store.state.setCurrentSong(SONGS[song]); await flush(); },
            });
        });
    }
    if (system.changes < MAX_CHANGES) {
        (['a', 'b'] as const).forEach((song) => {
            actions.push({
                label: `change-${song}`,
                run: async (s) => { s.changes += 1; library.restorable = { ...library.restorable, [song]: !library.restorable[song] }; await flush(); },
            });
            actions.push({
                label: `patched-${song}`,
                run: async (s) => { s.changes += 1; notifyLocalSongsPatched([song]); await flush(); },
            });
        });
        actions.push({ label: 'updated', run: async (s) => { s.changes += 1; notifyLocalMusicUpdated(); await flush(); } });
    }
    library.reads.forEach((_read, index) => {
        actions.push({ label: `answer-${index}`, run: async () => { library.reads.splice(index, 1)[0].release(); await flush(); } });
    });
    return actions;
};

const playingId = (playing: Playing) => (playing === 'online' ? null : playing);

describe('shown local song refresh model', () => {
    it('explores every order of patches, record reads, cover fetches and a song switch', async () => {
        const result = await explore<RefreshSystem, ReturnType<typeof observeRefresh>>({
            name: 'refreshShownLocalSong',
            setup: setUpRefresh,
            actions: refreshActions,
            observe: observeRefresh,
            invariants: {
                '没被显示的 blob 都已放掉': observed => (observed.strayBlobs === 0 ? null : `${observed.strayBlobs} 张取来没显示的图没 revoke`),
                '换歌后不再写': observed => (observed.writesAfterSwitch.length === 0 ? null : `换歌后还写了：${observed.writesAfterSwitch.join('、')}`),
                '记下的来源就是显示的那张的': observed => (
                    observed.playing !== 'a' || observed.shown.replace('blob:', '') === observed.shownSource
                        ? null : `显示 ${observed.shown}，记下的来源是 ${observed.shownSource}`
                ),
            },
            eventually: {
                '都回来后显示的是最新记录的封面': {
                    drive: drainRefresh,
                    holds: (observed) => {
                        if (observed.reads.length > 0 || observed.fetches.length > 0) return '还有没回来的读或取图';
                        if (observed.playing !== 'a') return null;
                        // A record without a cover: nothing is picked as its own (the player shows the song's lent album cover).
                        if (observed.shown.replace('blob:', '') !== observed.record) return `记录要 ${observed.record}，显示的是 ${observed.shown}`;
                        const songCover = observed.record === 'none' ? 'album' : observed.record;
                        if (observed.songCover !== songCover) return `当前歌的封面来源是 ${observed.songCover}，记录要 ${songCover}`;
                        return null;
                    },
                },
            },
            maxDepth: 3 * MAX_PATCHES + 1,
            maxStates: 60000,
        });
        expect(result.exhausted).toBe(true);
    }, 120000);

    it('explores every order of song switches, changes and restore-answer reads', async () => {
        const result = await explore<RestoreSystem, ReturnType<typeof observeRestore>>({
            name: 'localSongRestorable',
            setup: setUpRestore,
            teardown: (system) => { system.stop(); },
            actions: restoreActions,
            observe: observeRestore,
            invariants: {
                '答案属于正在放的歌': observed => (
                    observed.store.songId === playingId(observed.playing)
                        ? null : `正在放 ${observed.playing}，答案记在 ${observed.store.songId} 名下`
                ),
                // While a newer read of the same song is out the answer before it stays (no flicker); an older read that
                // comes back after a newer one was made never writes.
                '答案来自回来时仍是最后一次的读': observed => (
                    observed.store.canRestore === null
                        || (observed.latestBack?.songId === observed.store.songId && observed.latestBack.answer === observed.store.canRestore)
                        ? null : `答案是 ${observed.store.songId}:${observed.store.canRestore}，最后一次读回来的是 ${JSON.stringify(observed.latestBack)}`
                ),
            },
            eventually: {
                '读都回来后答案在': {
                    drive: async () => {
                        while (library.reads.length > 0) {
                            library.reads.shift()?.release();
                            await flush();
                        }
                    },
                    holds: observed => (
                        observed.playing === 'online'
                            || (observed.store.canRestore !== null && observed.store.canRestore === observed.latestRead)
                            ? null : `正在放 ${observed.playing}，读都回来了，答案 ${observed.store.canRestore}，最后一次读的是 ${observed.latestRead}`
                    ),
                },
            },
            maxDepth: MAX_SWITCHES + MAX_CHANGES + 6,
            maxStates: 60000,
        });
        expect(result.exhausted).toBe(true);
    }, 120000);
});
