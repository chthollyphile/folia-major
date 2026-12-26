import type { Line } from '../../../types';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';
import { resolveWriteWindowEnd } from '../fontStrokes/strokeWriteTiming';

// 米偌只有一行，切页前要留出看清末字的时间，未打轴的尾标点也要写完。
export const miroTiming = (line: Line, next = Infinity) => {
    const end = Math.min(line.endTime, next);
    const span = Math.max(0, end - line.startTime);
    const finish = end - Math.min(0.08, span * 0.12);
    const latestStart = finish - Math.min(0.12, span * 0.4);
    return buildLineGraphemeTimeline(line).map(g => {
        const startTime = Math.max(line.startTime, Math.min(g.startTime, latestStart));
        const natural = resolveWriteWindowEnd(startTime, g.endTime) - startTime;
        const duration = Math.max(0.001, Math.min(natural, finish - startTime));
        return { ...g, startTime, duration, speed: natural / duration };
    });
};
