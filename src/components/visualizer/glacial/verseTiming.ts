import type { Line } from '../../../types';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';

// When each written character freezes. A character starts on its sung moment and is solid before the
// line is over, however late or fast it is sung: `endTime` is the last moment a line is sure to be seen.

const SET = 0.34;

export const freezeTimeline = (line: Line) => buildLineGraphemeTimeline(line).map(({ char, startTime, endTime }) => {
    const span = Math.max(0.001, line.endTime - line.startTime);
    const length = Math.min(Math.max(0.16, Math.min(SET, (endTime - startTime) * 0.9)), span);
    const start = Math.max(line.startTime, Math.min(startTime, line.endTime - length));
    return { char, start, hold: Math.max(0, Math.min(endTime, line.endTime) - start), length };
});

export type FreezeTimeline = ReturnType<typeof freezeTimeline>;
