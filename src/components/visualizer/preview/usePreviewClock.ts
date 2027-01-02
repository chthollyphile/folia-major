import { useEffect, useMemo, useState } from 'react';
import { motionValue, useMotionValueEvent, type MotionValue } from 'framer-motion';
import type { VisualizerMode } from '../../../types';
import {
    findPreviewPlaceholderLineIndex,
    getPreviewPlaceholderStartOffset,
    VIS_PLAYGROUND_PREVIEW_PLACEHOLDERS,
    type PreviewPlaceholder,
    type PreviewPlaceholderId,
} from '../PreviewPlaceholder';
import { bindPreviewBeatFx } from './beatFxFor';
import { createPreviewAudio, updatePreviewAudio, type PreviewAudio } from './previewAudio';
import { useVisPlaygroundPreviewPlayback } from './useVisPlaygroundPreviewPlayback';

// src/components/visualizer/preview/usePreviewClock.ts
// The clock of a lyric preview: the sample song's time, the stand-in audio levels and the line
// that is sung, driven by one animation-frame loop (useVisPlaygroundPreviewPlayback). The big
// sample reads it directly. A small picture beside it reads the same clock through a tap of its
// own, so there is one loop however many pictures show.

export type PreviewClock = PreviewAudio & {
    currentTime: MotionValue<number>;
    /** The line sung at `currentTime`, or -1 between lines. */
    currentLineIndex: number;
    /** The sample song. */
    placeholder: PreviewPlaceholder;
};

type PreviewClockOptions = {
    /** The style the big sample shows: the clock starts where that style's preview starts. */
    mode: VisualizerMode;
    placeholderId?: PreviewPlaceholderId;
    paused?: boolean;
};

// Bind before the first renderer reads this clock. An outgoing style may keep its old time
// during a transition, so a different sample gets its own clock and analysis.
const createPreviewSignals = (offset: number, duration: number) => {
    const currentTime = motionValue(offset);
    bindPreviewBeatFx(currentTime, duration);
    return { currentTime, ...createPreviewAudio(offset, duration) };
};

export const usePreviewClock = ({ mode, placeholderId = 'default', paused = false }: PreviewClockOptions): PreviewClock => {
    const placeholder = VIS_PLAYGROUND_PREVIEW_PLACEHOLDERS[placeholderId];
    const offset = getPreviewPlaceholderStartOffset(mode, placeholder.loopDuration);
    // A different style seeks the same clock. Replacing it would rebuild the outgoing Pixi host.
    const makeSample = () => ({ placeholder, signals: createPreviewSignals(offset, placeholder.loopDuration) });
    const [{ placeholder: sample, signals }, setSample] = useState(makeSample);
    if (sample !== placeholder) setSample(makeSample());
    const [currentLineIndex, setCurrentLineIndex] = useState(() => findPreviewPlaceholderLineIndex(placeholder.lines, offset));

    useVisPlaygroundPreviewPlayback({
        audio: signals,
        currentTime: signals.currentTime,
        visualizerMode: mode,
        loopDuration: placeholder.loopDuration,
        playbackKey: placeholderId,
        isPaused: paused,
    });

    useEffect(() => {
        setCurrentLineIndex(findPreviewPlaceholderLineIndex(placeholder.lines, offset));
    }, [placeholder, offset, mode]);

    useMotionValueEvent(signals.currentTime, 'change', (latest) => {
        const nextIndex = findPreviewPlaceholderLineIndex(placeholder.lines, latest);
        setCurrentLineIndex(prev => (prev === nextIndex ? prev : nextIndex));
    });

    return useMemo(
        () => ({ ...signals, currentLineIndex, placeholder }),
        [signals, currentLineIndex, placeholder],
    );
};

/** The moment of the sample song an image shows: well into its second line, where every style has words on screen. */
export const posterTime = (placeholder: PreviewPlaceholder): number => {
    const line = placeholder.lines[1] ?? placeholder.lines[0];
    return line ? line.startTime + (line.endTime - line.startTime) * 0.6 : 0;
};

/** How far a held time steps, in seconds: far too little to show. */
export const HELD_TIME_STEP = 0.0001;

export type ClockValues = Pick<PreviewClock, 'currentTime' | 'audioPower' | 'audioBands'>;

/** The motion values of a clock, in one fixed order. */
export const valuesOf =(clock: ClockValues): MotionValue<unknown>[] => [
    clock.currentTime,
    clock.audioPower,
    clock.audioBands.bass,
    clock.audioBands.lowMid,
    clock.audioBands.mid,
    clock.audioBands.vocal,
    clock.audioBands.treble,
    ...(clock.audioBands.spectrum ? [clock.audioBands.spectrum] : []),
] as MotionValue<unknown>[];

/**
 * One picture's tap of the clock: motion values of its own that follow the clock while the picture
 * runs, and stand still at the poster moment while its image is made. A style that listens to
 * the clock's own values cannot be held still.
 */
export const useClockTap = (clock: PreviewClock, running: boolean): Pick<PreviewClock, 'currentTime' | 'audioPower' | 'audioBands' | 'currentLineIndex'> => {
    const poster = posterTime(clock.placeholder);
    const { currentTime, audioPower, audioBands, placeholder: { loopDuration } } = clock;
    const tap = useMemo(() => createPreviewSignals(poster, loopDuration), [poster, loopDuration]);

    useEffect(() => {
        if (!running) {
            updatePreviewAudio(tap, poster, loopDuration);
            // Several styles draw a line only when they are told the time, and their module may load
            // after this ran. So the held time steps back and forth by a hair, once a frame.
            let frame = 0;
            let odd = false;
            const tell = () => {
                odd = !odd;
                tap.currentTime.set(poster + (odd ? HELD_TIME_STEP : 0));
                frame = window.requestAnimationFrame(tell);
            };
            tell();
            return () => window.cancelAnimationFrame(frame);
        }
        const from = valuesOf({ currentTime, audioPower, audioBands });
        const to = valuesOf(tap);
        const stops = from.map((value, index) => {
            to[index].set(value.get());
            return value.on('change', latest => to[index].set(latest));
        });
        return () => stops.forEach(stop => stop());
    }, [running, poster, loopDuration, tap, currentTime, audioPower, audioBands]);

    return {
        ...tap,
        currentLineIndex: running
            ? clock.currentLineIndex
            : findPreviewPlaceholderLineIndex(clock.placeholder.lines, poster),
    };
};
