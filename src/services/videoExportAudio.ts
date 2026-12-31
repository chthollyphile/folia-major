import type { SongResult } from '../types';
import { readLocalTrackBytes } from './analysis/trackAudio';
import { getPlaybackAnalysisTarget } from './playbackRecovery/representationRegistry';
import { isCacheableAudioResponse } from './playbackRecovery/mediaCacheGuard';

// src/services/videoExportAudio.ts
// The current song's audio for the opaque direct render: bytes are read from what is already on
// this machine first (transcode representation, media cache, local file or URL, the local library
// handle) and, for an uncached online stream, fetched from the URL the deck is playing, then sent
// to the main process in chunks to a temp file ffmpeg reads for analysis and muxing.

const AUDIO_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export const VIDEO_EXPORT_AUDIO_UNAVAILABLE = 'video-export-audio-unavailable';

const readLocalBytes = async (song: SongResult, audioUrl: string | null, signal?: AbortSignal): Promise<ArrayBuffer | null> => {
    const { representation } = getPlaybackAnalysisTarget(song);
    const found = await readLocalTrackBytes(song, {
        representation,
        audioUrl: audioUrl ?? undefined,
        signal,
    });
    if (found && 'bytes' in found) return found.bytes;
    return null;
};

const downloadBytes = async (audioUrl: string, signal?: AbortSignal): Promise<ArrayBuffer | null> => {
    try {
        const response = await fetch(audioUrl, { signal });
        if (!response.ok) return null;
        const blob = await response.blob();
        if (!isCacheableAudioResponse(response, blob)) return null;
        return blob.arrayBuffer();
    } catch (error) {
        if (!signal?.aborted) console.warn('[VideoExport] Could not download the song audio for export', error);
        return null;
    }
};

/**
 * The bytes of the song the export will mux, or throws VIDEO_EXPORT_AUDIO_UNAVAILABLE when the
 * current source cannot be read as one complete audio file.
 */
export const readCurrentSongAudioForExport = async (song: SongResult, audioUrl: string | null, signal?: AbortSignal): Promise<ArrayBuffer> => {
    signal?.throwIfAborted();
    const local = await readLocalBytes(song, audioUrl, signal);
    signal?.throwIfAborted();
    if (local) return local;
    if (audioUrl && /^https?:\/\//i.test(audioUrl)) {
        const downloaded = await downloadBytes(audioUrl, signal);
        signal?.throwIfAborted();
        if (downloaded) return downloaded;
    }
    throw new Error(VIDEO_EXPORT_AUDIO_UNAVAILABLE);
};

type AudioUploadBridge = {
    openVideoExportAudio?: () => Promise<string>;
    appendVideoExportAudioChunk?: (sessionId: string, data: ArrayBuffer) => Promise<number>;
    abortVideoExportAudio?: (sessionId: string) => Promise<boolean>;
};

/** Uploads audio bytes to a main-owned temp file and resolves with the upload session id. */
export const uploadVideoExportAudio = async (electron: AudioUploadBridge, bytes: ArrayBuffer, signal?: AbortSignal): Promise<string> => {
    const { openVideoExportAudio, appendVideoExportAudioChunk, abortVideoExportAudio } = electron;
    if (!openVideoExportAudio || !appendVideoExportAudioChunk) {
        throw new Error(VIDEO_EXPORT_AUDIO_UNAVAILABLE);
    }
    signal?.throwIfAborted();
    const sessionId = await openVideoExportAudio();
    try {
        for (let offset = 0; offset < bytes.byteLength; offset += AUDIO_UPLOAD_CHUNK_BYTES) {
            signal?.throwIfAborted();
            const end = Math.min(bytes.byteLength, offset + AUDIO_UPLOAD_CHUNK_BYTES);
            await appendVideoExportAudioChunk(sessionId, bytes.slice(offset, end));
        }
        signal?.throwIfAborted();
        return sessionId;
    } catch (error) {
        if (abortVideoExportAudio) await abortVideoExportAudio(sessionId).catch(() => false);
        throw error;
    }
};
