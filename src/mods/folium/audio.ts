import type { MotionValue } from 'framer-motion';
import type { AudioBands } from '@/types';
import { normalizeAudioLevel } from '@/utils/audioLevel';
import type { FoliumAudio, FoliumAudioBands } from './contract';

// src/mods/folium/audio.ts
// Projects the host's analyser MotionValues into the public FoliumAudio.

export interface FoliumAudioSource {
    audioPower?: MotionValue<number>;
    audioBands?: AudioBands;
}

/**
 * `readSource` is called on every read, so the caller can swap the underlying
 * MotionValues (a new props object) without remounting the mod.
 */
export const createFoliumAudio = (readSource: () => FoliumAudioSource): FoliumAudio => {
    const bands: { -readonly [K in keyof FoliumAudioBands]: number } = { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0 };
    return Object.freeze({
        getPower: () => normalizeAudioLevel(readSource().audioPower?.get()),
        getBands: () => {
            const source = readSource().audioBands;
            bands.bass = normalizeAudioLevel(source?.bass.get());
            bands.lowMid = normalizeAudioLevel(source?.lowMid.get());
            bands.mid = normalizeAudioLevel(source?.mid.get());
            bands.vocal = normalizeAudioLevel(source?.vocal.get());
            bands.treble = normalizeAudioLevel(source?.treble.get());
            return bands;
        },
        getSpectrum: () => {
            const spectrum = readSource().audioBands?.spectrum?.get();
            return spectrum && spectrum.length > 0 ? spectrum : null;
        },
    });
};

let rootAudioSource: (() => FoliumAudioSource) | null = null;
const NO_AUDIO: FoliumAudioSource = Object.freeze({});

/** Installs (or with null removes) the source of the root `folium.audio` (runtime/audio/hostAudio.ts). */
export const registerFoliumRootAudioSource = (source: (() => FoliumAudioSource) | null) => {
    rootAudioSource = source;
};

/**
 * `folium.audio` (Folium 2.5): the host's live analyser for every mod, not only a mounted visualizer or
 * background. Without a source (the export window, before the main window installs it) it reads silence.
 */
export const createFoliumRootAudio = (): FoliumAudio => createFoliumAudio(() => rootAudioSource?.() ?? NO_AUDIO);
