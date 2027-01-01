import type { Line, Theme } from '../../../types';
import { resolveLyricAlternateText } from '../../../utils/lyrics/alternateText';
import { buildTimedWords } from '../../../utils/lyrics/estimatedLineTiming';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';
import { colorsOf, fragmentColors } from '../lyricColors';
import { buildWordColorRanges } from '../wordColoring';
import { resolveWriteWindowEnd } from '../fontStrokes/strokeWriteTiming';

// 米偌的主行和题注共用一页的入场和退场。短句间留白沿用上一页，间奏和曲终不挂着最后一行。
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const ease = (n: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(n));

export const miroPage = (line: Line, next: number) => {
    const end = next <= line.endTime + 0.6 ? next : line.endTime;
    const span = Math.max(0, end - line.startTime);
    return {
        start: line.startTime, end,
        enter: Math.min(1 / 6, span * 0.3),
        exit: Math.min(0.16, span * 0.22),
        duration: Math.max(0.001, Math.min(next, line.endTime) - line.startTime),
    };
};

export const miroPageMotion = (page: ReturnType<typeof miroPage>, time: number, still = false) => {
    const elapsed = time - page.start;
    const visible = elapsed >= 0 && time < page.end;
    const opacity = visible ? ease(elapsed / page.enter) * ease((page.end - time) / page.exit) : 0;
    return {
        opacity,
        lift: still ? 0 : 24 * (1 - clamp(elapsed * 3)) ** 3,
        zoom: still ? 1 : 0.94 + 0.1 * clamp(elapsed / page.duration),
    };
};

// 只复核解析器标记过的占位轴，避免忽略手工微调，或把恰好等分的真实字轴当成估算值。
const hasWordTiming = (line: Line) => {
    if (!line.words.length) return false;
    if (line.estimatedWordTiming !== true || line.words.some(word => word.syllables?.length)) return true;
    const estimated = buildTimedWords(line.fullText, line.startTime, line.endTime);
    return estimated.length !== line.words.length || line.words.some((word, i) =>
        word.text !== estimated[i].text || word.startTime !== estimated[i].startTime || word.endTime !== estimated[i].endTime
    );
};

// 有字轴的歌词保留落笔点，笔画可以延续到下一个字。整行轴按字数错峰起笔，给读完和消散留出尾段。
export const miroTiming = (line: Line, next = Infinity, wordColors?: Theme['wordColors']) => {
    const page = miroPage(line, next);
    const end = Math.min(line.endTime, next);
    const span = Math.max(0, end - line.startTime);
    const finish = Math.min(end - Math.min(0.08, span * 0.12), page.end - page.exit - Math.min(0.04, span * 0.05));
    const latestStart = finish - Math.min(0.12, span * 0.4);
    const timed = hasWordTiming(line);
    const glyphs = buildLineGraphemeTimeline(timed ? line : { ...line, words: [] });
    // The writing pass spans 84% of a line. Count spaces as beats so phrases keep their pauses.
    const overlap = Math.max(1.35, glyphs.length * 0.22);
    const step = Math.min(span * 0.84, finish - line.startTime) / (glyphs.length - 1 + overlap);
    // 匹配和绘制使用同一串字，偏移按 UTF-16 累加，避免重复字、空格或 emoji 使颜色错位。
    const indexColors = colorsOf(wordColors);
    const chars = glyphs.map(g => g.char);
    const mapped = indexColors && indexColors.hasLine?.(line) ? fragmentColors(indexColors, line, chars) : undefined;
    const ranges = mapped ? [] : buildWordColorRanges(chars.join(''), indexColors ? wordColors?.slice() : wordColors);
    let offset = 0;
    let index = 0;
    return glyphs.map((g, i) => {
        while (index < ranges.length && ranges[index].endOffset <= offset) index++;
        const range = ranges.at(index);
        offset += g.char.length;
        const color = mapped ? mapped[i] : range && range.startOffset < offset ? range.color : undefined;
        const startTime = timed ? Math.max(line.startTime, Math.min(g.startTime, latestStart)) : line.startTime + i * step;
        const writeTime = timed
            ? Math.max(resolveWriteWindowEnd(startTime, g.endTime) - startTime, Math.min(1, span * overlap / glyphs.length))
            : step * overlap;
        const duration = Math.max(0.001, Math.min(writeTime, finish - startTime));
        return { ...g, color, startTime, duration };
    });
};

export const readableMiroText = (text: string) => /[\p{L}\p{N}]/u.test(text);

// 只用与选中译文匹配的时间轴。没有译文轴时使用整行书写节奏。
export const swapMiroLine = (line: Line, next = Infinity): Line => {
    const text = resolveLyricAlternateText(line, 'translation');
    if (!text || !readableMiroText(text) || text === line.fullText.trim()) return line;
    const syllables = line.alternateTexts?.find(track =>
        track.role === 'translation' && track.text.trim() === text && track.syllables?.length
    )?.syllables;
    const words = syllables?.every(s => Number.isFinite(s.startTime) && Number.isFinite(s.endTime)
        && s.endTime > s.startTime && s.endTime > line.startTime && s.startTime < line.endTime) ? syllables : [];
    return {
        ...line, fullText: text, words, estimatedWordTiming: false, endTime: Math.min(line.endTime, next),
        translation: line.fullText,
        alternateTexts: line.alternateTexts?.filter(track => track.role !== 'translation'),
    };
};
