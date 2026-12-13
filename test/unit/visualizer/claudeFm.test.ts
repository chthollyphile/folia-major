import { describe, expect, it } from 'vitest';
import { decorate } from '../../../src/components/visualizer/claudefm/decorations';
import { characters } from '../../../src/components/visualizer/claudefm/tuning';
import { Grid } from '../../../src/components/visualizer/claudefm/grid';
import { drawLyrics, pixelFont, planLyrics, prepareLyrics, sungLeft } from '../../../src/components/visualizer/claudefm/lyrics';
import { drawScene } from '../../../src/components/visualizer/claudefm/scenes';

// Minimal FPX with a two-pixel-high glyph: upper, lower and solid blocks.
const bytes = new Uint8Array([70, 80, 88, 49, 2, 0, 0, 0, 1, 0, 0, 0, 65, 0, 0, 0, 3, 0, 160, 0, 96]);
const font = pixelFont(bytes.buffer);
const line = (fullText: string, startTime: number) => ({ fullText, startTime, endTime: startTime + 4, words: [] });

describe('Tune', () => {
    it('packs paired rows and highlights repeated words at their own time after seeking', () => {
        const song = prepareLyrics([{ ...line('A  A', 1), words: [
            { text: 'A', startTime: 1, endTime: 2 },
            { text: 'A', startTime: 3, endTime: 4 },
        ] }], font);
        const grid = new Grid(120, 60);
        const plan = planLyrics(song, grid, font.height);
        const blocks = (time: number) => {
            grid.data.fill(0);
            drawLyrics(grid, plan, time, 0);
            return Array.from(grid.data).filter((_, i) => i % 4 < 2 && grid.data[i - i % 4] > 252);
        };
        expect(blocks(3)).toEqual([253, 255, 254, 255, 255, 255, 253, 255, 254, 255, 255, 255]);
        expect(blocks(2)).toEqual([253, 255, 254, 255, 255, 255, 253, 127, 254, 127, 255, 127]);
        expect(song[0].width).toBe(14);
    });

    it('keeps punctuation and long CJK lines separated on each lane', () => {
        const lines = [line('…', 0), ...Array.from({ length: 16 }, (_, i) => line('星，星。'.repeat(6), i * 4))];
        const plan = planLyrics(prepareLyrics(lines, font), new Grid(120, 128), 7);
        expect(plan.items[0].index).toBe(1);
        expect(plan.items[0].letters).toHaveLength(24);
        const ends = new Map<number, number>();
        for (const item of plan.items) {
            expect(item.spawn).toBeGreaterThanOrEqual(ends.get(item.y) ?? -Infinity);
            ends.set(item.y, item.spawn + item.width / plan.speed);
        }
        expect(ends.size).toBe(3);
    });

    it('keeps the last glyph visible before the end, including a line without a free lane', () => {
        const grid = new Grid(120, 60);
        const tallFont = pixelFont(new Uint8Array([70, 80, 88, 49, 14, 11, 0, 0, 0, 0, 0, 0]).buffer);
        const song = prepareLyrics([0, 1, 2].map(i => line('星'.repeat(24), i)), tallFont);
        const plan = planLyrics(song, grid, 7);
        expect(plan.items).toHaveLength(2);
        for (const item of plan.byIndex.values()) {
            const now = item.end - 0.01;
            const x = sungLeft(item, now, grid.cols, plan.speed) + item.width - 10;
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x + 10).toBeLessThanOrEqual(grid.cols);
            grid.data.fill(0);
            drawLyrics(grid, plan, now, item.index);
            expect(grid.data[((item.y + 1) * grid.cols + x) * 4 + 1]).toBe(255);
        }
    });

    it('switches distinct decorations in every scene without touching the lyric band', () => {
        const grid = new Grid(120, 90);
        for (let scene = 0; scene < 4; scene++) {
            const marks = new Set<string>();
            for (const character of characters) {
                const actor = drawScene(grid, scene, 1);
                const sky = grid.data.slice(0, 32 * grid.cols * 4);
                decorate(grid, actor, character);
                expect(grid.data.slice(0, sky.length)).toEqual(sky);
                const marked = grid.data.filter((_, i) => i % 4 === 2);
                expect(marked.some(Boolean)).toBe(character !== 'original');
                marks.add(marked.join(','));
            }
            expect(marks.size).toBe(characters.length);
        }
    });

    it('redraws each scene deterministically across camera moves and a scanline wipe', () => {
        const grid = new Grid(160, 64);
        const back = new Grid(160, 64);
        for (let i = 0; i < 4; i++) {
            drawScene(grid, i, 4);
            const original = grid.data.slice();
            drawScene(grid, i, 22);
            expect(grid.data.some((v, j) => v !== original[j])).toBe(true);
            drawScene(back, i, 4);
            grid.wipe(back, 0);
            expect(grid.data.every((v, j) => v === original[j])).toBe(true);
        }
    });
});
