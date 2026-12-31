import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import type { SongResult } from '../types';
import type { RemoteControlCommand } from '../types/remoteControl';
import type { VideoExportPreset, VideoExportState } from '../types/videoExport';
import { idleVideoExportState } from '../types/videoExport';
import {
    buildDefaultVideoExportFileName,
    getAudioElementCaptureStream,
    getMainWindowVideoCaptureStream,
    getVideoExportRecorderOptions,
    getSupportedVideoExportFormat,
    installVideoExportCursorGuard,
    isWindowsAacVideoExport,
    needsVideoExportAudioResampling,
    prepareVideoExportAudio,
    stopMediaStream,
    wait,
    waitForExportViewport,
} from '../services/electronVideoExport';
import {
    createPresetSizedVideoStream,
    isVideoExportFramePipelineSupported,
} from '../services/videoExportFramePipeline';
import { useTranslation } from 'react-i18next';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import { useAppChromeStore } from '../stores/useAppChromeStore';
import { setIsPanelOpen } from '../stores/useAppViewStore';
import { currentTime } from '../stores/motionSignals';
import { isHifiRoute } from '../services/hifi/hifiPlayback';
import { isExternalRoute } from '../services/onlineMusic/externalPlayback';
import { isSamePlaybackSong } from '../utils/appPlaybackGuards';
import { shownLoopMode } from '../utils/loopMode';
import { useAlphaVideoExport } from './useAlphaVideoExport';
import { useOpaqueVideoExport } from './useOpaqueVideoExport';

// src/hooks/useElectronVideoExportController.ts
// Records the real player window so audio.currentTime remains the single animation clock.
type UseElectronVideoExportControllerOptions = {
    isElectronWindow: boolean;
    audioRef: RefObject<HTMLAudioElement | null>;
    navigateToPlayer: () => void;
    pausePlayback: () => void;
    resumePlayback: () => Promise<void>;
};

const COUNTDOWN_SECONDS = 3;

export const useElectronVideoExportController = ({
    isElectronWindow,
    audioRef,
    navigateToPlayer,
    pausePlayback,
    resumePlayback,
}: UseElectronVideoExportControllerOptions) => {
    // Read here rather than passed in: store fields, a module-level motion signal, or i18n.
    const { t } = useTranslation();
    const currentSong = usePlaybackStore(state => state.currentSong);
    const duration = usePlaybackStore(state => state.duration);
    const setIsPlayerChromeHidden = useAppChromeStore(state => state.setIsPlayerChromeHidden);

    const [exportState, setExportState] = useState<VideoExportState>(idleVideoExportState);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const stopIntentRef = useRef<'save' | 'discard' | null>(null);
    const audioSetupAbortRef = useRef<AbortController | null>(null);
    const runningRef = useRef(false);
    const { startAlphaExport, cancelAlphaExport } = useAlphaVideoExport({ setExportState, runningRef });
    const { startOpaqueExport, cancelOpaqueExport } = useOpaqueVideoExport({ setExportState, runningRef });

    const stopActiveExport = useCallback((discard: boolean) => {
        if (discard) {
            stopIntentRef.current = 'discard';
        } else {
            stopIntentRef.current ??= 'save';
        }
        audioSetupAbortRef.current?.abort();
        const recorder = recorderRef.current;
        if (recorder && recorder.state !== 'inactive') {
            recorder.stop();
        }
    }, []);

    const startExport = useCallback(async (preset: VideoExportPreset, startMode: 'from-start' | 'current') => {
        if (!isElectronWindow || runningRef.current) {
            return;
        }

        // The recording takes its sound from the deck's captureStream(); on the HiFi route mpv
        // sounds the song outside the page, so there is nothing to record.
        if (isHifiRoute()) {
            setExportState({
                ...idleVideoExportState(),
                status: 'error',
                presetId: preset.id,
                error: t('hifi.videoExportUnavailable'),
            });
            return;
        }
        // A song a platform sounds in a player of its own never reaches the deck either.
        if (isExternalRoute()) {
            setExportState({
                ...idleVideoExportState(),
                status: 'error',
                presetId: preset.id,
                error: t('status.externalVideoExportUnavailable'),
            });
            return;
        }

        const audioElement = audioRef.current;
        if (!audioElement || !currentSong) {
            setExportState({
                ...idleVideoExportState(),
                status: 'error',
                presetId: preset.id,
                error: t('export.noRecordableContent'),
            });
            return;
        }

        const electron = window.electron;
        if (!electron?.chooseVideoExportPath || !navigator.mediaDevices?.getDisplayMedia || !isVideoExportFramePipelineSupported() || !electron.prepareVideoExportWindow || !electron.restoreVideoExportWindow || !electron.openVideoExportFile || !electron.appendVideoExportChunk || !electron.finishVideoExportFile || !electron.abortVideoExportFile) {
            setExportState({
                ...idleVideoExportState(),
                status: 'error',
                presetId: preset.id,
                error: t('export.windowRecordingUnsupported'),
            });
            return;
        }

        runningRef.current = true;
        stopIntentRef.current = null;
        const audioSetup = new AbortController();
        audioSetupAbortRef.current = audioSetup;
        let videoStream: MediaStream | null = null;
        let audioStream: MediaStream | null = null;
        const isCancelled = () => stopIntentRef.current === 'discard';
        const isStopRequested = () => stopIntentRef.current !== null;
        let removeCursorGuard: (() => void) | null = null;
        let presetStreamCleanup: (() => void) | null = null;
        let audioStreamCleanup: (() => void) | undefined;
        // Set while a partial export file is open on disk; cleared once it is finished.
        let fileSessionId: string | null = null;
        const wasPaused = audioElement.paused;
        let loopOverridden = false;
        const previousTime = audioElement.currentTime;
        const captureSource = audioElement.currentSrc;
        const playbackSource = usePlaybackStore.getState().audioSrc;
        const isCurrentSource = () => {
            const playback = usePlaybackStore.getState();
            return audioRef.current === audioElement && audioElement.currentSrc === captureSource
                && playback.audioSrc === playbackSource && isSamePlaybackSong(currentSong, playback.currentSong);
        };
        let retryRestoreTime: number | null = null;

        try {
            const exportFormat = getSupportedVideoExportFormat();
            if (!exportFormat) {
                throw new Error(t('export.noExportCodec'));
            }

            const saveResult = await electron.chooseVideoExportPath(
                buildDefaultVideoExportFileName(currentSong, preset, exportFormat.extension),
                exportFormat.extension,
                exportFormat.displayName,
            );
            if (saveResult.canceled || !saveResult.filePath) {
                setExportState(idleVideoExportState());
                return;
            }

            const windowsAac = isWindowsAacVideoExport(exportFormat, electron.platform);
            // Open the output before touching the window so an unwritable path fails fast.
            fileSessionId = await electron.openVideoExportFile(saveResult.filePath);
            const writeSessionId = fileSessionId;
            if (windowsAac && !isCurrentSource()) throw new Error(t('export.noRecordableContent'));

            // Capture a playing deck before the countdown pauses it so Chromium can report
            // its native sample rate and channel layout with the first audio callbacks.
            if (windowsAac && !audioElement.paused) {
                audioStream = getAudioElementCaptureStream(audioElement);
                const track = audioStream.getAudioTracks()[0];
                const deadline = performance.now() + 100;
                while (
                    track.readyState === 'live' && !track.getSettings().sampleRate
                    && performance.now() < deadline && !isCancelled()
                ) {
                    await wait(10);
                }
                if (isCancelled()) {
                    throw new Error(t('export.recordingCancelled'));
                }
                // The track can finish and advance the queue while the parameters arrive.
                if (track.readyState !== 'live' || !isCurrentSource()) {
                    throw new Error(t('export.noRecordableContent'));
                }
            }

            const exportStartTime = startMode === 'from-start' ? 0 : Math.max(0, audioElement.currentTime);
            const safeDuration = Number.isFinite(duration) && duration > 0
                ? duration
                : audioElement.duration;
            const exportDuration = Number.isFinite(safeDuration) && safeDuration > exportStartTime
                ? safeDuration - exportStartTime
                : 0;

            setExportState({
                status: 'preparing',
                presetId: preset.id,
                progress: 0,
                elapsed: 0,
                duration: exportDuration,
                countdown: null,
                filePath: saveResult.filePath,
                error: null,
            });

            navigateToPlayer();
            setIsPanelOpen(false);
            setIsPlayerChromeHidden(true);
            removeCursorGuard = installVideoExportCursorGuard();
            pausePlayback();
            audioElement.pause();
            loopOverridden = audioElement.loop;
            audioElement.loop = false;

            if (startMode === 'from-start') {
                audioElement.currentTime = 0;
                currentTime.set(0);
            }

            const prepareWindow = async () => {
                const prepared = await electron.prepareVideoExportWindow({
                    width: preset.width,
                    height: preset.height,
                    dpr: window.devicePixelRatio,
                });
                if (prepared === false || !prepared.success) {
                    throw new Error(t('export.windowResizeFailed'));
                }
            };
            await prepareWindow();
            if (!await waitForExportViewport(preset)) {
                // One retry covers a resize that lost a race with the window manager.
                await prepareWindow();
                await waitForExportViewport(preset);
            }
            videoStream = await getMainWindowVideoCaptureStream(preset);

            // Pins the output to the exact preset resolution; frames normally arrive a pixel
            // or two larger and are center-cropped without resampling.
            const presetSized = createPresetSizedVideoStream(videoStream, preset);
            videoStream = presetSized.stream;
            presetStreamCleanup = presetSized.cleanup;

            audioStream ??= getAudioElementCaptureStream(audioElement);
            const originalAudio = audioStream;
            const captureTrack = originalAudio.getAudioTracks().at(0);
            if (!captureTrack) throw new Error(t('export.noRecordableContent'));
            let recordingAudio = await prepareVideoExportAudio(originalAudio, exportFormat, electron.platform, audioSetup.signal);
            audioStreamCleanup = recordingAudio.cleanup;
            const videoTracks = videoStream.getVideoTracks();

            for (let remaining = COUNTDOWN_SECONDS; remaining > 0; remaining -= 1) {
                setExportState(prev => ({
                    ...prev,
                    status: 'countdown',
                    countdown: remaining,
                }));
                await wait(1000);
                if (isCancelled()) {
                    throw new Error(t('export.recordingCancelled'));
                }
            }

            const record = async (stream: MediaStream, resampled: boolean) => {
                if (isStopRequested()) return { errorName: null, hasWritableData: false };
                if (windowsAac && (!isCurrentSource() || captureTrack.readyState !== 'live')) {
                    throw new Error(t('export.noRecordableContent'));
                }
                const combined = new MediaStream([...videoTracks, ...stream.getAudioTracks()]);
                const recorder = new MediaRecorder(combined, getVideoExportRecorderOptions(preset, exportFormat));
                recorderRef.current = recorder;
                const requestStop = () => {
                    if (recorder.state !== 'inactive') recorder.stop();
                };
                let progressIntervalId: number | undefined;
                let errorName: string | null = null;
                let hasWritableData = false;
                // Each chunk is written as it arrives and the chain preserves their byte order.
                let writeChain: Promise<void> = Promise.resolve();
                let writeError: unknown = null;
                const captureEnded = () => {
                    // Once the recorder is stopping (the song ended or a stop was asked), the queue
                    // may load the next song before the stop event; that is not a broken capture.
                    if (recorder.state !== 'inactive' && !audioElement.ended && !isStopRequested()) {
                        errorName ??= 'CaptureSourceChanged';
                    }
                    requestStop();
                };
                const stopped = new Promise<{ errorName: string | null; hasWritableData: boolean }>(resolve => {
                    recorder.ondataavailable = event => {
                        const chunk = event.data;
                        // A terminal chunk after an encoder error is not usable output.
                        if (chunk.size === 0 || errorName !== null) return;
                        hasWritableData = true;
                        writeChain = writeChain
                            .then(async () => {
                                if (writeError !== null || isCancelled()) return;
                                await electron.appendVideoExportChunk(writeSessionId, await chunk.arrayBuffer());
                            })
                            .catch(error => {
                                writeError ??= error;
                                requestStop();
                            });
                    };
                    recorder.onerror = event => {
                        const recorderError = (event as Event & { error?: DOMException }).error;
                        console.warn('[VideoExport] MediaRecorder error', recorderError);
                        errorName = recorderError?.name ?? 'UnknownError';
                    };
                    recorder.onstop = () => resolve({ errorName, hasWritableData });
                });
                audioElement.addEventListener('ended', requestStop, { once: true });
                if (resampled) captureTrack.addEventListener('ended', captureEnded, { once: true });

                try {
                    recorder.start(1000);
                    setExportState(prev => ({
                        ...prev,
                        status: 'recording',
                        countdown: null,
                        elapsed: 0,
                        progress: 0,
                    }));
                    // A stop must be able to release the export even if the deck is still
                    // waiting for a media source. Pause that pending start on the same deck.
                    const resumed = await Promise.race([resumePlayback().then(() => true), stopped.then(() => false)]);
                    if (resumed) {
                        if (resampled && !audioElement.ended && !isCurrentSource()) {
                            throw new Error(t('export.noRecordableContent'));
                        }
                        if (!audioElement.paused) retryRestoreTime = null;
                        progressIntervalId = window.setInterval(() => {
                            const elapsed = Math.max(0, audioElement.currentTime - exportStartTime);
                            const progress = exportDuration > 0 ? Math.min(1, elapsed / exportDuration) : 0;
                            setExportState(prev => ({ ...prev, elapsed, progress }));
                            if (exportDuration > 0 && elapsed >= exportDuration - 0.12) requestStop();
                        }, 250);
                    } else if (isCurrentSource() && !audioElement.ended) {
                        retryRestoreTime ??= audioElement.currentTime;
                        audioElement.pause();
                        pausePlayback();
                    }

                    const outcome = await stopped;
                    await writeChain;
                    if (writeError !== null) {
                        throw writeError instanceof Error ? writeError : new Error(String(writeError));
                    }
                    return outcome;
                } finally {
                    if (progressIntervalId !== undefined) window.clearInterval(progressIntervalId);
                    audioElement.removeEventListener('ended', requestStop);
                    if (resampled) captureTrack.removeEventListener('ended', captureEnded);
                    recorderRef.current = null;
                    recorder.ondataavailable = null;
                    recorder.onerror = null;
                    recorder.onstop = null;
                    requestStop();
                    await writeChain;
                }
            };

            let outcome = await record(recordingAudio.stream, Boolean(audioStreamCleanup));
            // A paused capture can report its first sample rate after recording starts. At
            // that point AAC can reject the rate. Retry only while the output file is empty.
            if (
                !isStopRequested() && !audioStreamCleanup && !outcome.hasWritableData && outcome.errorName === 'EncodingError'
                && needsVideoExportAudioResampling(originalAudio, exportFormat, electron.platform)
            ) {
                if (!isCurrentSource() || captureTrack.readyState !== 'live') {
                    throw new Error(t('export.noRecordableContent'));
                }
                retryRestoreTime = audioElement.currentTime;
                audioElement.pause();
                audioElement.currentTime = exportStartTime;
                currentTime.set(exportStartTime);
                recordingAudio = await prepareVideoExportAudio(originalAudio, exportFormat, electron.platform, audioSetup.signal);
                audioStreamCleanup = recordingAudio.cleanup;
                if (!isCurrentSource()) throw new Error(t('export.noRecordableContent'));
                if (!audioStreamCleanup) throw new Error(t('export.recorderUnknownError'));
                outcome = await record(recordingAudio.stream, true);
            }

            if (isCancelled() || (isStopRequested() && !outcome.hasWritableData)) {
                setExportState(idleVideoExportState());
                return;
            }
            if (outcome.errorName === 'CaptureSourceChanged') throw new Error(t('export.noRecordableContent'));
            if (outcome.errorName !== null || !outcome.hasWritableData) throw new Error(t('export.recorderUnknownError'));

            setExportState(prev => ({
                ...prev,
                status: 'finalizing',
                progress: 1,
                elapsed: exportDuration,
            }));
            fileSessionId = null;
            await electron.finishVideoExportFile(writeSessionId);
            setExportState(prev => ({
                ...prev,
                status: 'done',
                progress: 1,
                elapsed: exportDuration,
                filePath: saveResult.filePath,
            }));
        } catch (error) {
            const interrupted = audioSetup.signal.aborted && error === audioSetup.signal.reason;
            const discard = isCancelled() || interrupted;
            if (!discard) console.warn('[VideoExport] Export failed', error);
            const message = error instanceof Error ? error.message : String(error);
            setExportState({
                ...idleVideoExportState(),
                status: discard ? 'idle' : 'error',
                presetId: preset.id,
                error: discard ? null : message,
            });
        } finally {
            stopMediaStream(videoStream);
            stopMediaStream(audioStream);
            audioStreamCleanup?.();
            if (loopOverridden && audioRef.current === audioElement) {
                const { loopMode } = useAudioSettingsStore.getState();
                audioElement.loop = shownLoopMode(loopMode, usePlaybackStore.getState().isFmMode) === 'one';
            }
            if (isCurrentSource()) {
                if (wasPaused) {
                    audioElement.pause();
                    audioElement.currentTime = previousTime;
                    currentTime.set(previousTime);
                } else if (retryRestoreTime !== null && audioElement.paused) {
                    audioElement.currentTime = retryRestoreTime;
                    currentTime.set(retryRestoreTime);
                    void resumePlayback().catch((error: unknown) => {
                        console.warn('[VideoExport] Could not resume playback after export', error);
                    });
                }
            }
            if (fileSessionId !== null) {
                // Let the writer discard the partial file before permitting a new export.
                await electron.abortVideoExportFile(fileSessionId).catch(() => {});
            }
            setIsPlayerChromeHidden(false);
            removeCursorGuard?.();
            presetStreamCleanup?.();
            void electron.restoreVideoExportWindow();
            runningRef.current = false;
            audioSetupAbortRef.current = null;
            stopIntentRef.current = null;
        }
    }, [audioRef, currentSong, currentTime, duration, isElectronWindow, navigateToPlayer, pausePlayback, resumePlayback, setIsPanelOpen, setIsPlayerChromeHidden]);

    const handleExportCommand = useCallback((command: RemoteControlCommand) => {
        if (command.type === 'start-export') {
            if (command.opaqueFormat) {
                void startOpaqueExport(command.preset, command.startMode, command.opaqueFormat, command.fps);
                return true;
            }
            if (command.alphaFormat) {
                void startAlphaExport(command.preset, command.startMode, command.alphaFormat, command.fps);
                return true;
            }
            void startExport(command.preset, command.startMode);
            return true;
        }

        if (command.type === 'stop-export') {
            stopActiveExport(false);
            return true;
        }

        if (command.type === 'cancel-export') {
            if (cancelAlphaExport()) {
                return true;
            }
            if (cancelOpaqueExport()) {
                return true;
            }
            stopActiveExport(true);
            return true;
        }

        return false;
    }, [cancelAlphaExport, cancelOpaqueExport, startAlphaExport, startOpaqueExport, startExport, stopActiveExport]);

    // Automatically reset export status back to 'idle' after completion (3s) or error (4s)
    useEffect(() => {
        if (exportState.status === 'done') {
            const timer = window.setTimeout(() => {
                setExportState(prev => prev.status === 'done' ? idleVideoExportState() : prev);
            }, 3000);
            return () => window.clearTimeout(timer);
        }
        if (exportState.status === 'error') {
            const timer = window.setTimeout(() => {
                setExportState(prev => prev.status === 'error' ? idleVideoExportState() : prev);
            }, 4000);
            return () => window.clearTimeout(timer);
        }
    }, [exportState.status]);

    useEffect(() => () => {
        stopActiveExport(true);
    }, [stopActiveExport]);

    return {
        exportState,
        handleExportCommand,
    };
};
