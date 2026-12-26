import type { Line, Theme } from '../../../types';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';
import { buildWordColorRanges } from '../wordColoring';
import { resolveWriteWindowEnd } from '../fontStrokes/strokeWriteTiming';

// 米偌只有一行，切页前要留出看清末字的时间，未打轴的尾标点也要写完。
export const miroTiming = (line: Line, next = Infinity, wordColors?: Theme['wordColors']) => {
    const end = Math.min(line.endTime, next);
    const span = Math.max(0, end - line.startTime);
    const finish = end - Math.min(0.08, span * 0.12);
    const latestStart = finish - Math.min(0.12, span * 0.4);
    const glyphs = buildLineGraphemeTimeline(line);
    // 匹配和绘制使用同一串字，偏移按 UTF-16 累加，避免重复字、空格或 emoji 使颜色错位。
    const ranges = buildWordColorRanges(glyphs.map(g => g.char).join(''), wordColors);
    let offset = 0;
    let index = 0;
    return glyphs.map(g => {
        while (index < ranges.length && ranges[index].endOffset <= offset) index++;
        const range = ranges[index];
        offset += g.char.length;
        const color = range && range.startOffset < offset ? range.color : undefined;
        const startTime = Math.max(line.startTime, Math.min(g.startTime, latestStart));
        const natural = resolveWriteWindowEnd(startTime, g.endTime) - startTime;
        const duration = Math.max(0.001, Math.min(natural, finish - startTime));
        return { ...g, color, startTime, duration, speed: natural / duration };
    });
};
