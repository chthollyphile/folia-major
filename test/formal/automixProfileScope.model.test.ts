import { describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { decodeAtRate } from '@/services/analysis/trackAudio';
import { saveToCache } from '@/services/db';
import { omni } from '@/services/onlineMusic/omni';
import { clearPrefetchRuntime, getPrefetchedData, prefetchNearbySongs } from '@/services/prefetchService';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '@/stores/useAutomixSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import {
    clearTrackProfileRuntime,
    ensureTrackProfile,
    getTrackAnalysisScope,
    getTrackProfile,
    profilesSettled,
    setAnalysisScope,
} from '@/services/automix/profileService';
import { makeProfile } from '../unit/automix/trackProfileFixture';
import { explore, type FormalAction } from './explorer';

// Exercises the real profile queue while controlling when a local track's decode can finish.
vi.mock('@/services/db', () => ({ getFromCache: vi.fn(async () => null), saveToCache: vi.fn() }));
vi.mock('@/services/audioCache', () => ({ onAudioCached: vi.fn() }));
vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getCachedSongAudioBlob: async () => null,
    hasCachedSongAudio: async () => false,
}));
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canPlayExternally: () => false,
        canPlaySong: () => true,
        isSourceSwitchedOn: () => true,
        isPreviewAudioSource: () => false,
        resolveAudioQuality: () => 'high',
        getAudioSource: vi.fn(),
        getLyrics: async () => ({ isPureMusic: true, lyrics: null }),
    },
}));
vi.mock('@/services/analysis/trackAudio', () => ({
    readLocalTrackFile: async () => new ArrayBuffer(16),
    decodeAtRate: vi.fn(),
    toMidSide: () => ({ mid: new Float32Array(1), side: null }),
}));
vi.mock('@/services/analysis/trackBytes', () => ({
    decodeTrackAtRate: (_key: string, rate: number, bytes: ArrayBuffer, decode: typeof decodeAtRate) => decode(bytes, rate),
    giveTrackBytes: vi.fn(),
    trackBytesFit: () => false,
}));
vi.mock('@/services/automix/analysisOffThread', () => ({
    analyseTrackOffThread: () => makeProfile(),
    measureProgramLoudnessOffThread: () => null,
}));

const localSong = (id: string): SongResult => ({
    id,
    name: id,
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 200_000,
    sourceRef: { kind: 'local', mediaId: id },
});

const song = localSong('target');
const neighbour = localSong('neighbour');
const audio = { sampleRate: 22_050 } as AudioBuffer;

interface System {
    included: boolean;
    withNeighbour: boolean;
    requested: boolean;
    readyToFinish: (() => void) | null;
    finished: boolean;
    removedDuringDecode: boolean;
}

const applyScope = (system: System) => {
    const songs = system.included ? [song] : [];
    if (system.withNeighbour) songs.push(neighbour);
    setAnalysisScope(songs);
};

// Let queued microtasks run to the mocked decoder without relying on a timer duration.
const nextTurn = () => new Promise<void>(resolve => { setImmediate(resolve); });

const finish = async (system: System) => {
    system.readyToFinish?.();
    await profilesSettled();
    system.finished = system.requested;
};

const observe = (system: System) => ({
    included: system.included,
    withNeighbour: system.withNeighbour,
    requested: system.requested,
    finished: system.finished,
    removedDuringDecode: system.removedDuringDecode,
    decoding: system.readyToFinish !== null,
    published: getTrackProfile(song) !== null,
    writes: vi.mocked(saveToCache).mock.calls.length,
});

const checkPublication = (state: ReturnType<typeof observe>) => {
    const shouldPublish = state.finished && !state.removedDuringDecode;
    if (state.published !== shouldPublish) return 'the profile is visible for the wrong scope';
    if (state.writes !== Number(shouldPublish)) return 'the profile was written for the wrong scope';
    return null;
};

describe('formal: automix profile scope', () => {
    it('only publishes work whose song stays in scope until the decode finishes', async () => {
        const result = await explore({
            name: 'automixProfileScope',
            setup: () => {
                clearTrackProfileRuntime();
                vi.mocked(saveToCache).mockClear();
                const system: System = {
                    included: true,
                    withNeighbour: false,
                    requested: false,
                    readyToFinish: null,
                    finished: false,
                    removedDuringDecode: false,
                };
                vi.mocked(decodeAtRate).mockImplementation(() => new Promise(resolve => {
                    system.readyToFinish = () => {
                        system.readyToFinish = null;
                        resolve(audio);
                    };
                }));
                applyScope(system);
                return system;
            },
            actions: (system) => {
                const actions: FormalAction<System>[] = [
                    {
                        label: system.included ? 'remove track' : 'include track',
                        run: state => {
                            if (state.included && state.requested && !state.finished) state.removedDuringDecode = true;
                            state.included = !state.included;
                            applyScope(state);
                        },
                    },
                    {
                        label: 'change neighbour',
                        run: state => {
                            state.withNeighbour = !state.withNeighbour;
                            applyScope(state);
                        },
                    },
                ];
                if (system.included && !system.requested) {
                    actions.push({
                        label: 'request profile',
                        run: async state => {
                            state.requested = true;
                            void ensureTrackProfile({ song, wantGrid: false, enableMediaCache: false });
                            await nextTurn();
                            expect(state.readyToFinish).not.toBeNull();
                        },
                    });
                }
                if (system.readyToFinish) actions.push({ label: 'finish decode', run: finish });
                return actions;
            },
            teardown: finish,
            observe,
            invariants: { 'scope governs publication and storage': checkPublication },
            eventually: {
                'the request finishes once the decoder returns': {
                    drive: finish,
                    holds: state => state.decoding ? 'the request did not finish' : checkPublication(state),
                },
            },
            maxDepth: 7,
            maxStates: 60,
        });
        expect(result.exhausted).toBe(true);
    });

    it.each([false, true])('only the new request publishes after re-entry (old decode started: %s)', async oldDecoding => {
        interface Reentry {
            oldScope: symbol | null;
            newScope: symbol | null;
            oldDelivered: boolean;
            newDelivered: boolean;
            releaseDecode: (() => void) | null;
            released: number;
        }
        const submit = async (scope: symbol | null) => {
            void ensureTrackProfile({ song, wantGrid: false, enableMediaCache: false }, scope);
            await nextTurn();
        };
        const releaseDecode = async (system: Reentry) => {
            system.releaseDecode?.();
            system.released += 1;
            await nextTurn();
        };
        const drain = async (system: Reentry) => {
            while (system.releaseDecode) await releaseDecode(system);
            await profilesSettled();
        };
        const observe = (system: Reentry) => ({
            oldDelivered: system.oldDelivered,
            newDelivered: system.newDelivered,
            released: system.released,
            decoding: system.releaseDecode !== null,
            decodeStarts: vi.mocked(decodeAtRate).mock.calls.length,
            published: getTrackProfile(song) !== null,
            writes: vi.mocked(saveToCache).mock.calls.length,
        });
        const expectedDecodes = (state: ReturnType<typeof observe>) => Number(oldDecoding) + Number(state.newDelivered);
        const check = (state: ReturnType<typeof observe>) => {
            const started = Math.min(expectedDecodes(state), state.released + 1);
            if (state.decodeStarts !== started || state.decoding !== (started > state.released)) {
                return 'only requests admitted in their own scope should decode, one at a time';
            }
            const published = state.newDelivered && state.released > Number(oldDecoding);
            if (state.published !== published || state.writes !== Number(published)) {
                return 'the fresh request should publish and store exactly once after decoding';
            }
            return null;
        };
        const result = await explore({
            name: 'automixProfileReentry',
            setup: async () => {
                clearTrackProfileRuntime();
                vi.mocked(saveToCache).mockClear();
                vi.mocked(decodeAtRate).mockClear();
                setAnalysisScope([song]);
                const system: Reentry = {
                    oldScope: getTrackAnalysisScope(song),
                    newScope: null,
                    oldDelivered: oldDecoding,
                    newDelivered: false,
                    releaseDecode: null,
                    released: 0,
                };
                vi.mocked(decodeAtRate).mockImplementation(() => new Promise(resolve => {
                    system.releaseDecode = () => {
                        system.releaseDecode = null;
                        resolve(audio);
                    };
                }));
                if (oldDecoding) await submit(system.oldScope);
                setAnalysisScope([]);
                setAnalysisScope([song]);
                system.newScope = getTrackAnalysisScope(song);
                return system;
            },
            actions: system => {
                const actions: FormalAction<Reentry>[] = [];
                if (!system.oldDelivered) actions.push({
                    label: 'deliver the old address',
                    run: state => {
                        state.oldDelivered = true;
                        return submit(state.oldScope);
                    },
                });
                if (!system.newDelivered) actions.push({
                    label: 'deliver the fresh address',
                    run: state => {
                        state.newDelivered = true;
                        return submit(state.newScope);
                    },
                });
                if (system.releaseDecode) actions.push({ label: 'finish a decode', run: releaseDecode });
                return actions;
            },
            observe,
            teardown: drain,
            invariants: { 'request ownership across scopes': check },
            eventually: {
                'submitted work settles once decoding returns': {
                    drive: drain,
                    holds: state => {
                        if (state.decoding || state.released !== expectedDecodes(state)) return 'the queue did not settle';
                        return check(state);
                    },
                },
            },
            maxDepth: 6,
            maxStates: 30,
        });
        expect(result.exhausted).toBe(true);
    });
});

describe('formal: prefetch ownership after repeat-all re-entry', () => {
    it('shares the fresh lookup and only offers its address after two generations overlap', async () => {
        type AudioSource = Awaited<ReturnType<typeof omni.getAudioSource>>;
        const head: SongResult = { ...song, sourceRef: { kind: 'online', providerId: 'kugou', mediaId: String(song.id) } };
        const queue = [head, neighbour];
        const urls = ['https://cdn.test/old.mp3', 'https://cdn.test/fresh.mp3'];
        const setLoop = (loopMode: 'off' | 'all') => useAudioSettingsStore.setState({ loopMode });
        const setAutomix = (automixEnabled: boolean) => useAutomixSettingsStore.setState({ automixEnabled });
        const idle: Array<() => Promise<void>> = [];
        const ordinaryPrefetch = async () => {
            idle.length = 0;
            await prefetchNearbySongs(neighbour, queue, 'high');
            const callback = idle.shift();
            if (!callback) throw new Error('queue-head prefetch was not scheduled');
            void callback();
            await nextTurn();
        };
        interface PrefetchTrace {
            replies: Array<(source: AudioSource) => void>;
            delivered: boolean[];
            joined: boolean;
        }
        const deliver = async (state: PrefetchTrace, index: number) => {
            state.delivered[index] = true;
            state.replies[index]({ url: urls[index], quality: 'high', fetchedAt: Date.now() });
            await nextTurn();
            await profilesSettled();
        };
        vi.stubGlobal('window', { requestIdleCallback: (callback: () => Promise<void>) => idle.push(callback) });
        vi.stubGlobal('requestIdleCallback', window.requestIdleCallback);
        const reset = () => {
            clearPrefetchRuntime();
            clearTrackProfileRuntime();
            setAutomix(false);
            setLoop('off');
            usePlaybackStore.setState({ currentSong: null, playQueue: [] });
        };
        try {
            const result = await explore({
                name: 'prefetchRepeatAllReentry',
                setup: async () => {
                    reset();
                    const state: PrefetchTrace = { replies: [], delivered: [false, false], joined: false };
                    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
                    vi.mocked(decodeAtRate).mockResolvedValue(null);
                    vi.mocked(omni.getAudioSource).mockReset().mockImplementation(
                        () => new Promise(resolve => { state.replies.push(resolve); }),
                    );
                    usePlaybackStore.setState({ currentSong: neighbour, playQueue: queue });
                    useAudioSettingsStore.setState({ audioQuality: 'high', enableMediaCache: true });
                    setLoop('all');
                    setAutomix(true);
                    await ordinaryPrefetch();
                    setLoop('off');
                    setLoop('all');
                    await nextTurn();
                    return state;
                },
                actions: state => {
                    const actions: FormalAction<PrefetchTrace>[] = [];
                    for (const index of [0, 1]) {
                        if (!state.delivered[index]) actions.push({ label: `deliver URL ${index + 1}`, run: trace => deliver(trace, index) });
                    }
                    if (!state.joined && !state.delivered[1]) actions.push({
                        label: 'start another ordinary window in the fresh scope',
                        run: async trace => {
                            trace.joined = true;
                            await ordinaryPrefetch();
                        },
                    });
                    return actions;
                },
                observe: state => ({
                    delivered: [...state.delivered],
                    joined: state.joined,
                    lookups: state.replies.length,
                    cached: getPrefetchedData(head, 'high')?.audioUrl ?? null,
                    fetched: vi.mocked(fetch).mock.calls.map(([url]) => String(url)),
                }),
                invariants: {
                    'one lookup per generation and only fresh audio offered': state => {
                        if (state.lookups !== 2) return 'simultaneous callers duplicated or lost a lookup';
                        const expected = state.delivered[1] ? urls[1] : null;
                        if (state.cached !== expected) return 'a superseded URL reached the cache';
                        if (state.fetched.length !== Number(state.delivered[1]) || state.fetched.some(url => url !== expected)) {
                            return 'the current address was lost or a superseded URL reached the analysis';
                        }
                        return null;
                    },
                },
                teardown: async state => {
                    reset();
                    for (const resolve of state.replies) resolve(null);
                    await nextTurn();
                    await profilesSettled();
                },
                maxDepth: 5,
                maxStates: 16,
            });
            expect(result.exhausted).toBe(true);
        } finally {
            reset();
            vi.unstubAllGlobals();
        }
    });
});
