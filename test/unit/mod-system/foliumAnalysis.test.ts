import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModRuntimeInfo } from '@/mods/types';
import type { SongResult } from '@/types';
import type { FoliumBeatAnalysis, FoliumSong } from '@/mods/folium/contract';
import { toFoliumSong } from '@/mods/folium/dto';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { createFoliumAnalysisService, registerFoliumAnalysisSource, type FoliumAnalysisSource } from '@/mods/folium/analysis/service';
import { FOLIUM_HOST_ANALYSIS_SOURCE, toFoliumBeatAnalysis, toFoliumDrumHits, toFoliumVocalEnvelope } from '@/mods/runtime/analysis/hostAnalysis';
import type { AccentedBeatGrid } from '@/services/analysis/beatGrid';
import type { VocalEnvelope } from '@/services/analysis/vocalEnvelope';
import type * as VocalEnvelopeModule from '@/services/analysis/vocalEnvelope';

// test/unit/mod-system/foliumAnalysis.test.ts
// Folium 2.5 `folium.analysis`: the service seam, the projections of stored analysis into public shapes,
// and the host source choosing the displayed/song DTO and reading stored analysis only (never generating).

const mocks = vi.hoisted(() => ({
    readStoredBeatGrid: vi.fn(),
    loadStoredDrumHits: vi.fn(),
    loadStoredWholeVocalEnvelope: vi.fn(),
    drumCoverage: vi.fn(),
    getPlaybackAnalysisTarget: vi.fn((song: { id?: unknown }) => ({ key: `analysis:${String(song.id)}`, representation: null })),
}));

vi.mock('@/services/analysis/beatGrid', () => ({ readStoredBeatGrid: mocks.readStoredBeatGrid }));
vi.mock('@/services/analysis/drumHits', () => ({
    loadStoredDrumHits: mocks.loadStoredDrumHits,
    drumCoverage: mocks.drumCoverage,
    DRUMLESS_COVERAGE: 0.08,
}));
vi.mock('@/services/analysis/vocalEnvelope', async (importOriginal) => {
    const actual = await importOriginal<typeof VocalEnvelopeModule>();
    return { ...actual, loadStoredWholeVocalEnvelope: mocks.loadStoredWholeVocalEnvelope };
});
vi.mock('@/services/playbackRecovery/representationRegistry', () => ({ getPlaybackAnalysisTarget: mocks.getPlaybackAnalysisTarget }));

const mod = (id: string): ModRuntimeInfo => ({
    id, name: `Mod ${id}`, version: '1.0.0', author: null, description: null, permissions: [],
    status: 'loaded', error: null, enabled: true, trustStale: false, signature: { status: 'unsigned', reason: null, keyId: null, keyLabel: null, signedAt: null }, devSource: false, experimental: [], embedOrigins: [],
    folia: null, hasMain: false, clientUrl: null,
});
const song = (id: string): FoliumSong => ({ id, title: id, artist: 'A', album: null, source: 'local', ref: `song-${id}` });
const hostSong = (id: string) => ({
    id, name: `song ${id}`, artists: [{ id: 1, name: 'A' }], album: { id: 1, name: 'Album' }, durationMs: 1000,
} as unknown as SongResult);

const initialPlayback = usePlaybackStore.getState();

let seenSong: FoliumSong | null | undefined;
let source: FoliumAnalysisSource;
beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.getPlaybackAnalysisTarget.mockImplementation((value: { id?: unknown }) => ({ key: `analysis:${String(value.id)}`, representation: null }));
    usePlaybackStore.setState(initialPlayback, true);
    seenSong = undefined;
    source = {
        getBeats: async (value) => { seenSong = value; return { key: 'k', times: [1], strengths: [1], kinds: [0], downbeats: [] } as FoliumBeatAnalysis; },
        getDrums: async (value) => { seenSong = value; return null; },
        getVocalEnvelope: async (value) => { seenSong = value; return null; },
    };
    registerFoliumAnalysisSource(source);
});
afterEach(() => { registerFoliumAnalysisSource(null); vi.restoreAllMocks(); });

describe('createFoliumAnalysisService', () => {
    it('reads the displayed song with no argument and passes a song DTO through', async () => {
        const service = createFoliumAnalysisService('main');
        await expect(service.getBeats()).resolves.toMatchObject({ key: 'k' });
        expect(seenSong).toBeNull();
        const dto = song('one');
        await service.getDrums(dto);
        expect(seenSong).toBe(dto);
        await service.getVocalEnvelope(dto);
        expect(seenSong).toBe(dto);
    });

    it('rejects malformed song arguments and is unavailable outside the main window or before installation', async () => {
        await expect(createFoliumAnalysisService('main').getBeats('nope' as unknown as FoliumSong)).rejects.toThrow('invalid-arguments');
        await expect(createFoliumAnalysisService('export').getBeats()).rejects.toThrow('analysis-unavailable-in-export-context');
        registerFoliumAnalysisSource(null);
        await expect(createFoliumAnalysisService('main').getBeats()).rejects.toThrow('analysis-unavailable-in-main-context');
    });
});

describe('stored analysis projections', () => {
    it('maps a stored beat grid and its accents to the public array shape', () => {
        const grid: AccentedBeatGrid = {
            beats: [1, 2, 3],
            downbeats: [1],
            accents: { v: 10, impact: [0.2, 0.9, 0.4], low: [0.1, 0.2, 0.3], mid: [0.2, 0.3, 0.1], high: [0.7, 0.5, 0.6], rhythmic: [1, 1, 0], pulse: [1, 0, 1], trackScale: 0.8 },
        };
        const beats = toFoliumBeatAnalysis('key', grid);
        expect(beats).toMatchObject({
            key: 'key', times: [1, 2, 3], strengths: [0.2, 0.9, 0.4], kinds: [1, 0, 0], downbeats: [1],
        });
        expect(beats.accents).toEqual({
            impact: [0.2, 0.9, 0.4], low: [0.1, 0.2, 0.3], mid: [0.2, 0.3, 0.1], high: [0.7, 0.5, 0.6],
            rhythmic: [true, true, false], pulse: [true, false, true], trackScale: 0.8,
        });
        expect(Object.isFrozen(beats) && Object.isFrozen(beats.times) && Object.isFrozen(beats.accents)).toBe(true);
    });

    it('gives every beat full strength when the stored grid has no accents', () => {
        const beats = toFoliumBeatAnalysis('key', { beats: [1, 2], downbeats: [2] });
        expect(beats.strengths).toEqual([1, 1]);
        expect(beats.kinds).toEqual([0, 1]);
        expect(beats.accents).toBeUndefined();
    });

    it('copies stored drum hits to the public arrays', () => {
        const hits = toFoliumDrumHits('key', { times: Float64Array.from([0.5, 2]), strengths: Float32Array.from([0.4, 1]), kinds: Uint8Array.from([0, 2]) });
        expect(hits.key).toBe('key');
        expect(hits.times).toEqual([0.5, 2]);
        expect(hits.strengths[0]).toBeCloseTo(0.4);
        expect(hits.strengths[1]).toBe(1);
        expect(hits.kinds).toEqual([0, 2]);
        expect(Object.isFrozen(hits) && Object.isFrozen(hits.times)).toBe(true);
    });

    it('averages the stored 50 fps vocal energy down to a 10 fps 0..1 curve', () => {
        const envelope: VocalEnvelope = {
            fps: 50, top: 0, db: Float32Array.from([-60, -40, -30, -25, -20, -10, -30, -20, -15, -25]), onsets: new Uint32Array(),
        };
        const vocal = toFoliumVocalEnvelope('key', envelope);
        expect(vocal.key).toBe('key');
        expect(vocal.fps).toBe(10);
        expect(vocal.levels.length).toBe(2);
        expect(vocal.levels.every((level) => level >= 0 && level <= 1)).toBe(true);
        expect(vocal.levels.some((level) => level > 0)).toBe(true);
    });

    it('maps a silent vocal stem to all zeros instead of full energy', () => {
        const envelope: VocalEnvelope = {
            fps: 50, top: -120, db: new Float32Array(10).fill(-120), onsets: new Uint32Array(),
        };
        expect(toFoliumVocalEnvelope('key', envelope).levels).toEqual([0, 0]);
    });
});

describe('host analysis source', () => {
    it('reads the displayed song with no argument under its playback analysis key, and null with no song', async () => {
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getBeats(null)).toBeNull();
        expect(mocks.readStoredBeatGrid).not.toHaveBeenCalled();
        const current = hostSong('one');
        usePlaybackStore.setState({ currentSong: current });
        mocks.readStoredBeatGrid.mockResolvedValue({ beats: [1, 2], downbeats: [1] });
        const beats = await FOLIUM_HOST_ANALYSIS_SOURCE.getBeats(null);
        expect(mocks.getPlaybackAnalysisTarget).toHaveBeenCalledWith(current);
        expect(mocks.readStoredBeatGrid).toHaveBeenCalledWith('analysis:one');
        expect(beats).toMatchObject({ key: 'analysis:one', times: [1, 2], kinds: [1, 0] });
    });

    it('uses a song DTO\'s ref for another song, and returns null for no or expired ref without reading', async () => {
        const other = hostSong('two');
        const dto = toFoliumSong(other)!;
        usePlaybackStore.setState({ currentSong: hostSong('current') });
        mocks.loadStoredDrumHits.mockResolvedValue(null);
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getDrums(dto)).toBeNull();
        expect(mocks.getPlaybackAnalysisTarget).toHaveBeenCalledWith(other);
        mocks.getPlaybackAnalysisTarget.mockClear();
        mocks.loadStoredDrumHits.mockClear();
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getDrums({ ...dto, ref: 'song-unknown' })).toBeNull();
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getDrums({ ...dto, ref: null })).toBeNull();
        expect(mocks.getPlaybackAnalysisTarget).not.toHaveBeenCalled();
        expect(mocks.loadStoredDrumHits).not.toHaveBeenCalled();
    });

    it('answers null when a stored read fails', async () => {
        usePlaybackStore.setState({ currentSong: hostSong('broken') });
        mocks.readStoredBeatGrid.mockRejectedValue(new Error('cache failed'));
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getBeats(null)).toBeNull();
        expect(console.warn).toHaveBeenCalled();
    });

    it('returns empty drum arrays for a stored analysis the host judged drumless', async () => {
        usePlaybackStore.setState({ currentSong: hostSong('drums') });
        const analysis = {
            hits: { times: Float64Array.from([1]), strengths: Float32Array.from([0.5]), kinds: Uint8Array.from([0]) },
            drumEnergy: new Float32Array([1]), mixEnergy: new Float32Array([1]),
        };
        mocks.loadStoredDrumHits.mockResolvedValue(analysis);
        mocks.drumCoverage.mockReturnValue(0.01);
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getDrums(null)).toEqual({ key: 'analysis:drums', times: [], strengths: [], kinds: [] });
        mocks.drumCoverage.mockReturnValue(0.5);
        expect((await FOLIUM_HOST_ANALYSIS_SOURCE.getDrums(null))?.times).toEqual([1]);
    });

    it('never returns a part-way vocal envelope and reads a silent one as zeros', async () => {
        usePlaybackStore.setState({ currentSong: hostSong('vocal') });
        mocks.loadStoredWholeVocalEnvelope.mockResolvedValueOnce({
            fps: 50, top: 0, db: new Float32Array(10).fill(-30), onsets: new Uint32Array(), from: 2,
        });
        expect(await FOLIUM_HOST_ANALYSIS_SOURCE.getVocalEnvelope(null)).toBeNull();
        mocks.loadStoredWholeVocalEnvelope.mockResolvedValueOnce({
            fps: 50, top: -120, db: new Float32Array(10).fill(-120), onsets: new Uint32Array(),
        });
        expect((await FOLIUM_HOST_ANALYSIS_SOURCE.getVocalEnvelope(null))?.levels).toEqual([0, 0]);
    });

    it('exposes the three stored readers', () => {
        expect(typeof FOLIUM_HOST_ANALYSIS_SOURCE.getBeats).toBe('function');
        expect(typeof FOLIUM_HOST_ANALYSIS_SOURCE.getDrums).toBe('function');
        expect(typeof FOLIUM_HOST_ANALYSIS_SOURCE.getVocalEnvelope).toBe('function');
        expect(mod('probe')).toBeTruthy();
    });
});
