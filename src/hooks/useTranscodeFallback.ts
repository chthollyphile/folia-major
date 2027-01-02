import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import { PlayerState, type LocalSong } from '../types';
import type { PlaybackRecoveryTarget } from '../types/playbackRecovery';
import { classifyMediaElementFailure } from '../services/playbackRecovery/mediaFailureClassifier';
import { cancelPlayableTranscode, startPlayableTranscode } from '../services/playbackRecovery/playableSourceService';
import { registerPlaybackRepresentation } from '../services/playbackRecovery/representationRegistry';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import { setStatusMessage } from '../stores/useStatusMessageStore';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { getPlaybackSongKey, isLocalPlaybackSong, isNavidromePlaybackSong } from '../utils/appPlaybackGuards';
import i18n from '../i18n/config';

// Coordinates asynchronous recovery ownership without rebuilding the playback graph or song state.

/** Enough for a long queue of undecodable tracks; the set is cleared wholesale once it is hit. */
const MAX_REMEMBERED_FAILURES = 64;

type UseTranscodeFallbackParams = {
    audioSrc: string | null;
    localSongs: LocalSong[];
    currentTime: MotionValue<number>;
    pendingResumeTimeRef: MutableRefObject<number | null>;
    shouldAutoPlayRef: MutableRefObject<boolean>;
    getRecoveryTarget: (element: HTMLAudioElement) => PlaybackRecoveryTarget | null;
    replaceRecoverySource: (element: HTMLAudioElement, failedSource: string, nextSource: string) => boolean;
    clearFailedWarmSource: (element: HTMLAudioElement, failedSource: string) => void;
    isTransitionAudible: () => boolean;
    abortTransition: () => void;
    handleTailEnded: () => void;
    skipAfterPlaybackFailure: () => void;
};

export function useTranscodeFallback({
    audioSrc,
    localSongs,
    currentTime,
    pendingResumeTimeRef,
    shouldAutoPlayRef,
    getRecoveryTarget,
    replaceRecoverySource,
    clearFailedWarmSource,
    isTransitionAudible,
    abortTransition,
    handleTailEnded,
    skipAfterPlaybackFailure,
}: UseTranscodeFallbackParams) {
    const enabled = useAudioSettingsStore(state => state.enableTranscodeFallback);
    const seekCopyRef = useRef<{ original: string; url: string } | null>(null);
    const generationRef = useRef(0);
    const activeRequestsRef = useRef(new Map<string, string>());
    // Keyed by the song's source revision rather than by the media element: the automix arming
    // effect re-arms the warm deck with the same URL on every timeupdate, so a track FFmpeg cannot
    // decode would otherwise respawn a failing job several times a second for the whole arm window.
    const failedRepresentationsRef = useRef(new Set<string>());

    useEffect(() => {
        const copy = seekCopyRef.current;
        if (copy && audioSrc !== copy.url && audioSrc !== copy.original) seekCopyRef.current = null;
        generationRef.current += 1;
        activeRequestsRef.current.forEach(cancelPlayableTranscode);
        activeRequestsRef.current.clear();
    }, [audioSrc]);

    useEffect(() => () => {
        activeRequestsRef.current.forEach(cancelPlayableTranscode);
        activeRequestsRef.current.clear();
    }, []);

    // Chromium 跳转 MP3 后，声音可能与 currentTime 错位。跳转后才请求副本，失败时继续播放原文件。
    // MP3 seeks can drift from currentTime in Chromium (#1285). Request a copy only after a seek
    // and keep playing the original if conversion fails.
    const handleMp3Seek = async (element: HTMLAudioElement, isExportRunning: () => boolean) => {
        const source = element.currentSrc;
        if (!enabled || !window.electron?.requestTranscodeFallback || !source.startsWith('blob:')) return;

        const key = `seek:${source}`;
        const requests = activeRequestsRef.current;
        if (seekCopyRef.current?.original === source || requests.has(key)) return;

        const getActiveSeekSong = () => {
            if (element.currentTime <= 0 || isTransitionAudible() || isExportRunning()) return null;
            const target = getRecoveryTarget(element);
            return target?.role === 'active' ? target.song : null;
        };
        const song = getActiveSeekSong();
        if (!song || !('localRef' in song) || !song.localRef || !isLocalPlaybackSong(song)) return;
        const local = localSongs.find(item => item.id === song.localRef.songId);
        if (!local || !/\.mp3$/i.test(local.fileName)) return;

        const { requestId, result } = startPlayableTranscode(song, source, [local], 'playback');
        requests.set(key, requestId);
        const { ok, representation: copy } = await result;
        if (requests.get(key) !== requestId) return;
        requests.delete(key);
        if (!ok || !copy || copy.sourceRevision !== song.playbackSourceRevision) return;

        // 转码期间用户可能已切歌或开始导出。
        // The user may have changed tracks or started an export during conversion.
        const state = usePlaybackStore.getState();
        if (state.audioSrc !== source || state.playbackRoute !== 'web') return;
        if (state.currentSong?.playbackSourceRevision !== copy.sourceRevision) return;
        if (!getActiveSeekSong() || element.ended || element.error || element.seeking) return;

        const resumeAt = element.currentTime;
        const autoplay = state.isLoadingToPlay
            ? shouldAutoPlayRef.current
            : !element.paused && state.playerState !== PlayerState.PAUSED;
        // 只在本次播放中使用副本，避免重播时引用已清理的缓存。
        // Use the copy only for this play so replay never depends on an evicted file.
        if (!replaceRecoverySource(element, source, copy.url)) return;
        seekCopyRef.current = { original: source, url: copy.url };
        pendingResumeTimeRef.current = resumeAt;
        shouldAutoPlayRef.current = autoplay;
    };

    const handleTranscodeFallback = useCallback((element: HTMLAudioElement): boolean => {
        const failedSource = element.currentSrc || element.getAttribute('src') || '';
        const classification = classifyMediaElementFailure(element.error, failedSource);
        const target = getRecoveryTarget(element);
        if (!target) return false;

        if (target.role === 'tail') {
            handleTailEnded();
            return true;
        }

        const resumeAt = Math.max(0, element.currentTime || currentTime.get());
        const wantsPlayback = target.role === 'active' && (
            (!element.paused && !element.ended)
            || usePlaybackStore.getState().playerState === PlayerState.PLAYING
            || shouldAutoPlayRef.current
        );

        // 清缓存后分段读取可能失败。回退到原文件，避免续播时再次触发转码。
        // Clearing the cache can break a later Range request. Fall back to the original
        // without triggering another conversion on resume.
        const copy = seekCopyRef.current;
        if (target.role === 'active' && copy?.url === failedSource && usePlaybackStore.getState().audioSrc === failedSource) {
            if (!replaceRecoverySource(element, failedSource, copy.original)) return false;
            pendingResumeTimeRef.current ??= resumeAt;
            shouldAutoPlayRef.current = wantsPlayback;
            return true;
        }

        const song = target.song;
        const canRecover = Boolean(
            enabled
            && window.electron?.requestTranscodeFallback
            && classification.eligibleForTranscode
            && song
            && (isLocalPlaybackSong(song) || isNavidromePlaybackSong(song))
            && failedSource
            && !failedSource.startsWith('folia-transcode:'),
        );
        if (!canRecover || !song) return false;

        const bindingKey = `${target.deck}:${failedSource}`;
        if (activeRequestsRef.current.has(bindingKey)) return true;

        // A remembered failure still owns the error - it clears the warm slot or skips the track,
        // the same way the first attempt did - it just does not start another transcode or toast.
        const failureKey = `${getPlaybackSongKey(song)}:${song.playbackSourceRevision ?? ''}:${failedSource}`;
        if (failedRepresentationsRef.current.has(failureKey)) {
            if (target.role === 'warm') {
                clearFailedWarmSource(element, failedSource);
            } else {
                abortTransition();
                skipAfterPlaybackFailure();
            }
            return true;
        }

        const generation = generationRef.current;
        if (target.role === 'active') abortTransition();
        setStatusMessage({ type: 'info', text: i18n.t('status.transcodeFallbackStarting') });

        void (async () => {
            const request = startPlayableTranscode(song, failedSource, localSongs, target.role === 'warm' ? 'warm' : 'playback');
            const requestId = request.requestId;
            activeRequestsRef.current.set(bindingKey, requestId);
            console.info('[TranscodeFallback] recovery-start', {
                requestId,
                deck: target.deck,
                role: target.role,
                songKey: getPlaybackSongKey(song),
            });
            try {
                const result = await request.result;
                const representation = result.representation;
                if (!result.ok || !representation) throw Object.assign(
                    new Error(result.message || 'Transcode failed'),
                    { code: result.errorCode },
                );
                if (generationRef.current !== generation) return;
                registerPlaybackRepresentation(representation);

                if (target.role === 'active') {
                    const latestTime = currentTime.get();
                    pendingResumeTimeRef.current = Number.isFinite(latestTime) ? Math.max(0, latestTime) : resumeAt;
                    shouldAutoPlayRef.current = wantsPlayback
                        && usePlaybackStore.getState().playerState !== PlayerState.PAUSED;
                }
                if (!replaceRecoverySource(element, failedSource, representation.url)) return;
                console.info('[TranscodeFallback] source-replaced', {
                    requestId,
                    deck: target.deck,
                    role: target.role,
                    representationId: representation.representationId,
                });
                setStatusMessage({ type: 'success', text: i18n.t('status.transcodeFallbackReady') });
            } catch (error) {
                if (generationRef.current !== generation) return;
                const code = (error as { code?: string }).code || 'TRANSCODE_FAILED';
                // A cancellation is this hook's own doing, not a verdict on the source.
                if (code !== 'CANCELLED') {
                    if (failedRepresentationsRef.current.size >= MAX_REMEMBERED_FAILURES) {
                        failedRepresentationsRef.current.clear();
                    }
                    failedRepresentationsRef.current.add(failureKey);
                }
                console.warn('[TranscodeFallback] recovery-failed', {
                    requestId,
                    deck: target.deck,
                    role: target.role,
                    code,
                });
                setStatusMessage({ type: 'error', text: i18n.t('status.transcodeFallbackFailed') });
                if (target.role === 'warm') clearFailedWarmSource(element, failedSource);
                else skipAfterPlaybackFailure();
            } finally {
                if (requestId && activeRequestsRef.current.get(bindingKey) === requestId) {
                    activeRequestsRef.current.delete(bindingKey);
                }
            }
        })();
        return true;
    }, [
        abortTransition,
        clearFailedWarmSource,
        currentTime,
        enabled,
        getRecoveryTarget,
        handleTailEnded,
        localSongs,
        pendingResumeTimeRef,
        replaceRecoverySource,
        shouldAutoPlayRef,
        skipAfterPlaybackFailure,
    ]);

    // 换源后、元数据加载前，用户的新跳转优先于原续播位置。
    // A seek before loadedmetadata overrides the pending resume position.
    const seekTo = useCallback((element: HTMLAudioElement, time: number) => {
        if (pendingResumeTimeRef.current !== null) pendingResumeTimeRef.current = time;
        element.currentTime = time;
    }, [pendingResumeTimeRef]);

    return { handleTranscodeFallback, handleMp3Seek, seekTo };
}
