import type { Line, LyricAlternateText, LyricBackgroundVocal, LyricRuby, Word } from '../../types';

// Rich lyrics carry absolute timings on the line and its attached tracks.
type Shift = (time: number) => number;

export const retimeSyllables = <T extends { startTime: number; endTime: number; ruby?: LyricRuby[] }>(
    syllables: T[] | undefined,
    shift: Shift
): T[] | undefined => syllables?.map(syllable => ({
    ...syllable,
    startTime: shift(syllable.startTime),
    endTime: shift(syllable.endTime),
    ruby: syllable.ruby?.map(ruby => ({
        ...ruby,
        startTime: shift(ruby.startTime),
        endTime: shift(ruby.endTime),
    })),
}));

const retimeWords = (words: Word[], shift: Shift): Word[] => words.map(word => ({
    ...word,
    startTime: shift(word.startTime),
    endTime: shift(word.endTime),
    syllables: retimeSyllables(word.syllables, shift),
}));

const retimeAlternateTexts = (
    alternateTexts: LyricAlternateText[] | undefined,
    shift: Shift
): LyricAlternateText[] | undefined => alternateTexts?.map(alternate => ({
    ...alternate,
    syllables: retimeSyllables(alternate.syllables, shift),
}));

const retimeBackgroundVocal = (vocal: LyricBackgroundVocal, shift: Shift): LyricBackgroundVocal => ({
    ...vocal,
    startTime: shift(vocal.startTime),
    endTime: shift(vocal.endTime),
    words: retimeWords(vocal.words, shift),
    alternateTexts: retimeAlternateTexts(vocal.alternateTexts, shift),
});

// 富歌词（TTML 等）的时间轴不止挂在 words 上：音节、ruby、译文/罗马音音节和背景人声
// 各有一份。漏掉任何一层，重排后主行和附属内容就会错开。
export const retimeLine = (line: Line, startTime: number, endTime: number, shift: Shift): Line => {
    return {
        ...line,
        startTime,
        endTime,
        words: retimeWords(line.words, shift),
        alternateTexts: retimeAlternateTexts(line.alternateTexts, shift),
        backgroundVocal: line.backgroundVocal && retimeBackgroundVocal(line.backgroundVocal, shift),
        backgroundVocals: line.backgroundVocals?.map(vocal => retimeBackgroundVocal(vocal, shift)),
        renderHints: undefined,
    };
};
