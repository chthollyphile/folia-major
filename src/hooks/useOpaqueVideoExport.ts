import { useCallback, useRef } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import type { OpaqueVideoFormatId, VideoExportFrameRate, VideoExportPreset, VideoExportStartMode, VideoExportState } from '../types/videoExport';
import { DEFAULT_VIDEO_EXPORT_FPS, idleVideoExportState, sanitizeVideoExportFrameRate } from '../types/videoExport';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { currentTime } from '../stores/motionSignals';
import { readCurrentSongAudioForExport, uploadVideoExportAudio, VIDEO_EXPORT_AUDIO_UNAVAILABLE } from '../services/videoExportAudio';

// src/hooks/useOpaqueVideoExport.ts
// The opaque branch of the direct render export: the main process renders the visualizer off-screen
// on a synthetic clock with the theme background, precomputes the song's audio-reactive series and
// muxes the song's audio into the output through the user's full ffmpeg (electron/opaqueExport/).
// Unlike the window recording it does not resize or take over the main window, and playback goes on
// meanwhile. Progress lands in the same export state the remote window shows, with `kind: 'opaque'`.

type UseOpaqueVideoExportOptions = {
    setExportState: React.Dispatch<React.SetStateAction<VideoExportState>>;
    /** Shared with the window recording and alpha export: only one export runs at a time. */
    runningRef: React.RefObject<boolean>;
};

export const useOpaqueVideoExport = ({ setExportState, runningRef }: UseOpaqueVideoExportOptions) => {
    const { t } = useTranslation();
    const activeRef = useRef(false);
    const cancelRequestedRef = useRef(false);
    const abortRef = useRef<AbortController | null>(null);

    const errorText = useCallback((code: string | undefined) => (
        code ? t(`mods.errors.${code}`, { value: code, defaultValue: code }) : t('remote.error')
    ), [t]);

    const startOpaqueExport = useCallback(async (preset: VideoExportPreset, startMode: VideoExportStartMode, format: OpaqueVideoFormatId, fps: VideoExportFrameRate = DEFAULT_VIDEO_EXPORT_FPS) => {
        const electron = window.electron;
        if (runningRef.current) {
            return;
        }
        if (
            !electron?.startOpaqueVideoExport
            || !electron.onOpaqueVideoExportProgress
            || !electron.openVideoExportAudio
            || !electron.appendVideoExportAudioChunk
            || !electron.abortVideoExportAudio
        ) {
            setExportState({ ...idleVideoExportState(), kind: 'opaque', status: 'error', presetId: preset.id, error: t('mods.errors.export-unavailable') });
            return;
        }
        const startOpaqueVideoExport = electron.startOpaqueVideoExport;
        const onOpaqueVideoExportProgress = electron.onOpaqueVideoExportProgress;
        const openVideoExportAudio = electron.openVideoExportAudio;
        const appendVideoExportAudioChunk = electron.appendVideoExportAudioChunk;
        const abortVideoExportAudio = electron.abortVideoExportAudio;
        const playback = usePlaybackStore.getState();
        const song = playback.currentSong;
        if (!song) {
            setExportState({ ...idleVideoExportState(), kind: 'opaque', status: 'error', presetId: preset.id, error: t('export.noRecordableContent') });
            return;
        }

        runningRef.current = true;
        activeRef.current = true;
        cancelRequestedRef.current = false;
        const abortController = new AbortController();
        abortRef.current = abortController;
        const startSec = startMode === 'from-start' ? 0 : Math.max(0, currentTime.get());
        const songDuration = Number.isFinite(playback.duration) && playback.duration > startSec ? playback.duration : 0;
        // 0 lets the main process end two seconds after the last lyric line.
        const endSec = songDuration;
        setExportState({
            ...idleVideoExportState(),
            kind: 'opaque',
            status: 'preparing',
            presetId: preset.id,
            duration: songDuration > 0 ? songDuration - startSec : 0,
        });

        const unsubscribe = onOpaqueVideoExportProgress((progress) => {
            if (!activeRef.current) return;
            if (progress.phase === 'rendering' && !progress.message) {
                setExportState(prev => ({ ...prev, status: 'recording', progress: Math.min(1, progress.percent / 100) }));
            } else if (progress.phase === 'done') {
                setExportState(prev => ({ ...prev, status: 'finalizing', progress: 1 }));
            }
        });

        let audioSessionId: string | null = null;
        try {
            let bytes: ArrayBuffer;
            try {
                bytes = await readCurrentSongAudioForExport(song, playback.audioSrc ?? null, abortController.signal);
            } catch (error) {
                console.warn('[VideoExportOpaque] Could not read the song audio', error);
                if (!cancelRequestedRef.current) {
                    setExportState({
                        ...idleVideoExportState(),
                        kind: 'opaque',
                        status: 'error',
                        presetId: preset.id,
                        error: t('export.audioUnavailable'),
                    });
                } else {
                    setExportState(idleVideoExportState());
                }
                return;
            }
            if (cancelRequestedRef.current) {
                setExportState(idleVideoExportState());
                return;
            }
            const sessionId = await uploadVideoExportAudio(
                { openVideoExportAudio, appendVideoExportAudioChunk, abortVideoExportAudio },
                bytes,
                abortController.signal,
            );
            audioSessionId = sessionId;
            if (cancelRequestedRef.current) {
                setExportState(idleVideoExportState());
                return;
            }
            const title = song.name?.trim() || 'folia-export';
            const result = await startOpaqueVideoExport({
                codec: format,
                width: preset.width,
                height: preset.height,
                fps: sanitizeVideoExportFrameRate(fps),
                startSec,
                endSec,
                defaultName: `${title}-${preset.width}x${preset.height}`,
                audioSessionId: sessionId,
            });
            if (result.canceled || result.cancelled) {
                setExportState(idleVideoExportState());
                return;
            }
            if (!result.ok) {
                setExportState({ ...idleVideoExportState(), kind: 'opaque', status: 'error', presetId: preset.id, error: errorText(result.error) });
                return;
            }
            if (result.warnings?.length) {
                console.warn('[VideoExportOpaque] finished with warnings', result.warnings);
            }
            setExportState(prev => ({ ...prev, status: 'done', progress: 1, filePath: result.outputPath ?? null }));
        } catch (error) {
            console.warn('[VideoExportOpaque] export failed', error);
            if (error instanceof Error && error.message === VIDEO_EXPORT_AUDIO_UNAVAILABLE) {
                setExportState({ ...idleVideoExportState(), kind: 'opaque', status: 'error', presetId: preset.id, error: t('export.audioUnavailable') });
            } else if (!cancelRequestedRef.current) {
                setExportState({ ...idleVideoExportState(), kind: 'opaque', status: 'error', presetId: preset.id, error: errorText(undefined) });
            } else {
                setExportState(idleVideoExportState());
            }
        } finally {
            if (audioSessionId) {
                // The main process took the upload before running the export; an early failure leaves it open.
                await abortVideoExportAudio(audioSessionId).catch(() => false);
            }
            unsubscribe();
            activeRef.current = false;
            cancelRequestedRef.current = false;
            abortRef.current = null;
            runningRef.current = false;
        }
    }, [errorText, runningRef, setExportState, t]);

    /** Ends a running opaque render without a file. Returns whether one was running. */
    const cancelOpaqueExport = useCallback(() => {
        if (!activeRef.current) return false;
        cancelRequestedRef.current = true;
        abortRef.current?.abort();
        void window.electron?.cancelOpaqueVideoExport?.();
        return true;
    }, []);

    return { startOpaqueExport, cancelOpaqueExport };
};
