import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { analyseTrackOffThread, measureProgramLoudnessOffThread } from '@/services/automix/analysisOffThread';
import { omni } from '@/services/onlineMusic/omni';
import { clearPrefetchRuntime, getPrefetchedData, prefetchNearbySongs, updatePrefetchedAudioUrl } from '@/services/prefetchService';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '@/stores/useAutomixSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { makeProfile } from './trackProfileFixture';

// test/unit/automix/clipAnalysis.test.ts
// What automix measures from a song's audio is kept per song, and read before anything is measured
// again: the profile (tempo, beat grid, loudness, how the song starts and ends) is stored, the
// separated windows are held for the session. Measured from a preview clip, either stood in for the
// song after the account could play the whole of it. So nothing is measured or kept from a URL marked
// as a preview, or from a file proven shorter than the song (wholeSongCheck.ts), and a stored profile
// of such a file is not used. A file whose length cannot be told is taken for the song, as always.
//
// Only the outermost things are stand-ins: the database, the media cache, fetch, the element that
// reads a file's header and the decoder. "Measured" below is the decoder being asked.

const { stored, saveToCache, saveAudioBlob, saveSongAudioLevel, previews, cache, audioListeners, getCachedSongAudioBlob, keepProviderSongAudio, ownCache } = vi.hoisted(() => ({
    stored: new Map<string, unknown>(),
    saveToCache: vi.fn(),
    saveAudioBlob: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
    saveSongAudioLevel: vi.fn(),
    previews: new Set<string>(),
    cache: { copy: null as Blob | null },
    audioListeners: new Set<(cacheKey: string, keptUrl?: string) => void>(),
    getCachedSongAudioBlob: vi.fn(),
    keepProviderSongAudio: vi.fn(async (..._args: unknown[]) => true),
    // Songs whose provider keeps its audio in a cache of its own, by id.
    ownCache: new Set<string>(),
}));

vi.mock('@/services/db', () => ({
    getFromCache: vi.fn(async (key: string) => stored.get(key) ?? null),
    saveToCache: (...args: unknown[]) => saveToCache(...args),
}));
vi.mock('@/services/audioCache', () => ({
    saveAudioBlob: (...args: unknown[]) => saveAudioBlob(...args),
    notifyAudioCached: vi.fn(),
    onAudioCached: (listener: (cacheKey: string, keptUrl?: string) => void) => {
        audioListeners.add(listener);
        return () => audioListeners.delete(listener);
    },
}));
vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getCachedSongAudioBlob: (...args: unknown[]) => getCachedSongAudioBlob(...args),
    hasCachedSongAudio: vi.fn(async () => cache.copy !== null),
    saveSongAudioLevel: (...args: unknown[]) => saveSongAudioLevel(...args),
}));
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        levelOfAudioSource: () => 'high',
        isPreviewAudioSource: (url: string) => previews.has(url),
        canPlaySong: () => true,
        canPlayExternally: () => false,
        isSourceSwitchedOn: () => true,
        resolveAudioQuality: () => 'high',
        getAudioSource: vi.fn(async () => ({ url: 'https://cdn.test/whole.mp3' })),
        getLyrics: vi.fn(),
    },
}));
vi.mock('@/services/onlineMusic/providerRegistry', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    keepsOwnSongAudio: (song: SongResult) => ownCache.has(String(song.id)),
    hasProviderKeptSongAudio: vi.fn(async () => false),
    keepProviderSongAudio: (...args: unknown[]) => keepProviderSongAudio(...args),
}));
vi.mock('@/services/analysis/beatThis', () => ({ canRunBeatThis: () => false, analyseBeatGrid: vi.fn() }));
vi.mock('@/services/volumeBalance/balanceRecords', () => ({ loadBalanceRecord: vi.fn() }));
vi.mock('@/services/automix/analysisOffThread', () => ({
    analyseTrackOffThread: vi.fn(),
    measureProgramLoudnessOffThread: vi.fn(),
    melSpectrogramOffThread: vi.fn(),
}));

const {
    clearTrackProfileRuntime, describeProfileState, ensureTrackProfile, getTrackProfile, onProgramMeasured,
    profilesSettled, recordPlayedTail, setAnalysisScope,
} = await import('@/services/automix/profileService');
const { ensureStems, setWantedStems, stemWindowKey } = await import('@/services/automix/stems');
const { refreshModelAvailability } = await import('@/services/analysis/modelAvailability');
const { TRACK_PROFILE_VERSION } = await import('@/services/automix/trackProfile');
const { decodeTrackAtRate, peekTrackBytes, resetTrackBytesForTests } = await import('@/services/analysis/trackBytes');
const { getPlaybackAnalysisKey } = await import('@/services/playbackRecovery/representationRegistry');

const songOf = (id: string) => ({
    id, name: `Song ${id}`, artists: [], album: { id: '', name: '' }, durationMs: 200_000,
    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: id },
}) as unknown as SongResult;
const profileKey = (song: SongResult) => `automix_profile_online:kugou:${song.id}`;

// The file's header says it plays for `playLength` seconds.
let playLength = 200;
class HeaderReader {
    preload = '';
    duration = NaN;
    onloadedmetadata: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_url: string) {
        queueMicrotask(() => { this.duration = playLength; this.onloadedmetadata?.(); });
    }
    removeAttribute() { }
    load() { }
}
// The decoder: asked means measured. It has nothing to decode with here, which ends the analysis
// after the step under test.
const decode = vi.fn(async (_bytes: ArrayBuffer): Promise<AudioBuffer> => { throw new Error('no decoder here'); });
class OfflineContext {
    decodeAudioData(bytes: ArrayBuffer) { return decode(bytes); }
}

beforeEach(async () => {
    vi.clearAllMocks();
    decode.mockReset();
    vi.mocked(analyseTrackOffThread).mockReset();
    vi.mocked(measureProgramLoudnessOffThread).mockReset();
    clearTrackProfileRuntime();
    stored.clear();
    previews.clear();
    cache.copy = null;
    ownCache.clear();
    getCachedSongAudioBlob.mockImplementation(async () => cache.copy);
    keepProviderSongAudio.mockResolvedValue(true);
    playLength = 200;
    vi.stubGlobal('window', {
        OfflineAudioContext: OfflineContext,
        electron: { separateStems: vi.fn(), getAutomixModelsPresent: vi.fn(async () => ({ beat_this: false, htdemucs: true })) },
    });
    await refreshModelAvailability();
    vi.stubGlobal('Audio', HeaderReader);
    // Big enough for the media cache to write it (playbackRecovery/mediaCacheGuard.ts).
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(32 * 1024)]) })));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:read');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => { });
    vi.spyOn(console, 'log').mockImplementation(() => { });
    vi.spyOn(console, 'warn').mockImplementation(() => { });
});

describe('the automix profile', () => {
    const analyse = async (song: SongResult, audioUrl: string | null) => {
        setAnalysisScope([song]);
        await ensureTrackProfile({ song, wantGrid: false, audioUrl, enableMediaCache: true });
    };

    it('measures and stores the whole song read from its URL', async () => {
        await analyse(songOf('1'), 'https://cdn.test/whole.mp3');

        expect(decode).toHaveBeenCalledTimes(1);
        expect(saveAudioBlob).toHaveBeenCalledTimes(1);
        expect(saveSongAudioLevel).toHaveBeenCalledWith(songOf('1'), 'high');
    });

    it('neither downloads nor measures a URL marked as a preview clip', async () => {
        previews.add('https://cdn.test/trial.mp3');

        await analyse(songOf('2'), 'https://cdn.test/trial.mp3');

        expect(fetch).not.toHaveBeenCalled();
        expect(decode).not.toHaveBeenCalled();
        expect(saveAudioBlob).not.toHaveBeenCalled();
    });

    it('neither stores nor measures a file from a URL that plays for 30 seconds of the song', async () => {
        playLength = 30;

        await analyse(songOf('3'), 'https://cdn.test/short.mp3');

        expect(saveAudioBlob).not.toHaveBeenCalled();
        expect(saveSongAudioLevel).not.toHaveBeenCalled();
        expect(decode).not.toHaveBeenCalled();
    });

    it('measures a copy in the media cache, unless it plays for 30 seconds of the song', async () => {
        cache.copy = new Blob(['copy']);
        await analyse(songOf('4'), null);
        expect(decode).toHaveBeenCalledTimes(1);

        playLength = 30;
        await analyse(songOf('5'), null);
        expect(decode).toHaveBeenCalledTimes(1);
    });

    // Kept by a version that measured clips. A whole-file profile names the length of the file.
    it('does not use a stored profile of a file that played for 30 seconds of the song, and measures the song again', async () => {
        const fromClip = { version: TRACK_PROFILE_VERSION, partial: false, duration: 30, gridless: true, bpm: null, loudness: -9 };
        stored.set(profileKey(songOf('6')), fromClip);
        await analyse(songOf('6'), 'https://cdn.test/whole.mp3');
        expect(decode).toHaveBeenCalledTimes(1);
        expect(getTrackProfile(songOf('6'))).not.toEqual(fromClip);

        // Over half the song: no clip, whatever the stated length says (it may be another version's).
        const fromSong = { ...fromClip, duration: 120 };
        stored.set(profileKey(songOf('7')), fromSong);
        await analyse(songOf('7'), 'https://cdn.test/whole.mp3');
        expect(decode).toHaveBeenCalledTimes(1);
        expect(getTrackProfile(songOf('7'))).toEqual(fromSong);
    });

    it('measures and stores a whole song whose platform states another version\'s, longer length', async () => {
        const statedLonger = { ...songOf('20'), durationMs: 210_000 } as SongResult;
        playLength = 180;

        await analyse(statedLonger, 'https://cdn.test/whole.mp3');

        expect(saveAudioBlob).toHaveBeenCalledTimes(1);
        expect(decode).toHaveBeenCalledTimes(1);
    });

    // A skip is not remembered as a profile, so the song is asked again on every prefetch pass (one
    // per song start). The file found not to be the song is not read again for it.
    it('downloads a file proven not to be the song once, not on every pass; a failed download is tried again', async () => {
        playLength = 30;
        for (let pass = 0; pass < 3; pass += 1) await analyse(songOf('21'), 'https://cdn.test/short.mp3');
        expect(fetch).toHaveBeenCalledTimes(1);

        // Another URL is another file.
        await analyse(songOf('21'), 'https://cdn.test/other.mp3');
        expect(fetch).toHaveBeenCalledTimes(2);

        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
        for (let pass = 0; pass < 2; pass += 1) await analyse(songOf('22'), 'https://cdn.test/whole.mp3');
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('reads a copy proven not to be the song once, until the song\'s audio is written or the copy is gone', async () => {
        const song = songOf('23');
        cache.copy = new Blob(['a clip kept as the song']);
        playLength = 30;
        for (let pass = 0; pass < 3; pass += 1) await analyse(song, null);
        expect(getCachedSongAudioBlob).toHaveBeenCalledTimes(1);

        // A new copy of the song: what the end-of-song writer announces.
        audioListeners.forEach(listener => listener('audio_online:kugou:23'));
        await analyse(song, null);
        expect(getCachedSongAudioBlob).toHaveBeenCalledTimes(2);

        // Playback deleted it.
        cache.copy = null;
        await analyse(song, null);
        expect(getCachedSongAudioBlob).toHaveBeenCalledTimes(3);
    });

    // A song measured earlier is not read again, but its provider is still asked to keep its file.
    it('does not ask a provider with a cache of its own to keep a URL marked as a preview clip', async () => {
        ownCache.add('24');
        stored.set(profileKey(songOf('24')), { version: TRACK_PROFILE_VERSION, partial: false, duration: 200, gridless: true, bpm: null, loudness: -9 });
        previews.add('https://cdn.test/trial.mp3');

        await analyse(songOf('24'), 'https://cdn.test/trial.mp3');
        clearTrackProfileRuntime();
        await analyse(songOf('24'), 'https://cdn.test/whole.mp3');

        await vi.waitFor(() => expect(keepProviderSongAudio).toHaveBeenCalled());
        expect(keepProviderSongAudio.mock.calls).toEqual([[songOf('24'), 'https://cdn.test/whole.mp3']]);
    });

    // A head-only profile is completed from what the deck heard when the track played out. A deck
    // that played a clip heard how the clip ends.
    it('completes a head-only profile from a deck that played the song, not from one that played a clip', async () => {
        const hop = 0.5;
        const heard = (seconds: number) => Array.from({ length: seconds / hop }, () => -20);
        const headOnly = { version: TRACK_PROFILE_VERSION, partial: true, duration: 40, gridless: true, bpm: null, loudness: -9 };
        for (const id of ['8', '9', '10']) {
            stored.set(profileKey(songOf(id)), headOnly);
            await analyse(songOf(id), null);
        }
        expect(getTrackProfile(songOf('8'))).toEqual(headOnly);

        previews.add('https://cdn.test/trial.mp3');
        recordPlayedTail(songOf('8'), heard(30), hop, 30, 'https://cdn.test/short.mp3');
        recordPlayedTail(songOf('9'), heard(200), hop, 200, 'https://cdn.test/trial.mp3');
        expect(saveToCache).not.toHaveBeenCalled();

        recordPlayedTail(songOf('10'), heard(200), hop, 200, 'https://cdn.test/whole.mp3');
        expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(songOf('10')), expect.objectContaining({ partial: false, duration: 200, programFromHead: true }));
    });
});

describe('the separated windows', () => {
    const separate = async (song: SongResult) => {
        setWantedStems([stemWindowKey(song, 'tail')]);
        await ensureStems({ song, role: 'tail', audioUrl: null, stillWanted: () => true });
    };

    it('separates a copy in the media cache, unless it plays for 30 seconds of the song', async () => {
        cache.copy = new Blob(['copy']);
        await separate(songOf('11'));
        expect(decode).toHaveBeenCalledTimes(1);

        playLength = 30;
        await separate(songOf('12'));
        expect(decode).toHaveBeenCalledTimes(1);
    });
});

// From the PR #750 review (I6): what the profile hands the shared bytes (analysis/trackBytes.ts), and
// that a head-only read is decoded on its own.
describe('the automix profile and the shared bytes', () => {
    beforeEach(() => resetTrackBytesForTests());

    it('hands over a whole download, once checked to be the song', async () => {
        const song = songOf('b1');
        setAnalysisScope([song]);
        await ensureTrackProfile({ song, wantGrid: false, audioUrl: 'https://cdn.test/whole.mp3', enableMediaCache: true });
        await vi.waitFor(() => expect(peekTrackBytes(getPlaybackAnalysisKey(song))?.byteLength).toBe(32 * 1024));
    });

    it('still checks a file its provider keeps before handing it over: a clip is not', async () => {
        const song = songOf('b4');
        ownCache.add('b4');
        playLength = 30;
        setAnalysisScope([song]);
        await ensureTrackProfile({ song, wantGrid: false, audioUrl: 'https://cdn.test/kept.mp3', enableMediaCache: true });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(peekTrackBytes(getPlaybackAnalysisKey(song))).toBeNull();
    });

    it('hands over nothing for a song dropped while it was read', async () => {
        const song = songOf('b2');
        setAnalysisScope([song]);
        vi.mocked(fetch).mockImplementationOnce(async () => {
            setAnalysisScope([]);
            return { ok: true, blob: async () => new Blob([new Uint8Array(32 * 1024)]) } as unknown as Response;
        });
        await ensureTrackProfile({ song, wantGrid: false, audioUrl: 'https://cdn.test/whole.mp3', enableMediaCache: true });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(peekTrackBytes(getPlaybackAnalysisKey(song))).toBeNull();
        expect(decode).not.toHaveBeenCalled();
    });

    it('decodes a head-only read on its own: a whole-track decode of the key does not join it', async () => {
        const song = songOf('b3');
        setAnalysisScope([song]);
        vi.mocked(fetch).mockImplementationOnce(async () => ({ status: 206, arrayBuffer: async () => new ArrayBuffer(1024) }) as unknown as Response);
        let finishHead: (error: Error) => void = () => undefined;
        decode.mockImplementationOnce(() => new Promise((_resolve, reject) => { finishHead = reject; }));
        const profile = ensureTrackProfile({ song, wantGrid: false, audioUrl: 'https://cdn.test/whole.mp3', enableMediaCache: false });
        await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));

        const wholeDecode = vi.fn(async () => null);
        await decodeTrackAtRate(getPlaybackAnalysisKey(song), 22050, new ArrayBuffer(8), wholeDecode, 'test', 'read');
        expect(wholeDecode).toHaveBeenCalledTimes(1);

        finishHead(new Error('no decoder here'));
        await profile;
        expect(peekTrackBytes(getPlaybackAnalysisKey(song))).toBeNull();
    });
});

describe('the automix analysis scope', () => {
    const buffer = {
        numberOfChannels: 1,
        sampleRate: 22050,
        getChannelData: () => new Float32Array(256),
    } as unknown as AudioBuffer;

    const holdDecode = () => {
        let decodeStarted = () => { };
        let finishDecode: (decoded: AudioBuffer) => void = () => { };
        const started = new Promise<void>(resolve => { decodeStarted = resolve; });
        const decoding = new Promise<AudioBuffer>(resolve => { finishDecode = resolve; });
        decode.mockImplementationOnce(() => {
            decodeStarted();
            return decoding;
        });
        return { started, finish: () => finishDecode(buffer) };
    };

    const holdAnalysis = (profile = makeProfile()) => {
        let finishAnalysis = () => { };
        let startAnalysis = () => { };
        const started = new Promise<void>(resolve => { startAnalysis = resolve; });
        const analysing = new Promise<ReturnType<typeof makeProfile>>(resolve => { finishAnalysis = () => resolve(profile); });
        vi.mocked(analyseTrackOffThread).mockImplementationOnce(() => {
            startAnalysis();
            return analysing;
        });
        return { started, finish: finishAnalysis };
    };

    const request = (song: SongResult) => ensureTrackProfile({
        song, wantGrid: false, audioUrl: 'https://cdn.test/whole.mp3', enableMediaCache: true,
    });

    describe('repeat-all at the queue tail', () => {
        const head = songOf('wrap-to-head');
        const tail = songOf('wrap-from-tail');
        const nextTurn = () => new Promise<void>(resolve => { setImmediate(resolve); });

        const captureIdle = () => {
            const idle: Array<() => Promise<void>> = [];
            const requestIdleCallback = (callback: () => Promise<void>) => idle.push(callback);
            Object.assign(window, { requestIdleCallback });
            vi.stubGlobal('requestIdleCallback', requestIdleCallback);
            return () => {
                const callback = idle.shift();
                if (!callback) throw new Error('No queue-head prefetch was scheduled');
                return callback();
            };
        };

        const holdAudioSource = () => {
            type AudioSource = Awaited<ReturnType<typeof omni.getAudioSource>>;
            let start: (song: SongResult) => void = () => { };
            let resolve: (source: AudioSource) => void = () => { };
            const started = new Promise<SongResult>(done => { start = done; });
            const source = new Promise<AudioSource>(done => { resolve = done; });
            vi.mocked(omni.getAudioSource).mockImplementationOnce(song => {
                start(song);
                return source;
            });
            return {
                started,
                finish: (url: string) => { resolve({ url, quality: 'high', fetchedAt: Date.now() }); },
            };
        };

        beforeEach(() => {
            vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
            vi.mocked(omni.getAudioSource).mockReset();
            useAudioSettingsStore.setState({ audioQuality: 'high', enableMediaCache: true, loopMode: 'off' });
            useAutomixSettingsStore.setState({ automixEnabled: true, transitionMode: 'crossfade' });
            usePlaybackStore.setState({ currentSong: tail, playQueue: [head, tail], isFmMode: false });
        });

        afterEach(() => {
            usePlaybackStore.setState({ currentSong: null, playQueue: [] });
            useAudioSettingsStore.setState({ loopMode: 'off' });
            useAutomixSettingsStore.setState({ automixEnabled: false });
            clearPrefetchRuntime();
            vi.unstubAllGlobals();
        });

        it('replaces an in-flight analysis when the queue head re-enters the scope', async () => {
            const { handleSetLoopMode } = useAudioSettingsStore.getState();
            const previous = holdDecode();
            const fresh = makeProfile({ bpm: 98 });
            vi.mocked(analyseTrackOffThread).mockResolvedValue(fresh);
            decode.mockResolvedValue(buffer);
            updatePrefetchedAudioUrl(head, 'https://cdn.test/whole.mp3', 'high');

            handleSetLoopMode('all');
            // A normal prefetch can also submit the same song. The analysis service should join it.
            const work = request(head);
            try {
                const decoding = await Promise.race([previous.started.then(() => true), profilesSettled().then(() => false)]);
                expect(decoding).toBe(true);
                handleSetLoopMode('off');
                await nextTurn();
                handleSetLoopMode('all');
            } finally {
                previous.finish();
            }
            await work;
            await profilesSettled();

            expect(decode).toHaveBeenCalledTimes(2);
            expect(getTrackProfile(head)).toEqual(fresh);
            expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(head), fresh);
            expect(omni.getAudioSource).not.toHaveBeenCalled();
        });

        it.each([null, 'CACHED_IN_DB'])('resolves the audio when the prefetch entry is %s', async (cachedUrl) => {
            const fresh = makeProfile();
            vi.mocked(analyseTrackOffThread).mockResolvedValue(fresh);
            decode.mockResolvedValue(buffer);
            if (cachedUrl) updatePrefetchedAudioUrl(head, cachedUrl, 'high');

            useAudioSettingsStore.getState().handleSetLoopMode('all');
            await vi.waitFor(() => { expect(getTrackProfile(head)).toEqual(fresh); });

            expect(omni.getAudioSource).toHaveBeenCalledExactlyOnceWith(head, 'high');
            expect(omni.getLyrics).not.toHaveBeenCalled();
            expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(head), fresh);
        });

        it('ignores the earlier audio URL when the queue head leaves and re-enters during lookup', async () => {
            const oldLookup = holdAudioSource();
            const newLookup = holdAudioSource();
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(makeProfile());
            const { handleSetLoopMode } = useAudioSettingsStore.getState();

            handleSetLoopMode('all');
            await oldLookup.started;
            handleSetLoopMode('off');
            handleSetLoopMode('all');
            await newLookup.started;
            oldLookup.finish('https://cdn.test/old.mp3');
            await nextTurn();
            newLookup.finish('https://cdn.test/new.mp3');
            await vi.waitFor(() => { expect(getTrackProfile(head)).not.toBeNull(); });

            expect(fetch).toHaveBeenCalledExactlyOnceWith('https://cdn.test/new.mp3');
        });

        it.each([
            { scenario: 'the ordinary URL arrives first', freshFirst: false, oldFails: false, twoReentries: false },
            { scenario: 'the new loop URL arrives first', freshFirst: true, oldFails: false, twoReentries: false },
            { scenario: 'the earlier URL would fail to download', freshFirst: false, oldFails: true, twoReentries: false },
            { scenario: 'the head re-enters again before either lookup returns', freshFirst: false, oldFails: false, twoReentries: true },
        ])('uses the current loop lookup when $scenario', async ({ freshFirst, oldFails, twoReentries }) => {
            const oldUrl = 'https://cdn.test/old.mp3';
            const freshUrl = 'https://cdn.test/new.mp3';
            const intermediateUrl = 'https://cdn.test/intermediate.mp3';
            const profile = makeProfile({ bpm: 98 });
            const queue = [head, songOf('wrap-middle'), tail];
            const { handleSetLoopMode } = useAudioSettingsStore.getState();
            usePlaybackStore.setState({ playQueue: queue });
            useAutomixSettingsStore.setState({ automixEnabled: false });
            handleSetLoopMode('all');
            useAutomixSettingsStore.setState({ automixEnabled: true });

            // Capture the real first prefetch callback. Other songs can stay idle during this trace.
            const runOrdinary = captureIdle();
            const ordinary = holdAudioSource();
            const intermediate = twoReentries ? holdAudioSource() : null;
            const fresh = holdAudioSource();
            const audio = vi.mocked(fetch).getMockImplementation()!;
            vi.mocked(fetch).mockImplementation((url, options) =>
                oldFails && url === oldUrl ? Promise.resolve(new Response(null, { status: 403 })) : audio(url, options));
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(profile);

            await prefetchNearbySongs(tail, queue, 'high');
            const ordinaryWork = runOrdinary();
            const reenter = async (lookup: ReturnType<typeof holdAudioSource>) => {
                handleSetLoopMode('off');
                await nextTurn();
                handleSetLoopMode('all');
                expect(await lookup.started).toBe(head);
            };

            try {
                expect(await ordinary.started).toBe(head);
                if (intermediate) await reenter(intermediate);
                await reenter(fresh);

                if (freshFirst) {
                    fresh.finish(freshUrl);
                    await vi.waitFor(() => expect(getTrackProfile(head)).toEqual(profile));
                }
                ordinary.finish(oldUrl);
                await ordinaryWork;
                intermediate?.finish(intermediateUrl);
                await nextTurn();
                fresh.finish(freshUrl);
                await vi.waitFor(() => expect(getTrackProfile(head)).toEqual(profile));
                await profilesSettled();

                expect(fetch).toHaveBeenCalledExactlyOnceWith(freshUrl);
                expect(decode).toHaveBeenCalledTimes(1);
                expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(head), profile);
                expect(getPrefetchedData(head, 'high')?.audioUrl).toBe(freshUrl);
            } finally {
                ordinary.finish(oldUrl);
                intermediate?.finish(intermediateUrl);
                fresh.finish(freshUrl);
                await ordinaryWork;
                await nextTurn();
                await profilesSettled();
            }
        });

        it.each([false, true])('shares one URL lookup with idle prefetch (ordinary pass replaced: %s)', async replaced => {
            const queue = [head, tail];
            const runOrdinary = captureIdle();
            const lookup = holdAudioSource();
            const fresh = makeProfile();
            const url = 'https://cdn.test/shared.mp3';
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(fresh);
            await prefetchNearbySongs(tail, queue, 'high');

            useAudioSettingsStore.getState().handleSetLoopMode('all');
            const ordinary = runOrdinary();
            try {
                expect(await lookup.started).toBe(head);
                await nextTurn();
                if (replaced) await prefetchNearbySongs(tail, queue, 'high');
                lookup.finish(url);
                await ordinary;
                await vi.waitFor(() => expect(getTrackProfile(head)).toEqual(fresh));
                expect(omni.getAudioSource).toHaveBeenCalledExactlyOnceWith(head, 'high');
                expect(fetch).toHaveBeenCalledExactlyOnceWith(url);
                expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(head), fresh);
            } finally {
                lookup.finish(url);
                await ordinary;
                await nextTurn();
                await profilesSettled();
            }
        });

        it('keeps an ordinary prefetch across loop changes while analysis is disabled', async () => {
            const runOrdinary = captureIdle();
            const lookup = holdAudioSource();
            const url = 'https://cdn.test/lightweight.mp3';
            useAutomixSettingsStore.setState({ automixEnabled: false });
            await prefetchNearbySongs(tail, [head, tail], 'high');
            const ordinary = runOrdinary();
            try {
                expect(await lookup.started).toBe(head);
                useAudioSettingsStore.getState().handleSetLoopMode('all');
            } finally {
                lookup.finish(url);
                await ordinary;
            }
            expect(omni.getAudioSource).toHaveBeenCalledExactlyOnceWith(head, 'high');
            expect(getPrefetchedData(head, 'high')?.audioUrl).toBe(url);
            expect(fetch).not.toHaveBeenCalled();
        });

        it('keeps the previous track address for playback after leaving scope and replaces it on re-entry', async () => {
            const runOrdinary = captureIdle();
            const old = holdAudioSource();
            const next = holdAudioSource();
            const oldUrl = 'https://cdn.test/previous.mp3';
            const currentUrl = 'https://cdn.test/after-return.mp3';
            const profile = makeProfile();
            const { handleSetLoopMode } = useAudioSettingsStore.getState();
            useAutomixSettingsStore.setState({ automixEnabled: false });
            handleSetLoopMode('all');
            useAutomixSettingsStore.setState({ automixEnabled: true });
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(profile);
            await prefetchNearbySongs(tail, [head, tail], 'high');
            const ordinary = runOrdinary();
            try {
                expect(await old.started).toBe(head);
                handleSetLoopMode('off');
                old.finish(oldUrl);
                await ordinary;
                expect(getPrefetchedData(head, 'high')?.audioUrl).toBe(oldUrl);
                expect(fetch).not.toHaveBeenCalled();

                handleSetLoopMode('all');
                expect(await next.started).toBe(head);
                next.finish(currentUrl);
                await vi.waitFor(() => expect(getTrackProfile(head)).toEqual(profile));
                expect(fetch).toHaveBeenCalledExactlyOnceWith(currentUrl);
            } finally {
                old.finish(oldUrl);
                next.finish(currentUrl);
                await ordinary;
                await nextTurn();
                await profilesSettled();
            }
        });

        it('restarts the interrupted profile after the main queue is restored from the stage', async () => {
            const { handleSetLoopMode } = useAudioSettingsStore.getState();
            useAutomixSettingsStore.setState({ automixEnabled: false });
            handleSetLoopMode('all');
            useAutomixSettingsStore.setState({ automixEnabled: true });
            updatePrefetchedAudioUrl(head, 'https://cdn.test/head.mp3', 'high');
            updatePrefetchedAudioUrl(tail, 'https://cdn.test/tail.mp3', 'high');
            stored.set(profileKey(tail), makeProfile({ duration: 200 }));
            const held = holdDecode();
            const fresh = makeProfile();
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(fresh);
            const previous = request(head);
            try {
                await held.started;
                const stage = songOf('stage-track');
                usePlaybackStore.setState({ activePlaybackContext: 'stage', currentSong: stage, playQueue: [stage] });
                usePlaybackStore.setState({ activePlaybackContext: 'main' });
                usePlaybackStore.setState({ currentSong: tail, playQueue: [head, tail] });
                await nextTurn();
            } finally {
                held.finish();
                await previous;
                await profilesSettled();
            }
            expect(getTrackProfile(head)).toEqual(fresh);
            expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(head), fresh);
            expect(decode).toHaveBeenCalledTimes(2);
            expect(omni.getAudioSource).not.toHaveBeenCalled();
        });

        it('can analyse a still-wanted song if Automix is enabled while its address is pending', async () => {
            const runOrdinary = captureIdle();
            const lookup = holdAudioSource();
            const url = 'https://cdn.test/unchanged-scope.mp3';
            const fresh = makeProfile();
            useAutomixSettingsStore.setState({ automixEnabled: false });
            useAudioSettingsStore.getState().handleSetLoopMode('all');
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(fresh);
            await prefetchNearbySongs(tail, [head, tail], 'high');
            const ordinary = runOrdinary();
            try {
                expect(await lookup.started).toBe(head);
                useAutomixSettingsStore.setState({ automixEnabled: true });
            } finally {
                lookup.finish(url);
                await ordinary;
                await profilesSettled();
            }
            expect(fetch).toHaveBeenCalledExactlyOnceWith(url);
            expect(getTrackProfile(head)).toEqual(fresh);
        });

        it('preserves the playback URL when a pending loop lookup used the previous quality', async () => {
            const lookup = holdAudioSource();
            const { handleSetLoopMode } = useAudioSettingsStore.getState();
            const currentUrl = 'https://cdn.test/lossless.flac';
            handleSetLoopMode('all');
            try {
                expect(await lookup.started).toBe(head);
                useAudioSettingsStore.setState({ audioQuality: 'lossless' });
                updatePrefetchedAudioUrl(head, currentUrl, 'lossless', { trackGain: -4 });
            } finally {
                lookup.finish('https://cdn.test/prev-quality.mp3');
                await nextTurn();
                await profilesSettled();
            }
            expect(fetch).not.toHaveBeenCalled();
            expect(getPrefetchedData(head, 'lossless')).toMatchObject({
                audioUrl: currentUrl, audioUrlQuality: 'lossless', replayGain: { trackGain: -4 },
            });
        });

        it('does not let a download from the old scope fill the media cache for its replacement', async () => {
            const oldUrl = 'https://cdn.test/old.mp3';
            const freshUrl = 'https://cdn.test/new.mp3';
            const body = new Blob([new Uint8Array(32 * 1024)]);
            let startDownload = () => { };
            let finishDownload: (blob: Blob) => void = () => { };
            const started = new Promise<void>(resolve => { startDownload = resolve; });
            const downloading = new Promise<Blob>(resolve => { finishDownload = resolve; });
            vi.mocked(fetch).mockImplementationOnce(async () => ({
                ok: true,
                blob: () => {
                    startDownload();
                    return downloading;
                },
            }) as Response);
            saveAudioBlob.mockImplementation(async (_key, blob) => {
                cache.copy = blob as Blob;
                return true;
            });
            const fresh = makeProfile();
            decode.mockResolvedValue(buffer);
            vi.mocked(analyseTrackOffThread).mockResolvedValue(fresh);

            const { handleSetLoopMode } = useAudioSettingsStore.getState();
            updatePrefetchedAudioUrl(head, oldUrl, 'high');
            handleSetLoopMode('all');
            try {
                await started;
                handleSetLoopMode('off');
                updatePrefetchedAudioUrl(head, freshUrl, 'high');
                handleSetLoopMode('all');
            } finally {
                finishDownload(body);
                await profilesSettled();
                saveAudioBlob.mockResolvedValue(true);
            }

            expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([oldUrl, freshUrl]);
            expect(saveAudioBlob).toHaveBeenCalledTimes(1);
            expect(saveSongAudioLevel).toHaveBeenCalledTimes(1);
            expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(head), fresh);
        });
    });

    it.each([false, true])('discards a decode after its song leaves the scope (reenters: %s)', async (reenters) => {
        const song = songOf(reenters ? 'reenters-during-decode' : 'leaves-during-decode');
        const held = holdDecode();
        vi.mocked(analyseTrackOffThread).mockResolvedValue(makeProfile());

        setAnalysisScope([song]);
        const pending = request(song);
        await held.started;
        setAnalysisScope([]);
        if (reenters) setAnalysisScope([song]);
        held.finish();
        await pending;

        expect({ profile: getTrackProfile(song), writes: saveToCache.mock.calls.length }).toEqual({ profile: null, writes: 0 });
    });

    it('admits a new request while a departed request for the same song is still decoding', async () => {
        const song = songOf('fresh-request-after-reentry');
        const oldDecode = holdDecode();
        const freshProfile = makeProfile({ bpm: 98 });
        vi.mocked(analyseTrackOffThread).mockResolvedValue(freshProfile);

        setAnalysisScope([song]);
        const oldRequest = request(song);
        await oldDecode.started;
        setAnalysisScope([]);
        setAnalysisScope([song]);
        const newDecode = holdDecode();
        const freshRequest = request(song);

        oldDecode.finish();
        await oldRequest;
        const started = await Promise.race([newDecode.started.then(() => true), freshRequest.then(() => false)]);
        const afterOld = {
            state: describeProfileState(song),
            profile: getTrackProfile(song),
            writes: saveToCache.mock.calls.length,
        };
        newDecode.finish();
        await freshRequest;

        expect(started).toBe(true);
        expect(afterOld).toEqual({ state: 'queued, not finished yet', profile: null, writes: 0 });
        expect(getTrackProfile(song)).toBe(freshProfile);
        expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(song), freshProfile);
    });

    it('keeps the pending profile for a next track common to both queues', async () => {
        const song = songOf('next-in-both-queues');
        const nextCurrent = songOf('new-current');
        const held = holdDecode();
        const profile = makeProfile();
        vi.mocked(analyseTrackOffThread).mockResolvedValue(profile);
        setAnalysisScope([songOf('old-current'), song]);
        const pending = request(song);
        await held.started;

        setAnalysisScope([nextCurrent], { waitForQueueWrite: true });
        setAnalysisScope([nextCurrent, song]);
        held.finish();
        await pending;
        expect(saveToCache).toHaveBeenCalledExactlyOnceWith(profileKey(song), profile);
    });

    it('applies a pending scope change even when the profile resolves before its microtask', async () => {
        const song = songOf('not-in-the-new-scope');
        const held = holdAnalysis();
        decode.mockResolvedValueOnce(buffer);
        setAnalysisScope([song]);
        const pending = request(song);
        await held.started;

        held.finish();
        setAnalysisScope([songOf('new-current-only')], { waitForQueueWrite: true });
        await pending;
        expect(getTrackProfile(song)).toBeNull();
        expect(saveToCache).not.toHaveBeenCalled();
    });

    it('settles an announced loudness measurement when its profile is discarded', async () => {
        const song = songOf('leaves-after-loudness');
        const held = holdAnalysis();
        vi.mocked(measureProgramLoudnessOffThread).mockResolvedValueOnce({ loudness: -14, peak: -1 });
        decode.mockResolvedValueOnce(buffer);
        const measured = vi.fn<Parameters<typeof onProgramMeasured>[0]>();
        const stopListening = onProgramMeasured(measured);
        try {
            setAnalysisScope([song]);
            const pending = request(song);
            await held.started;
            setAnalysisScope([]);
            held.finish();
            await pending;
            expect(measured).toHaveBeenCalledTimes(1);
            await expect(measured.mock.calls[0][0].profiled).resolves.toBeNull();
            expect(saveToCache).not.toHaveBeenCalled();
        } finally {
            stopListening();
        }
    });
});
