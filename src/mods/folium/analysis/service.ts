import type { FoliumContextKind } from '../contract';
import type {
    FoliumAnalysisService,
    FoliumBeatAnalysis,
    FoliumDrumHits,
    FoliumSong,
    FoliumVocalEnvelope,
} from '../contract';

// src/mods/folium/analysis/service.ts
// `folium.analysis` (Folium 2.5) as a mod sees it, and the seam it goes through. Like the other Folium
// services this module is loaded in the export window too, so it imports no store and nothing of runtime/:
// the main window installs the source (runtime/analysis/hostAnalysis.ts), which reads stored analysis only.

/** The main window's stored analysis for `folium.analysis` (runtime/analysis/hostAnalysis.ts). */
export interface FoliumAnalysisSource {
    /** The stored beats for a song DTO, or the displayed song when null; null when nothing is stored. */
    getBeats(song: FoliumSong | null): Promise<FoliumBeatAnalysis | null>;
    /** The stored drum hits for a song DTO, or the displayed song when null; null when nothing is stored. */
    getDrums(song: FoliumSong | null): Promise<FoliumDrumHits | null>;
    /** The stored vocal envelope for a song DTO, or the displayed song when null; null when nothing is stored. */
    getVocalEnvelope(song: FoliumSong | null): Promise<FoliumVocalEnvelope | null>;
}

let analysisSource: FoliumAnalysisSource | null = null;

/** Installs (or with null removes) the main window's `folium.analysis` source. */
export const registerFoliumAnalysisSource = (source: FoliumAnalysisSource | null) => {
    analysisSource = source;
};

const invalid = (problem: string) => new TypeError(`invalid-arguments: ${problem}`);

/* The song argument: nothing (the displayed song) or a song DTO from the host; anything else is malformed. */
const songArgumentOf = (song: unknown): FoliumSong | null => {
    if (song === undefined || song === null) return null;
    if (typeof song !== 'object' || Array.isArray(song)) throw invalid('song must be a FoliumSong from the host');
    return song as FoliumSong;
};

/** `folium.analysis` for one mod in `context`. */
export const createFoliumAnalysisService = (context: FoliumContextKind): FoliumAnalysisService => {
    const sourceOf = (): FoliumAnalysisSource => {
        if (context !== 'main' || !analysisSource) throw new Error(`analysis-unavailable-in-${context}-context`);
        return analysisSource;
    };
    return Object.freeze({
        getBeats: async (song?: FoliumSong): Promise<FoliumBeatAnalysis | null> => (
            sourceOf().getBeats(songArgumentOf(song))
        ),
        getDrums: async (song?: FoliumSong): Promise<FoliumDrumHits | null> => (
            sourceOf().getDrums(songArgumentOf(song))
        ),
        getVocalEnvelope: async (song?: FoliumSong): Promise<FoliumVocalEnvelope | null> => (
            sourceOf().getVocalEnvelope(songArgumentOf(song))
        ),
    });
};
