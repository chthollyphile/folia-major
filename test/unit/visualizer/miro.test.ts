import { expect, it } from 'vitest';
import { drawMiroPaper } from '@/components/visualizer/miro/miroPaper';
import miro from '@/components/visualizer/miro/tuning';
import { miroTiming, swapMiroLine } from '@/components/visualizer/miro/miroTiming';
import { resolveWriteProgress } from '@/components/visualizer/fontStrokes/strokeWriteTiming';

// 单句切页之前，快句和尾标点都应完成书写。
it('finishes a short word and its untimed punctuation before the next page', () => {
    const words = [{ text: '雪', startTime: 1.94, endTime: 2 }];
    const glyphs = miroTiming({ fullText: '雪。', words, startTime: 1, endTime: 2.5 }, 2);
    expect(glyphs.map(g => g.char)).toEqual(['雪', '。']);
    for (const g of glyphs) {
        expect(g.startTime + g.duration).toBeLessThan(2);
        expect(resolveWriteProgress(g.startTime, g.endTime, g.startTime + (1.99 - g.startTime) * g.speed)).toBeNull();
    }
});

it('finishes the final punctuation without waiting for a following lyric', () => {
    const words = [{ text: '雪', startTime: 1.94, endTime: 2 }];
    const last = miroTiming({ fullText: '雪。', words, startTime: 1, endTime: 2 })[1];
    expect(last.startTime + last.duration).toBeLessThan(2);
});

it('keeps the sung starts when a line has room to finish', () => {
    const glyphs = miroTiming({ fullText: '初雪', words: [], startTime: 1, endTime: 5 });
    expect(glyphs.map(g => g.startTime)).toEqual([1, 3]);
    expect(glyphs.map(g => g.speed)).toEqual([1, 1]);
});

it('maps playback power to at most 40 pixels of paper motion', () => {
    const firstCrest = (power: number, powerMax?: 1 | 255) => {
        let crest: number | undefined;
        const ctx = {
            createRadialGradient: () => ({ addColorStop() {} }),
            fillRect() {},
            beginPath() {},
            lineTo(x: number, y: number) {
                if (x === 0) crest ??= y;
            },
            stroke() {},
        } as unknown as CanvasRenderingContext2D;
        drawMiroPaper(ctx, 0, power, false, powerMax);
        return Number(crest);
    };
    const rest = firstCrest(0);
    expect(firstCrest(1) - rest).toBeCloseTo(40 / 255);
    expect(firstCrest(127.5) - rest).toBeCloseTo(20);
    expect(firstCrest(255) - rest).toBeCloseTo(40);
    expect(firstCrest(0.5, 1) - rest).toBeCloseTo(20);
    expect(firstCrest(300) - rest).toBeCloseTo(40);
});

it('colours only matching graphemes across repeated text and emoji', () => {
    const line = { fullText: '雪🌙初雪 Snow snowman', startTime: 0, endTime: 6, words: [] };
    const glyphs = miroTiming(line, Infinity, [{ word: '初雪', color: '#ff8800' }, { word: 'snow', color: '#0088ff' }]);
    expect(glyphs.filter(g => g.color === '#ff8800').map(g => g.char).join('')).toBe('初雪');
    expect(glyphs.filter(g => g.color === '#0088ff').map(g => g.char).join('')).toBe('Snow');
});

it('writes translated graphemes over the available line and keeps the original as caption', () => {
    const line = { fullText: 'Snow', words: [{ text: 'Snow', startTime: 2, endTime: 5 }],
        startTime: 1, endTime: 5, translation: '雪 雪。', romanization: 'sno' };
    const swapped = swapMiroLine(line, 3);
    expect(swapped.translation).toBe('Snow');
    expect(swapped.romanization).toBe('sno');
    const glyphs = miroTiming(swapped, 3, [{ word: '雪', color: '#ff8800' }]);
    expect(glyphs.map(g => g.char).join('')).toBe('雪 雪。');
    expect(glyphs.map(g => g.startTime)).toEqual([1, 1.5, 2, 2.5]);
    expect(glyphs[2].color).toBe('#ff8800');
    expect(line.words[0].text).toBe('Snow');
});

it('uses alternate translations and preserves word timing on untranslated lines', () => {
    const line = { fullText: 'Snow', words: [], startTime: 1, endTime: 3 };
    for (const translation of [undefined, ' ', '//', 'Snow']) {
        const original = { ...line, translation };
        expect(swapMiroLine(original)).toBe(original);
    }
    expect(swapMiroLine({ ...line, alternateTexts: [{ role: 'translation', text: '雪' }] }).fullText).toBe('雪');
});

it('keeps old paper settings and switches between transparent and snowy backgrounds', () => {
    const storage = miro.storage!;
    const saved = storage.read({ transparent: true, swapTranslation: 'yes' });
    expect(saved).toMatchObject({ snowNight: false, transparent: true, swapTranslation: false });
    const snow = storage.merge(saved, { snowNight: true, swapTranslation: true });
    expect(snow).toMatchObject({ snowNight: true, transparent: false, swapTranslation: true });
    expect(storage.merge(snow, { transparent: true })).toMatchObject({ snowNight: false, transparent: true });
});

it('uses only the matching translation timing when the line carries multiple languages', () => {
    const syllables = [{ text: '春', startTime: 1, endTime: 2 }, { text: '雪', startTime: 4.5, endTime: 5 }];
    const line = { fullText: 'Spring snow', words: [], startTime: 1, endTime: 5, translation: '春雪',
        alternateTexts: [
            { role: 'translation', text: 'Other', syllables: [{ text: 'Other', startTime: 1, endTime: 5 }] },
            { role: 'translation', text: '春雪', syllables },
        ] };
    expect(miroTiming(swapMiroLine(line)).map(g => g.startTime)).toEqual([1, 4.5]);
    syllables[1].endTime = NaN;
    expect(miroTiming(swapMiroLine(line)).map(g => g.startTime)).toEqual([1, 3]);
});
