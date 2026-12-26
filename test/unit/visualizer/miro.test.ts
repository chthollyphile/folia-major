import { expect, it } from 'vitest';
import { parseLRC, parseYRC } from '@/utils/lyrics/parserCore';
import { drawMiroPaper } from '@/components/visualizer/miro/miroPaper';
import miro from '@/components/visualizer/miro/tuning';
import { miroPage, miroPageMotion, miroTiming, swapMiroLine } from '@/components/visualizer/miro/miroTiming';

// 单句切页之前，快句和尾标点都应完成书写。
it('finishes a short word and its untimed punctuation before the next page', () => {
    const words = [{ text: '雪', startTime: 1.94, endTime: 2 }];
    const line = { fullText: '雪。', words, startTime: 1, endTime: 2.5 };
    const glyphs = miroTiming(line, 2);
    expect(glyphs.map(g => g.char)).toEqual(['雪', '。']);
    for (const g of glyphs) {
        expect(g.startTime + g.duration).toBeLessThan(2 - miroPage(line, 2).exit);
    }
});

it('finishes the final punctuation without waiting for a following lyric', () => {
    const words = [{ text: '雪', startTime: 1.94, endTime: 2 }];
    const last = miroTiming({ fullText: '雪。', words, startTime: 1, endTime: 2 })[1];
    expect(last.startTime + last.duration).toBeLessThan(2);
});

it('keeps the sung starts when a line has room to finish', () => {
    const words = [{ text: '初', startTime: 1, endTime: 2 }, { text: '雪', startTime: 3, endTime: 5 }];
    const glyphs = miroTiming({ fullText: '初雪', words, startTime: 1, endTime: 5 });
    expect(glyphs.map(g => g.startTime)).toEqual([1, 3]);
});

it('holds a brief breath, dissolves over the last 160ms and eases the next page upward', () => {
    const line = { fullText: '雪', words: [], startTime: 1, endTime: 3 };
    const page = miroPage(line, 3.4);
    const at = (t: number) => miroPageMotion(page, t);
    expect(at(1).opacity).toBe(0);
    expect(at(1 + 1 / 12).opacity).toBeCloseTo(0.5);
    expect(at(1).lift).toBe(24);
    expect(at(1.34).lift).toBe(0);
    expect(at(3.2).opacity).toBe(1);
    expect(at(3.32).opacity).toBeCloseTo(0.5);
    expect(at(3.4).opacity).toBe(0);
    expect(at(3.32).opacity).toBeCloseTo(0.5);
    expect(miroPageMotion(page, 1.1, true)).toMatchObject({ zoom: 1, lift: 0 });
    for (const next of [2, 9, Infinity]) {
        const end = Math.min(line.endTime, next);
        expect(miroPageMotion(miroPage(line, next), end - 0.08).opacity).toBeCloseTo(0.5);
        expect(miroPageMotion(miroPage(line, next), end).opacity).toBe(0);
    }
});

it('overlaps several strokes on line-timed and syllable-timed lyrics without changing the sung starts', () => {
    const fullText = '白雪轻轻落在街边的树梢';
    const beats = Array.from(fullText, (text, i) => ({ text, startTime: i * 0.2, endTime: (i + 1) * 0.2 }));
    for (const words of [[], beats]) {
        const glyphs = miroTiming({ fullText, words, startTime: 0, endTime: 2.2 }, 2.2);
        const sample = glyphs[3].startTime + 0.01;
        expect(glyphs.filter(g => g.startTime < sample && g.startTime + g.duration > sample).length).toBeGreaterThanOrEqual(3);
        if (words.length) expect(glyphs[3].startTime).toBe(words[3].startTime);
        expect(glyphs.every(g => g.startTime + g.duration <= 2.04)).toBe(true);
    }
});

it('leaves time to read even a very short page before the fade', () => {
    const line = { fullText: '风雪', words: [], startTime: 1, endTime: 1.12 };
    const page = miroPage(line, Infinity);
    const glyphs = miroTiming(line);
    const finish = Math.max(...glyphs.map(g => g.startTime + g.duration));
    expect(miroPageMotion(page, finish).opacity).toBe(1);
    expect(miroPageMotion(page, 1.12).opacity).toBe(0);
});

it('keeps a staggered group writing across the spaces of a long caption', () => {
    const line = { fullText: '雪落 在 街边 灯 照亮冬夜里的长街 和 归人', words: [], startTime: 0, endTime: 5.169 };
    const glyphs = miroTiming(line, 5.219);
    const active = glyphs.filter(g => g.char.trim() && 2.12 > g.startTime && 2.12 < g.startTime + g.duration);
    expect(active.length).toBeGreaterThanOrEqual(4);
    const fractions = active.map(g => (2.12 - g.startTime) / g.duration);
    expect(fractions[0]).toBeCloseTo(0.635, 2);
    expect(fractions.at(-1)).toBeCloseTo(0.042, 2);
    expect(glyphs.at(-1)!.startTime + glyphs.at(-1)!.duration).toBeCloseTo(4.342);
});

it('uses the same writing rhythm for a line synced LRC as for an untimed translation', () => {
    const lyrics = parseLRC('[00:01.000]雪落 在 街边 灯 照亮冬夜里的长街 和 归人\n[00:06.169]初雪');
    const line = lyrics.lines[0];
    expect(lyrics.isWordByWord).toBe(false);
    expect(line.words.length).toBeGreaterThan(0);
    const rhythm = (words: typeof line.words) => miroTiming({ ...line, words }).map(g => [g.startTime, g.duration]);
    expect(rhythm(line.words)).toEqual(rhythm([]));
    const edited = line.words.map((word, i) => i === 1 ? { ...word, startTime: 1.4 } : word);
    expect(rhythm(edited)[1][0]).toBe(1.4);
});

it('keeps explicit original and translated starts even when they equal the estimated LRC timestamps', () => {
    const line = parseLRC('[00:00.000]春雪\n[00:04.000]风').lines[0];
    const sung = parseYRC('[0,4000](0,1800,0)春(1800,1800,0)雪').lines[0];
    const translated = swapMiroLine({
        ...line, fullText: 'Spring snow', translation: '春雪',
        alternateTexts: [{ role: 'translation', text: '春雪', syllables: sung.words }],
    });
    expect(line.words).toEqual(sung.words);
    expect(miroTiming(line)[1].startTime).toBeCloseTo(1.43);
    expect([sung, translated].map(item => miroTiming(item)[1].startTime)).toEqual([1.8, 1.8]);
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
    expect(glyphs[0].startTime).toBe(1);
    expect(glyphs[2].startTime + glyphs[2].duration).toBeGreaterThan(glyphs[3].startTime);
    expect(glyphs[3].startTime + glyphs[3].duration).toBeCloseTo(2.68);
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
    expect(miroTiming(swapMiroLine(line))).toEqual(miroTiming({ fullText: '春雪', startTime: 1, endTime: 5, words: [] }));
});
