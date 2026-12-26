import type { Line, Theme } from '../../../types';
import { resolveLyricAlternateText } from '../../../utils/lyrics/alternateText';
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

export const readableMiroText = (text: string) => /[\p{L}\p{N}]/u.test(text);

// 只用与选中译文匹配的时间轴。没有译文轴时交给字素时间线按整行均分。
export const swapMiroLine = (line: Line, next = Infinity): Line => {
    const text = resolveLyricAlternateText(line, 'translation');
    if (!text || !readableMiroText(text) || text === line.fullText.trim()) return line;
    const syllables = line.alternateTexts?.find(track =>
        track.role === 'translation' && track.text.trim() === text && track.syllables?.length
    )?.syllables;
    const words = syllables?.every(s => Number.isFinite(s.startTime) && Number.isFinite(s.endTime)
        && s.endTime > s.startTime && s.endTime > line.startTime && s.startTime < line.endTime) ? syllables : [];
    return {
        ...line, fullText: text, words, endTime: Math.min(line.endTime, next),
        translation: line.fullText,
        alternateTexts: line.alternateTexts?.filter(track => track.role !== 'translation'),
    };
};
