import { expect, it } from 'vitest';
import { drawMiroPaper } from '@/components/visualizer/miro/miroPaper';
import { miroTiming } from '@/components/visualizer/miro/miroTiming';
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
