import type { Line } from '../../types';
import { resolveLyricAlternateText } from '../../utils/lyrics/alternateText';

// Timing tokens can omit punctuation and whitespace that belong to the displayed line.
export function wordRanges(line: Line) {
    let offset = 0;
    return line.words.map(word => {
        const text = word.text.trim();
        const start = text ? line.fullText.indexOf(text, offset) : -1;
        if (start < 0) return undefined;
        offset = start + text.length;
        return { start, end: offset, text };
    });
}

// Preserve internal boundaries outside the correction, including user-defined segmentation.
function correctedParts(parts: string[], before: string, after: string) {
    if (parts.join('') !== before) return undefined;
    let left = 0;
    let right = parts.length;
    while (left < right && after.startsWith(parts[left])) {
        after = after.slice(parts[left].length);
        left++;
    }
    while (right > left && after.endsWith(parts[right - 1])) {
        after = after.slice(0, after.length - parts[--right].length);
    }
    const result = [...parts];
    if (left === right) {
        if (left === 0) return undefined;
        result[left - 1] += after;
    } else {
        const chars = Array.from(after);
        if (chars.length < right - left) return undefined;
        for (let i = left; i < right; i++) {
            const size = i === right - 1 ? chars.length : Math.min(Array.from(parts[i]).length, chars.length - (right - i - 1));
            result[i] = chars.splice(0, size).join('');
        }
    }
    return result;
}

export function editTranslation(line: Line, value: string): Line {
    const text = resolveLyricAlternateText(line, 'translation') ?? '';
    if (value === text) return line;
    // The direct field can mirror one alternate. Other languages can have identical wording.
    const alternateTexts = line.alternateTexts?.slice();
    const index = alternateTexts?.findIndex(track => track.role === 'translation' && track.text.trim() === text) ?? -1;
    if (alternateTexts && index >= 0) {
        if (value) alternateTexts[index] = { ...alternateTexts[index], text: value, syllables: undefined };
        else alternateTexts.splice(index, 1);
    }
    return { ...line, translation: value || undefined, alternateTexts };
}

export function editWordText(line: Line, index: number, value: string): Line {
    const range = wordRanges(line)[index];
    const replacement = value.trim();
    if (!range || !replacement || replacement === range.text) return line;
    const fullText = line.fullText.slice(0, range.start) + replacement + line.fullText.slice(range.end);
    const words = [...line.words];
    const old = words[index];
    const text = old.text.replace(range.text, () => replacement);
    const syllables = old.syllables;
    const parts = syllables && correctedParts(syllables.map(part => part.text), range.text, replacement);
    words[index] = {
        ...old, text,
        syllables: parts && syllables.map((part, i) => ({ ...part, text: parts[i] })),
    };
    return {
        ...line, words, fullText, autoWordSegments: undefined,
        wordSegments: line.wordSegments && correctedParts(line.wordSegments, line.fullText, fullText),
    };
}
