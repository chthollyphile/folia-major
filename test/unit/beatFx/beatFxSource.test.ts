import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { BEAT_ACCENTS_VERSION } from '@/services/analysis/beatAccents';
import type * as RepresentationRegistry from '@/services/playbackRecovery/representationRegistry';

// test/unit/beatFx/beatFxSource.test.ts
// A beat lookup that throws must answer "no beats" - so the frame falls back - and must not be
// remembered, so the next play of the track tries again. A list stored with accents carries them; one
// stored before them answers at once without, and brings them later. An online track not cached yet
// is read from the stream URL its playback resolved, and one with none yet says to ask again. The URL
// the player is playing for it is read first, whatever its age; the prefetch entry's only while young.
// Under 智能动感模式's `cached` nothing is read or run: a stored list plays as it is, accents or not.

const { getTrackBeatGrid, getTrackBeatAccents } = vi.hoisted(() => ({
    getTrackBeatGrid: vi.fn(),
    getTrackBeatAccents: vi.fn(),
}));
vi.mock('@/services/analysis/beatGrid', () => ({ getTrackBeatGrid, getTrackBeatAccents }));
vi.mock('@/services/analysis/modelAvailability', () => ({ refreshModelAvailability: vi.fn(async () => undefined) }));
vi.mock('@/services/analysis/beatThis', () => ({ BEAT_THIS_SAMPLE_RATE: 22050, canRunBeatThis: () => true }));
const { readLocalTrackBytes, getPrefetchedData } = vi.hoisted(() => ({
    readLocalTrackBytes: vi.fn(async () => null as unknown),
    getPrefetchedData: vi.fn(() => null as unknown),
}));
vi.mock('@/services/analysis/trackAudio', () => ({
    readLocalTrackBytes,
    decodeAtRate: vi.fn(async (bytes: ArrayBuffer) => ({ bytes })),
    toMidSide: vi.fn(() => ({ mid: new Float32Array(4) })),
}));
const { isUrlValid, playingSourceOf, analysisTarget } = vi.hoisted(() => ({
    isUrlValid: vi.fn(() => true),
    playingSourceOf: vi.fn(() => null as string | null),
    analysisTarget: vi.fn(),
}));
vi.mock('@/services/prefetchService', () => ({ getPrefetchedData, isUrlValid }));
vi.mock('@/services/analysis/playingTrackSource', () => ({ playingSourceOf }));
vi.mock('@/services/playbackRecovery/representationRegistry', async (importOriginal) => {
    const actual = await importOriginal<typeof RepresentationRegistry>();
    analysisTarget.mockImplementation(actual.getPlaybackAnalysisTarget);
    return { ...actual, getPlaybackAnalysisTarget: analysisTarget };
});
vi.mock('@/services/playbackRecovery/mediaCacheGuard', () => ({ isCacheableAudioResponse: () => true }));
const { whyNotTheSong } = vi.hoisted(() => ({ whyNotTheSong: vi.fn(async () => null as string | null) }));
vi.mock('@/services/wholeSongCheck', () => ({ whyNotTheSong }));

const { loadBeatFxTrackBeats, readTrackBytes, whyNoTrackBytes } = await import('@/services/beatFx/beatFxSource');
const { resetTrackBytesForTests } = await import('@/services/analysis/trackBytes');

const makeSong = (id: string) => ({ id, sourceRef: { kind: 'online', providerId: 'kugou', mediaId: id } }) as unknown as SongResult;
const song = makeSong('throws');

describe('loadBeatFxTrackBeats', () => {
    beforeEach(() => {
        resetTrackBytesForTests();
        getTrackBeatGrid.mockReset();
        getTrackBeatAccents.mockReset();
        getTrackBeatAccents.mockResolvedValue(null);
    });

    it('answers no beats when the lookup throws, and retries on the next play', async () => {
        getTrackBeatGrid.mockRejectedValueOnce(new Error('idb gone'));
        const first = await loadBeatFxTrackBeats(song).beats;
        expect(first.source).toBe('none');
        expect(first.events).toEqual([]);
        expect(first.note).toContain('idb gone');

        // Let the eviction of the failed entry run.
        await Promise.resolve();
        getTrackBeatGrid.mockResolvedValueOnce({ beats: [0.5, 1], downbeats: [0.5] });
        const second = await loadBeatFxTrackBeats(song).beats;
        expect(second.source).toBe('beat_this');
        expect(second.events.length).toBeGreaterThan(0);
        expect(getTrackBeatGrid).toHaveBeenCalledTimes(2);
        // final0's shared list, on the GPU only: the beat FX never ask for the CPU fallback.
        for (const call of getTrackBeatGrid.mock.calls) expect(call[2]).toEqual({ storedOnly: false, urgency: 'onScreen' });
    });

    const ACCENTS = { v: BEAT_ACCENTS_VERSION, impact: [0.2, 1], low: [0.8, 0.2], mid: [0.1, 0.4], high: [0.1, 0.4], rhythmic: [1, 1], pulse: [1, 1], trackScale: 0.7 };

    it('carries stored accents on the events', async () => {
        getTrackBeatGrid.mockResolvedValueOnce({ beats: [0.5, 1], downbeats: [0.5], accents: ACCENTS });
        const answer = await loadBeatFxTrackBeats(makeSong('accented')).beats;
        expect(answer.trackScale).toBe(0.7);
        expect(answer.accented).toBeUndefined();
        expect(answer.events.map(event => [event.impact, event.barPos])).toEqual([[0.2, 0], [1, 1]]);
        expect(getTrackBeatAccents).not.toHaveBeenCalled();
    });

    it('answers a list without accents at once, and the accented one once measured', async () => {
        getTrackBeatGrid.mockResolvedValueOnce({ beats: [0.5, 1], downbeats: [0.5] });
        getTrackBeatAccents.mockResolvedValueOnce(ACCENTS);
        const answer = await loadBeatFxTrackBeats(makeSong('late')).beats;
        expect(answer.trackScale).toBe(1);
        expect(answer.events.every(event => event.impact === undefined && event.barPos === undefined)).toBe(true);
        const accented = await answer.accented;
        expect(accented?.trackScale).toBe(0.7);
        expect(accented?.events.map(event => event.tone?.low)).toEqual([0.8, 0.2]);
    });

    describe('stored results only (智能动感模式 cached)', () => {
        it('asks the store only, and plays a list without accents as it is', async () => {
            getTrackBeatGrid.mockResolvedValueOnce({ beats: [0.5, 1], downbeats: [0.5] });
            const answer = await loadBeatFxTrackBeats(makeSong('cached-plain'), { storedOnly: true }).beats;
            expect(getTrackBeatGrid.mock.calls[0][2]).toEqual({ storedOnly: true, urgency: 'onScreen' });
            expect(answer.source).toBe('beat_this');
            expect(answer.trackScale).toBe(1);
            expect(answer.accented).toBeUndefined();
            expect(getTrackBeatAccents).not.toHaveBeenCalled();
        });

        it('answers none for a track with nothing stored, reading no bytes and asking no retry', async () => {
            readLocalTrackBytes.mockClear();
            getTrackBeatGrid.mockImplementationOnce(async (_key: string, readMid: () => Promise<unknown>, options: { storedOnly?: boolean }) => (
                options.storedOnly ? null : (await readMid(), null)
            ));
            const answer = await loadBeatFxTrackBeats(makeSong('cached-none'), { storedOnly: true }).beats;
            expect(answer.source).toBe('none');
            expect(answer.retry).toBeUndefined();
            expect(readLocalTrackBytes).not.toHaveBeenCalled();
        });

        it('is remembered apart, so switching to on looks the track up again for its accents', async () => {
            getTrackBeatGrid.mockResolvedValue({ beats: [0.5, 1], downbeats: [0.5] });
            const songOnce = makeSong('cached-then-on');
            const cachedAnswer = await loadBeatFxTrackBeats(songOnce, { storedOnly: true }).beats;
            const onAnswer = await loadBeatFxTrackBeats(songOnce).beats;
            expect(cachedAnswer.accented).toBeUndefined();
            expect(onAnswer.accented).toBeDefined();
            expect(getTrackBeatGrid).toHaveBeenCalledTimes(2);
        });
    });

    describe('an online track not cached yet', () => {
        const readingGrid = async (_key: string, readMid: () => Promise<Float32Array | null>) => (
            await readMid() ? { beats: [0.5, 1], downbeats: [0.5] } : null
        );
        beforeEach(() => {
            vi.stubGlobal('navigator', { gpu: {} });
            readLocalTrackBytes.mockResolvedValue(null);
            // A once-value a case did not use up must not reach the next one.
            getPrefetchedData.mockReset();
            getPrefetchedData.mockReturnValue(null);
            isUrlValid.mockReset();
            isUrlValid.mockReturnValue(true);
            playingSourceOf.mockReset();
            playingSourceOf.mockReturnValue(null);
        });

        it('reads the stream URL its playback resolved', async () => {
            getTrackBeatGrid.mockImplementationOnce(readingGrid);
            getPrefetchedData.mockReturnValueOnce({ audioUrl: 'https://stream.example/a.m4a', audioUrlFetchedAt: Date.now() });
            const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => ({ size: 9, arrayBuffer: async () => new ArrayBuffer(9) }) }));
            vi.stubGlobal('fetch', fetchMock);
            const answer = await loadBeatFxTrackBeats(makeSong('streamed')).beats;
            expect(fetchMock).toHaveBeenCalledWith('https://stream.example/a.m4a');
            expect(answer.source).toBe('beat_this');
            vi.unstubAllGlobals();
        });

        it('reads the URL the player plays for it after the prefetch entry went stale', async () => {
            getTrackBeatGrid.mockImplementationOnce(readingGrid);
            playingSourceOf.mockReturnValueOnce('https://stream.example/playing.m4a');
            isUrlValid.mockReturnValueOnce(false);
            getPrefetchedData.mockReturnValueOnce({ audioUrl: 'https://stream.example/old.m4a', audioUrlFetchedAt: 0 });
            const fetchMock = vi.fn<(url: string) => Promise<unknown>>(async () => ({ ok: true, blob: async () => ({ size: 9, arrayBuffer: async () => new ArrayBuffer(9) }) }));
            vi.stubGlobal('fetch', fetchMock);
            const answer = await loadBeatFxTrackBeats(makeSong('looped')).beats;
            expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['https://stream.example/playing.m4a']);
            expect(answer.source).toBe('beat_this');
            vi.unstubAllGlobals();
        });

        it('falls back to a young prefetch URL, and does not ask the playing URL twice', async () => {
            getTrackBeatGrid.mockImplementationOnce(readingGrid);
            playingSourceOf.mockReturnValueOnce('https://stream.example/dead.m4a');
            getPrefetchedData.mockReturnValueOnce({ audioUrl: 'https://stream.example/fresh.m4a', audioUrlFetchedAt: Date.now() });
            const fetchMock = vi.fn(async (url: string) => (url.endsWith('dead.m4a')
                ? Promise.reject(new Error('403'))
                : { ok: true, blob: async () => ({ size: 9, arrayBuffer: async () => new ArrayBuffer(9) }) }));
            vi.stubGlobal('fetch', fetchMock);
            const answer = await loadBeatFxTrackBeats(makeSong('refetched')).beats;
            expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['https://stream.example/dead.m4a', 'https://stream.example/fresh.m4a']);
            expect(answer.source).toBe('beat_this');

            getTrackBeatGrid.mockImplementationOnce(readingGrid);
            playingSourceOf.mockReturnValueOnce('https://stream.example/dead.m4a');
            getPrefetchedData.mockReturnValueOnce({ audioUrl: 'https://stream.example/dead.m4a', audioUrlFetchedAt: Date.now() });
            fetchMock.mockClear();
            await loadBeatFxTrackBeats(makeSong('same-dead')).beats;
            expect(fetchMock).toHaveBeenCalledTimes(1);
            vi.unstubAllGlobals();
        });

        it('reads no stream at all for a track playing a representation', async () => {
            const transcoded = makeSong('transcoded');
            analysisTarget.mockReturnValueOnce({ key: 'transcoded@rep', representation: { url: 'folia-rep://x' } });
            getTrackBeatGrid.mockImplementationOnce(readingGrid);
            playingSourceOf.mockReturnValue('https://stream.example/original.m4a');
            readLocalTrackBytes.mockResolvedValueOnce({ skipped: 'the playback representation could not be read' });
            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);
            const answer = await loadBeatFxTrackBeats(transcoded).beats;
            expect(fetchMock).not.toHaveBeenCalled();
            expect(answer.source).toBe('none');
            vi.unstubAllGlobals();
        });

        it('says to ask again while playback has no URL for it yet', async () => {
            getTrackBeatGrid.mockImplementationOnce(readingGrid);
            getPrefetchedData.mockReturnValueOnce(null);
            const answer = await loadBeatFxTrackBeats(makeSong('unresolved')).beats;
            expect(answer.source).toBe('none');
            expect(answer.retry).toBe(true);
            vi.unstubAllGlobals();
        });
    });

    describe('why a track has no bytes (分轨调音台 says it)', () => {
        const audio = { ok: true, blob: async () => ({ size: 9, arrayBuffer: async () => new ArrayBuffer(9) }) };
        // A fetch stand-in an assertion failed past must not reach the next case.
        afterEach(() => {
            vi.unstubAllGlobals();
        });
        beforeEach(() => {
            readLocalTrackBytes.mockResolvedValue(null);
            getPrefetchedData.mockReset();
            getPrefetchedData.mockReturnValue(null);
            playingSourceOf.mockReset();
            playingSourceOf.mockReturnValue(null);
            whyNotTheSong.mockReset();
            whyNotTheSong.mockResolvedValue(null);
        });

        it('is notCached with no URL to read', async () => {
            const read = await readTrackBytes(makeSong('why-none'), 'why-none', null);
            expect(read.missing).toBe('notCached');
            expect(whyNoTrackBytes('why-none')).toBe('notCached');
        });

        it('is preview when the stream is a clip', async () => {
            playingSourceOf.mockReturnValue('https://stream.example/clip.m4a');
            whyNotTheSong.mockResolvedValue('a preview clip');
            vi.stubGlobal('fetch', vi.fn(async () => audio));
            const read = await readTrackBytes(makeSong('why-clip'), 'why-clip', null);
            expect(read.missing).toBe('preview');
            vi.unstubAllGlobals();
        });

        it('is unreadable when the request fails, or a local file there cannot be read', async () => {
            playingSourceOf.mockReturnValue('https://stream.example/gone.m4a');
            vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('403'))));
            expect((await readTrackBytes(makeSong('why-403'), 'why-403', null)).missing).toBe('unreadable');
            vi.unstubAllGlobals();

            readLocalTrackBytes.mockResolvedValueOnce({ skipped: 'the playback representation could not be read' });
            const read = await readTrackBytes(makeSong('why-rep'), 'why-rep', { url: 'folia-rep://x' } as never);
            expect(read.missing).toBe('unreadable');
            expect(read.note).toBe('the playback representation could not be read');
        });

        it('keeps the playing URL\'s clip over the prefetch URL\'s failed request', async () => {
            playingSourceOf.mockReturnValue('https://stream.example/clip.m4a');
            getPrefetchedData.mockReturnValue({ audioUrl: 'https://stream.example/other.m4a', audioUrlFetchedAt: Date.now() });
            whyNotTheSong.mockResolvedValueOnce('a preview clip');
            vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('clip.m4a') ? audio : Promise.reject(new Error('403')))));
            expect((await readTrackBytes(makeSong('why-clip-first'), 'why-clip-first', null)).missing).toBe('preview');
        });

        it('is preview for a media-cache copy that is not the whole song', async () => {
            readLocalTrackBytes.mockResolvedValueOnce({ skipped: 'the copy in the media cache is a preview clip' });
            expect((await readTrackBytes(makeSong('why-cached-clip'), 'why-cached-clip', null)).missing).toBe('preview');
        });

        it('is forgotten once a read of the key has bytes', async () => {
            await readTrackBytes(makeSong('why-later'), 'why-later', null);
            expect(whyNoTrackBytes('why-later')).toBe('notCached');
            readLocalTrackBytes.mockResolvedValueOnce({ bytes: new ArrayBuffer(4) });
            const read = await readTrackBytes(makeSong('why-later'), 'why-later', null);
            expect(read.bytes?.byteLength).toBe(4);
            expect(whyNoTrackBytes('why-later')).toBeUndefined();
        });
    });
});
