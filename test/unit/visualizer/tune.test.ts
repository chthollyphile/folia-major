import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decorate } from '../../../src/components/visualizer/tune/decorations';
import { characters } from '../../../src/components/visualizer/tune/tuning';
import { Grid } from '../../../src/components/visualizer/tune/grid';
import { clearLyrics, layoutLyrics, type LyricLayout, pixelFont, planLyrics, prepareLyrics, sungLeft, wrapLine } from '../../../src/components/visualizer/tune/lyrics';
import { palette } from '../../../src/components/visualizer/tune/runtime';
import { drawScene } from '../../../src/components/visualizer/tune/scenes';

// Minimal FPX with a two-pixel-high glyph: upper, lower and solid blocks.
const bytes = new Uint8Array([70, 80, 88, 49, 2, 0, 0, 0, 1, 0, 0, 0, 65, 0, 0, 0, 3, 0, 160, 0, 96]);
const font = pixelFont(bytes.buffer);
// No glyphs: every character is a 10-wide placeholder box (4 for spaces) seven rows high.
const tallFont = pixelFont(new Uint8Array([70, 80, 88, 49, 14, 11, 0, 0, 0, 0, 0, 0]).buffer);
const line = (fullText: string, startTime: number, endTime = startTime + 4) => ({ fullText, startTime, endTime, words: [] });

describe('Tune', () => {
    it('packs paired bitmap rows into half blocks', () => {
        expect(font.height).toBe(1);
        expect(font.glyph('A')).toEqual({ width: 3, pixels: [[0, 0, '\u00fd'], [1, 0, '\u00fe'], [2, 0, '\u00ff']] });
    });

    it('reads the shipped font with glyphs for every script it covers', () => {
        const file = readFileSync(new URL('../../../src/components/visualizer/tune/fonts/fusion-pixel-10px.fpx', import.meta.url));
        const shipped = pixelFont(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
        expect(shipped.height).toBeGreaterThan(4);
        // The fallback box is 10 wide with no pixels in its outer rows; a real glyph has its own advance and shape.
        for (const char of 'Aé你好調あア한ГΩ，「') {
            const glyph = shipped.glyph(char);
            expect(glyph.pixels.length, char).toBeGreaterThan(0);
            expect(glyph.width, char).toBeLessThanOrEqual(12);
        }
        expect(shipped.glyph('a').width).toBeLessThan(shipped.glyph('你').width);
    });

    it('refuses a page served in place of the font', () => {
        expect(() => pixelFont(new TextEncoder().encode('<!doctype html><html></html>').buffer)).toThrow();
        expect(() => pixelFont(bytes.buffer.slice(0, 20))).toThrow();
    });

    it('lights repeated words at their own time after seeking', () => {
        const song = prepareLyrics([{ ...line('A  A', 1), words: [
            { text: 'A', startTime: 1, endTime: 2 },
            { text: 'A', startTime: 3, endTime: 4 },
        ] }], font);
        const plan = planLyrics(song, new Grid(120, 60), font.height);
        const lit = (time: number) => layoutLyrics(plan, 120, time, 0)[0].lit;
        expect(lit(3.1)).toBe(4);
        expect(lit(2)).toBeLessThan(4);
        expect(lit(2)).toBeGreaterThanOrEqual(1);
        expect(layoutLyrics(plan, 120, 2, -1)[0].lit).toBe(-1);
        expect(song[0].width).toBe(14);
    });

    it('wraps a line wider than the screen at spaces, keeping each part inside', () => {
        const [prepared] = prepareLyrics([line('aaaa bbbb cccc dddd', 0, 8)], tallFont);
        const parts = wrapLine(prepared, 100);
        expect(parts.map(part => part.letters.map(letter => letter.char).join(''))).toEqual(['aaaa bbbb', 'cccc dddd']);
        for (const part of parts) expect(part.width).toBeLessThanOrEqual(100);
        expect(parts[0].start).toBe(0);
        expect(parts[1].start).toBe(parts[0].end);
        expect(parts[1].end).toBe(8);
        expect(parts[1].letters[0].offset).toBe(0);
    });

    it('wraps CJK between characters but never before closing punctuation', () => {
        const [prepared] = prepareLyrics([line('星星星星，星星星星', 0)], tallFont);
        const parts = wrapLine(prepared, 60);
        expect(parts.map(part => part.letters.map(letter => letter.char).join(''))).toEqual(['星星星星，', '星星星星']);
    });

    it('plans a sliver of a screen without hanging or losing glyphs', () => {
        const song = prepareLyrics([line('aaaa bbbb cccc dddd', 0, 8), line('星星星星，星星星星', 8)], tallFont);
        for (let cols = 1; cols <= 16; cols++) {
            const plan = planLyrics(song, new Grid(cols, 180), tallFont.height);
            const kept = [...plan.byIndex.values()].flat().map(part => part.letters.length).reduce((a, b) => a + b, 0);
            expect(kept).toBeGreaterThan(0);
        }
    });

    it('gives zero-width marks and joiners no room', () => {
        const [prepared] = prepareLyrics([line('a\u200Bb\uFE0F', 0)], tallFont);
        expect(prepared.width).toBe(20);
    });

    it('keeps banners apart on each lane and below the reserved top', () => {
        const lines = [line('…', 0), ...Array.from({ length: 16 }, (_, i) => line('星，星。'.repeat(2), i * 4))];
        const grid = new Grid(120, 128);
        const plan = planLyrics(prepareLyrics(lines, tallFont), grid, tallFont.height);
        expect(plan.items[0].index).toBe(1);
        const ends = new Map<number, number>();
        for (const item of plan.items) {
            expect(item.spawn).toBeGreaterThanOrEqual(ends.get(item.y) ?? -Infinity);
            ends.set(item.y, item.spawn + item.width / plan.speed);
        }
        expect(ends.size).toBe(3);
        const lowered = planLyrics(prepareLyrics(lines, tallFont), grid, tallFont.height, 20);
        for (const item of lowered.items) expect(item.y).toBeGreaterThanOrEqual(20);
    });

    it('keeps the sung glyph on screen and brings a late banner fully in once singing starts', () => {
        const cols = 120;
        const song = prepareLyrics([0, 1, 2].map(i => line('星'.repeat(9), i)), tallFont);
        const plan = planLyrics(song, new Grid(cols, 60), tallFont.height);
        for (const parts of plan.byIndex.values()) {
            for (const item of parts) {
                const now = item.end - 0.01;
                const last = item.letters[item.letters.length - 1];
                const x = sungLeft(item, now, cols, plan.speed) + last.offset;
                expect(x).toBeGreaterThanOrEqual(0);
                expect(x + last.glyph.width).toBeLessThanOrEqual(cols);
            }
        }
        const late = { ...plan.items[0], spawn: plan.items[0].start - 0.01 };
        const fits = sungLeft(late, late.start + 0.6, cols, plan.speed);
        expect(fits + late.width).toBeLessThanOrEqual(cols);
        expect(sungLeft(late, late.start + 0.3, cols, plan.speed)).toBeGreaterThan(fits);
    });

    it('never hides, overlaps or jumps a banner, even when lines come faster than the lanes clear', () => {
        for (const first of [7, 11, 23]) {
        // A seeded song of short, dense CJK and Latin lines: the busy lanes make most lines enter late.
            let seed = first;
            const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
            let time = 1;
            const lines = Array.from({ length: 40 }, (_, i) => {
                const length = 2 + Math.floor(random() * (i % 7 ? 9 : 24));
                const text = i % 3 ? '星'.repeat(length) : Array.from({ length }, () => 'ab').join(' ');
                const start = time;
                time += 1.2 + random() * 2.8;
                return line(text, start, time - 0.1);
            });
            const song = prepareLyrics(lines, tallFont);
            for (const cols of [60, 90, 213, 380]) {
                const plan = planLyrics(song, new Grid(cols, 60), tallFont.height);
                let previous = new Map<object, number>();
                for (let now = 0; now < time + 4; now += 1 / 30) {
                    let active = -1;
                    for (const [i, l] of lines.entries()) if (l.startTime <= now) active = i;
                    const layout = layoutLyrics(plan, cols, now, active);
                    const rows = new Map<number, LyricLayout[]>();
                    for (const entry of layout) rows.set(entry.item.y, [...rows.get(entry.item.y) ?? [], entry]);
                    for (const row of rows.values()) {
                        row.sort((a, b) => a.left - b.left);
                        for (let i = 1; i < row.length; i++) expect(row[i].left, `${cols} cols at ${now.toFixed(2)} s`).toBeGreaterThanOrEqual(row[i - 1].left + row[i - 1].item.width);
                    }
                    // The line being sung is on screen while it is sung.
                    const sung = plan.byIndex.get(active)?.filter(item => item.start <= now && now < item.end) ?? [];
                    if (sung.length) expect(layout.some(entry => entry.item === sung[sung.length - 1]), `${first} ${cols} cols at ${now.toFixed(2)} s: ${sung.map(i => `${i.start}-${i.end} w${i.width} L${layout.find(e => e.item === i)?.left}`).join()}`).toBe(true);
                    // Nothing jumps: no banner moves more than a glide allows in one frame. On a sliver of a screen a line cut
                    // into parts sung for 0.16 s each can arrive before its lane has room; only there may a push be abrupt.
                    const next = new Map<object, number>();
                    for (const entry of layout) {
                        const before = previous.get(entry.item);
                        if (before !== undefined && cols >= 90) expect(Math.abs(entry.left - before), `${cols} cols at ${now.toFixed(2)} s`).toBeLessThan(cols * 0.16);
                        next.set(entry.item, entry.left);
                    }
                    previous = next;
                }
            }
        }
    // Some thousand layouts per song and width: well under a second alone, slower with the whole suite running.
    }, 30_000);

    it('clears a padded strip behind each banner', () => {
        const grid = new Grid(60, 20);
        grid.data.fill(9);
        const [prepared] = prepareLyrics([line('AA', 0)], font);
        const banner = { ...prepared, spawn: 0, y: 5, lane: 0, exit: 0 };
        clearLyrics(grid, [{ item: banner, left: 10.5, lit: 0, light: 1 }], 1, 2);
        const row = (y: number) => Array.from({ length: 60 }, (_, x) => grid.data[(y * 60 + x) * 4]);
        expect(row(5).map((v, x) => (v ? -1 : x)).filter(x => x >= 0)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
        expect(row(4).filter(v => !v)).toHaveLength(11);
        expect(row(7).every(Boolean)).toBe(true);
    });

    it('takes paper and ink from the theme and darkens accents only on light paper', () => {
        const dark = palette({ name: '', backgroundColor: '#000000', primaryColor: '#ffffff', accentColor: '#fff', secondaryColor: '#888', fontStyle: 'sans', animationIntensity: 'normal' });
        expect(dark).toEqual({ paper: [0, 0, 0], ink: [1, 1, 1], light: false });
        expect(palette({ ...{ name: '', primaryColor: '#000', accentColor: '#000', secondaryColor: '#000', fontStyle: 'sans', animationIntensity: 'normal' }, backgroundColor: '#f5f5f4' }).light).toBe(true);
    });

    it('switches distinct decorations in every scene without touching the lyric band', () => {
        const grid = new Grid(120, 90);
        for (let scene = 0; scene < 4; scene++) {
            const marks = new Set<string>();
            for (const character of characters) {
                const actor = drawScene(grid, scene, 1);
                const sky = grid.data.slice(0, 32 * grid.cols * 4);
                decorate(grid, actor, character);
                expect(sky.every((value, index) => grid.data[index] === value)).toBe(true);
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
