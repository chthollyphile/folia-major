import { lyricColorRevision } from '../lyricColorScope';
import type { Line, Theme } from '../../../types';
import { parseColorChannels } from '../../../utils/colorMix';
import { adjustOklchLightnessForContrast, hexToOklch } from '../../../utils/themeColorMath';
import { buildWordColorRangesFromMatchers, prepareWordColorMatchers, type WordColorRange } from '../wordColoring';
import type { Banner } from './lyrics';

// Theme keyword colours (wordColors, an AI theme's keywords) on the pixel lyrics, matched as the other styles match
// them (wordColoring.ts): CJK phrases anywhere in the line, other words whole. A colour too close to the paper is
// walked in OKLCH lightness away from the paper until it reads, keeping its hue and strength, so a pale keyword on
// light paper or a dark one at night stays legible without sliding into olive or grey.
const MIN_CONTRAST = 3;

export const hex = (rgb: number[]) => (Math.round(rgb[0] * 255) << 16) | (Math.round(rgb[1] * 255) << 8) | Math.round(rgb[2] * 255);

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (rgb: number[]) => 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
export const contrast = (a: number[], b: number[]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};

const css = (rgb: number[]) => `#${hex(rgb).toString(16).padStart(6, '0')}`;

/** The colour itself when it reads on the paper; otherwise the nearest lightness of its hue that does. */
export function readable(color: number[], paper: number[]) {
    if (contrast(color, paper) >= MIN_CONTRAST) return color;
    const oklch = hexToOklch(css(color));
    const adjusted = oklch ? parseColorChannels(adjustOklchLightnessForContrast(oklch, css(paper), MIN_CONTRAST)) : null;
    return adjusted ? [adjusted.r / 255, adjusted.g / 255, adjusted.b / 255] : color;
}

export type Tones = {
    /** Changes whenever any banner's colours would: the lyric layer repaints on a new key. */
    key: string;
    ink: number;
    /** One colour per letter, or null for a banner all in ink. */
    of: (item: Banner) => number[] | null;
};

/** `enabled` false (the tuning's switch off) leaves every banner in ink. */
export function keywordTones(theme: Theme, lines: Line[], paper: number[], ink: number[], enabled = true): Tones {
    const matchers = enabled ? prepareWordColorMatchers(theme.wordColors) : [];
    const inkHex = hex(ink);
    // The paper too: how far a keyword colour is walked to read depends on it.
    const key = [inkHex, hex(paper), enabled ? lyricColorRevision(theme) : 0, ...matchers.map(m => `${m.color}:${m.cjkPhrases.join('/')}${m.englishWords.join('/')}`)].join('|');
    if (!matchers.length) return { key, ink: inkHex, of: () => null };
    const ranges = new Map<number, WordColorRange[]>();
    const colors = new Map<string, number>();
    const colorOf = (css: string) => {
        let value = colors.get(css);
        if (value === undefined) {
            const parsed = parseColorChannels(css);
            value = parsed ? hex(readable([parsed.r / 255, parsed.g / 255, parsed.b / 255], paper)) : inkHex;
            colors.set(css, value);
        }
        return value;
    };
    return {
        key,
        ink: inkHex,
        of(item) {
            const index = matchers[0]?.index;
            if (index) {
                if (!index.getRanges(item.index).length) return null;
                return item.letters.map(({ at }) => {
                    const color = index.getColor(item.index, at);
                    return color ? colorOf(color) : inkHex;
                });
            }
            let found = ranges.get(item.index);
            if (!found) {
                found = buildWordColorRangesFromMatchers(lines[item.index]?.fullText ?? '', matchers);
                ranges.set(item.index, found);
            }
            if (!found.length) return null;
            const list = found;
            return item.letters.map(({ at }) => {
                const range = at < 0 ? undefined : list.find(r => at >= r.startOffset && at < r.endOffset);
                return range ? colorOf(range.color) : inkHex;
            });
        },
    };
}
