import type { Line, Word } from '../../types';
import { retimeLine, retimeSyllables } from '../../utils/lyrics/retimeLine';

// Timeline operations use the lyric clock in seconds and quantize only the edited boundary.
export type Grip = 'startTime' | 'endTime' | 'move';
export const ms = (seconds: number) => Math.round(seconds * 1000);

export function stamp(seconds: number) {
    const time = Math.max(0, ms(seconds));
    return [Math.floor(time / 60000), Math.floor(time / 1000) % 60]
        .map(value => String(value).padStart(2, '0')).join(':') + '.' + String(time % 1000).padStart(3, '0');
}

type Span = Pick<Word, 'startTime' | 'endTime'>;

function retime(word: Word, span: Span): Word {
    const duration = word.endTime - word.startTime;
    const map = (time: number) => duration > 0
        ? span.startTime + (time - word.startTime) / duration * (span.endTime - span.startTime)
        : span.startTime;
    return {
        ...word, ...span,
        ...(word.syllables && { syllables: retimeSyllables(word.syllables, map) }),
    };
}

// Joined syllables share a handle. A gap stays independent until its edges touch.
export function editTiming(line: Line, index: number, grip: Grip, seconds: number): Line {
    const target = index < 0 ? line : line.words.at(index);
    if (!target || !Number.isSafeInteger(ms(seconds))) return line;
    const previous = index > 0 ? line.words.at(index - 1) : undefined;
    const next = index < 0 ? undefined : line.words.at(index + 1);
    const joinedLeft = previous && previous.endTime === target.startTime;
    const joinedRight = next && next.startTime === target.endTime;
    const moving = grip === 'move';
    const left = previous ? (joinedLeft ? previous.startTime + 0.001 : previous.endTime) : 0;
    const right = next ? (joinedRight ? next.endTime - 0.001 : next.startTime) : Infinity;
    const duration = target.endTime - target.startTime;
    const lower = grip === 'endTime' ? target.startTime + 0.001 : Math.max(0, left);
    const moveMs = Math.max(1, ms(duration));
    const upper = moving ? right - moveMs / 1000 : grip === 'startTime' ? target.endTime - 0.001 : right;
    const min = Math.ceil(lower * 1000 - 1e-7);
    const max = Math.floor(upper * 1000 + 1e-7);
    if (min > max || (moving && duration <= 0)) return line;
    const value = Math.max(min, Math.min(max, ms(seconds))) / 1000;
    const startTime = grip === 'endTime' ? target.startTime : value;
    // Repeated moves must not accumulate floating point error at a shared edge.
    const endTime = moving ? (ms(value) + moveMs) / 1000 : grip === 'startTime' ? target.endTime : value;
    if (startTime === target.startTime && endTime === target.endTime) return line;

    if (index < 0) {
        const scale = duration > 0 ? (endTime - startTime) / duration : 1;
        const map = (time: number) => time === target.endTime ? endTime : startTime + (time - target.startTime) * scale;
        return retimeLine(line, startTime, endTime, map);
    }
    const words = [...line.words];
    words[index] = retime(words[index], { startTime, endTime });
    if (joinedLeft && grip !== 'endTime') {
        words[index - 1] = retime(previous, { startTime: previous.startTime, endTime: startTime });
    }
    if (joinedRight && grip !== 'startTime') {
        words[index + 1] = retime(next, { startTime: endTime, endTime: next.endTime });
    }
    return {
        ...line, words,
        startTime: index === 0 && target.startTime === line.startTime ? startTime : Math.min(line.startTime, startTime),
        endTime: !next && target.endTime === line.endTime ? endTime : Math.max(line.endTime, endTime),
    };
}
