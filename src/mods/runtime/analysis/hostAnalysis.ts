import type { SongResult } from '@/types';
import { selectDisplaySong, usePlaybackStore } from '@/stores/usePlaybackStore';
import { getPlaybackAnalysisTarget } from '@/services/playbackRecovery/representationRegistry';
import { readStoredBeatGrid, type AccentedBeatGrid } from '@/services/analysis/beatGrid';
import { DRUMLESS_COVERAGE, drumCoverage, loadStoredDrumHits } from '@/services/analysis/drumHits';
import { loadStoredWholeVocalEnvelope, vocalEnvelopeEnergy, type VocalEnvelope } from '@/services/analysis/vocalEnvelope';
import type {
    FoliumBeatAccents,
    FoliumBeatAnalysis,
    FoliumDrumHits,
    FoliumSong,
    FoliumVocalEnvelope,
} from '../../folium/contract';
import { resolveFoliumSongRef } from '../../folium/dto';
import { registerFoliumAnalysisSource, type FoliumAnalysisSource } from '../../folium/analysis/service';

// src/mods/runtime/analysis/hostAnalysis.ts
// The main window's source of `folium.analysis` (Folium 2.5): the stored beat, drum and vocal analysis
// for a song, read as it is. Only the cache readers are used - never getTrackBeatGrid, loadTrackDrumHits
// or the stem runs - so a mod reading analysis never starts a model run or a stem separation.

const ANALYSIS_API_FPS = 10;

/* The song DTO names, or the displayed song when no argument was given. A DTO without a host ref names none. */
const songOf = (song: FoliumSong | null): SongResult | null => {
    if (song === null) return selectDisplaySong(usePlaybackStore.getState()) ?? null;
    if (typeof song.ref !== 'string' || !song.ref) return null;
    return resolveFoliumSongRef(song.ref) ?? null;
};

const numbersOf = (values: ArrayLike<number>): readonly number[] => Object.freeze(Array.from(values));

const accentsOf = (accents: NonNullable<AccentedBeatGrid['accents']>): FoliumBeatAccents => Object.freeze({
    impact: numbersOf(accents.impact),
    low: numbersOf(accents.low),
    mid: numbersOf(accents.mid),
    high: numbersOf(accents.high),
    rhythmic: Object.freeze(Array.from(accents.rhythmic, (value) => value !== 0)),
    pulse: Object.freeze(Array.from(accents.pulse, (value) => value !== 0)),
    trackScale: accents.trackScale,
});

/* The public beat analysis: the stored grid, with the index-aligned arrays the contract asks for. */
export const toFoliumBeatAnalysis = (key: string, grid: AccentedBeatGrid): FoliumBeatAnalysis => {
    const downbeats = new Set(grid.downbeats);
    const accents = grid.accents ? accentsOf(grid.accents) : undefined;
    return Object.freeze({
        key,
        times: numbersOf(grid.beats),
        strengths: accents ? accents.impact : Object.freeze(grid.beats.map(() => 1)),
        kinds: Object.freeze(grid.beats.map((time) => downbeats.has(time) ? 1 : 0)),
        downbeats: numbersOf(grid.downbeats),
        ...(accents ? { accents } : {}),
    });
};

/** The public drum hits: the stored hit lists copied out as plain arrays. */
export const toFoliumDrumHits = (key: string, hits: { times: ArrayLike<number>; strengths: ArrayLike<number>; kinds: ArrayLike<number> }): FoliumDrumHits => (
    Object.freeze({ key, times: numbersOf(hits.times), strengths: numbersOf(hits.strengths), kinds: numbersOf(hits.kinds) })
);

/**
 * The public vocal envelope: the stored 50 fps vocal energy (the same 0..1 scale builtin visualizers
 * read, averaged into 100 ms frames) made to the 10 fps the contract gives. A silent stem reads 0.
 */
export const toFoliumVocalEnvelope = (key: string, envelope: VocalEnvelope): FoliumVocalEnvelope => {
    const energy = vocalEnvelopeEnergy(envelope);
    const step = Math.max(1, Math.round((envelope.fps || ANALYSIS_API_FPS) / ANALYSIS_API_FPS));
    const levels: number[] = [];
    for (let from = 0; from < energy.length; from += step) {
        const to = Math.min(energy.length, from + step);
        let sum = 0;
        for (let frame = from; frame < to; frame += 1) sum += energy[frame];
        levels.push(sum / (to - from));
    }
    return Object.freeze({ key, fps: ANALYSIS_API_FPS, levels: Object.freeze(levels) });
};

/* Reads a cache entry; a failed cache read is no analysis, like none stored. */
const storedOf = async <T>(what: string, read: () => Promise<T | null>): Promise<T | null> => {
    try {
        return await read();
    } catch (error) {
        console.warn(`[FoliumAnalysis] ${what}: cache read failed`, error);
        return null;
    }
};

const targetOf = (song: FoliumSong | null): { key: string; song: SongResult } | null => {
    const resolved = songOf(song);
    if (!resolved) return null;
    return { key: getPlaybackAnalysisTarget(resolved).key, song: resolved };
};

export const FOLIUM_HOST_ANALYSIS_SOURCE: FoliumAnalysisSource = Object.freeze({
    getBeats: async (song: FoliumSong | null): Promise<FoliumBeatAnalysis | null> => {
        const target = targetOf(song);
        if (!target) return null;
        const grid = await storedOf('beats', () => readStoredBeatGrid(target.key));
        return grid ? toFoliumBeatAnalysis(target.key, grid) : null;
    },
    getDrums: async (song: FoliumSong | null): Promise<FoliumDrumHits | null> => {
        const target = targetOf(song);
        if (!target) return null;
        const analysis = await storedOf('drums', () => loadStoredDrumHits(target.key));
        if (!analysis) return null;
        // The host stores the raw separated hits even when the track was judged drumless; the public
        // contract says such a track has no drum hits.
        if (drumCoverage(analysis.drumEnergy, analysis.mixEnergy) < DRUMLESS_COVERAGE) {
            return toFoliumDrumHits(target.key, { times: [], strengths: [], kinds: [] });
        }
        return toFoliumDrumHits(target.key, analysis.hits);
    },
    getVocalEnvelope: async (song: FoliumSong | null): Promise<FoliumVocalEnvelope | null> => {
        const target = targetOf(song);
        if (!target) return null;
        const envelope = await storedOf('vocal envelope', () => loadStoredWholeVocalEnvelope(target.key));
        if (!envelope || envelope.from) return null;
        return toFoliumVocalEnvelope(target.key, envelope);
    },
});

let installed = false;

/** Installs the main window's `folium.analysis` source (main window only; idempotent). */
export const installFoliumHostAnalysis = () => {
    if (installed) return;
    installed = true;
    registerFoliumAnalysisSource(FOLIUM_HOST_ANALYSIS_SOURCE);
};
