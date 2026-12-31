import type { VideoExportAudioAnalysis } from '../../types/videoExport';

// src/mods/export/exportAudioAnalysis.ts
// Decodes the audio-reactive series the main process precomputed for an opaque export and picks
// the series values belonging to one rendered frame. The payload is base64 so a full song's
// 1024-bin spectrum crosses the executeJavaScript boundary as one compact string.

export interface DecodedAudioAnalysis {
    fps: number;
    startSec: number;
    frameCount: number;
    binCount: number;
    spectrum: Uint8Array<ArrayBuffer>;
    power: Float32Array<ArrayBuffer>;
    bass: Float32Array<ArrayBuffer>;
    lowMid: Float32Array<ArrayBuffer>;
    mid: Float32Array<ArrayBuffer>;
    vocal: Float32Array<ArrayBuffer>;
    treble: Float32Array<ArrayBuffer>;
}

const decodeBase64 = (value: string): Uint8Array<ArrayBuffer> => {
    const binary = atob(value);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
};

const decodeFloatSeries = (value: string, frameCount: number): Float32Array<ArrayBuffer> => {
    const bytes = decodeBase64(value);
    const view = new DataView(bytes.buffer);
    const read = Math.min(frameCount, Math.floor(bytes.byteLength / 4));
    const out = new Float32Array(new ArrayBuffer(frameCount * 4));
    for (let index = 0; index < read; index += 1) {
        out[index] = view.getFloat32(index * 4, true);
    }
    return out;
};

/** Null when the payload is missing or malformed: the page then keeps its silent audio state. */
export const decodeAudioAnalysis = (analysis: VideoExportAudioAnalysis | null | undefined): DecodedAudioAnalysis | null => {
    if (!analysis || typeof analysis !== 'object') return null;
    const { fps, startSec, frameCount, binCount } = analysis;
    if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(startSec) || !Number.isInteger(frameCount) || frameCount <= 0
        || !Number.isInteger(binCount) || binCount <= 0) {
        return null;
    }
    if (typeof analysis.spectrum !== 'string' || typeof analysis.power !== 'string') return null;
    try {
        const spectrum = decodeBase64(analysis.spectrum);
        if (spectrum.byteLength < frameCount * binCount) return null;
        const bands = {
            power: decodeFloatSeries(analysis.power, frameCount),
            bass: decodeFloatSeries(analysis.bass, frameCount),
            lowMid: decodeFloatSeries(analysis.lowMid, frameCount),
            mid: decodeFloatSeries(analysis.mid, frameCount),
            vocal: decodeFloatSeries(analysis.vocal, frameCount),
            treble: decodeFloatSeries(analysis.treble, frameCount),
        };
        return { fps, startSec, frameCount, binCount, spectrum, ...bands };
    } catch (error) {
        console.warn('[VideoExport] Could not decode the audio analysis payload', error);
        return null;
    }
};

export const audioFrameIndex = (analysis: Pick<DecodedAudioAnalysis, 'fps' | 'startSec' | 'frameCount'>, tSec: number): number => {
    const index = Math.round((tSec - analysis.startSec) * analysis.fps);
    return Math.max(0, Math.min(analysis.frameCount - 1, index));
};

export const audioSpectrumForFrame = (analysis: DecodedAudioAnalysis, index: number): Uint8Array<ArrayBuffer> => (
    new Uint8Array(analysis.spectrum.buffer, index * analysis.binCount, analysis.binCount)
);
