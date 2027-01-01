import { useEffect, useRef } from 'react';
import { type MotionValue } from 'framer-motion';
import { type VisualizerMode } from '../../../types';
import { getPreviewPlaceholderStartOffset } from '../PreviewPlaceholder';
import { updatePreviewAudio, type PreviewAudio } from './previewAudio';

// Drives preview-only motion values without putting frame-by-frame data into React state.
interface VisPlaygroundPreviewPlaybackOptions {
    audio: PreviewAudio;
    currentTime: MotionValue<number>;
    visualizerMode: VisualizerMode;
    loopDuration: number;
    playbackKey: string;
    isPaused: boolean;
}

export const useVisPlaygroundPreviewPlayback = ({
    audio,
    currentTime,
    visualizerMode,
    loopDuration,
    playbackKey,
    isPaused,
}: VisPlaygroundPreviewPlaybackOptions) => {
    const elapsedRef = useRef(0);
    const lastTickRef = useRef<number | null>(null);

    useEffect(() => {
        const offset = getPreviewPlaceholderStartOffset(visualizerMode, loopDuration);
        elapsedRef.current = offset;
        lastTickRef.current = null;
        updatePreviewAudio(audio, offset, loopDuration);
        currentTime.set(offset);
    }, [audio, currentTime, loopDuration, playbackKey, visualizerMode]);

    useEffect(() => {
        if (isPaused) {
            lastTickRef.current = null;
            return undefined;
        }

        let frameId = 0;
        const tick = (now: number) => {
            const previousTick = lastTickRef.current ?? now;
            elapsedRef.current = (elapsedRef.current + (now - previousTick) / 1000) % loopDuration;
            lastTickRef.current = now;
            // Time subscribers sample the bands synchronously.
            updatePreviewAudio(audio, elapsedRef.current, loopDuration);
            currentTime.set(elapsedRef.current);

            frameId = window.requestAnimationFrame(tick);
        };

        frameId = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(frameId);
    }, [audio, currentTime, isPaused, loopDuration]);
};
