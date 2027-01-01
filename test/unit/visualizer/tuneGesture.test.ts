import { describe, expect, it } from 'vitest';
import { paintActor, sheetBase } from '@/components/visualizer/tune/actor';
import { Grid } from '@/components/visualizer/tune/grid';
import { REST, type Pose } from '@/components/visualizer/tune/mood';
import { EDGE, TRICKS, type Doing } from '@/components/visualizer/tune/pet';
import { stage } from '@/components/visualizer/tune/stage';
import { perform } from '@/components/visualizer/tune/tricks';
import { characters, type Character } from '@/components/visualizer/tune/tuning';

// Test the composed gesture and prop on the actor's pixel grid, including the spin transform.
const stop = { ...stage(new Grid(213, 120), 1, 0), act: 'look' };

/** Rasterize the actor's rectangles on a fresh sheet, clipping seated costumes at the ground. */
function sheet(character: Character, pose: Pose, trick: Doing | null) {
    const pixels = Array<string>(48 * 48).fill('');
    let dx = 0, dy = 0, sign = 1, floor = 48, pathBottom = 48;
    const floors: number[] = [];
    const ctx = {
        fillStyle: '',
        clearRect() {}, beginPath() {},
        save() { floors.push(floor); },
        restore() { floor = floors.pop()!; },
        rect(_x: number, y: number, _w: number, h: number) { pathBottom = dy + y + h; },
        clip() { floor = Math.min(pathBottom, floor); },
        translate(x: number, y: number) { dx += sign * x; dy += y; },
        scale(x: number) { sign *= x; },
        fillRect(x: number, y: number, w: number, h: number) {
            const left = dx + (sign < 0 ? -x - w : x);
            if (left < 0 || left + w > 48 || dy + y < 0 || dy + y + h > 48) {
                throw new Error(`${character} ${trick?.id} drew beyond the actor sheet`);
            }
            for (let row = dy + y; row < Math.min(dy + y + h, floor); row++) {
                pixels.fill(this.fillStyle, row * 48 + left, row * 48 + left + w);
            }
        },
    };
    paintActor(ctx as unknown as CanvasRenderingContext2D, { ...stop, pose, trick }, 0, character);
    return pixels;
}

const doing = (id: Doing['id'], age: number, length = 4): Doing => ({ id, age, clock: age, length, keyword: false, variant: 0.5 });
const mirrors = (a: string[], b: string[]) => a.every((pixel, i) => pixel === b[i + 47 - 2 * (i % 48)]);
// Check the contact row at the sprite anchor. Wings and tails can reach lower than the feet.
const feetAt = (pixels: string[]) => pixels.slice((sheetBase(stop.act) - 1) * 48, sheetBase(stop.act) * 48);

/** Compare the same pose with and without the prop to follow its motion independently of costume colours. */
function interaction(id: Doing['id'], progress: number, character: Character = 'original') {
    const length = TRICKS[id].seconds[0];
    const trick = doing(id, EDGE + progress * (length - 2 * EDGE), length);
    const pose = perform(REST, trick, true);
    const held = sheet(character, pose, trick);
    const actor = sheet(character, pose, { ...trick, id: 'stretch' });
    const pixels = held.map((pixel, i) => pixel === actor[i] ? '' : pixel);
    let left = 48, right = -1, bottom = -1;
    pixels.forEach((pixel, i) => {
        if (!pixel) return;
        left = Math.min(left, i % 48);
        right = Math.max(right, i % 48);
        bottom = Math.floor(i / 48);
    });
    return {
        pose, held, trick, pixels, left, bottom, width: Math.max(0, right - left + 1),
        top: Math.floor(pixels.findIndex(Boolean) / 48),
    };
}

describe('Tune gestures', () => {
    it.each(['read', 'watchTV', 'toss'] as const)('keeps %s on the sheet and mirrors the entire interaction', id => {
        for (const character of characters) {
            for (const progress of [0.02, 0.16, 0.38, 0.6, 0.75, 0.9, 0.98]) {
                const { held, pose, trick } = interaction(id, progress, character);
                expect(mirrors(sheet(character, { ...pose, flip: true }, trick), held), character).toBe(true);
            }
        }
    });

    it('opens the book, follows the text, turns a page and closes the book', () => {
        const opened = interaction('read', 0.2);
        expect(opened.width).toBeGreaterThan(interaction('read', 0.02).width);
        expect(opened.width).toBeGreaterThan(interaction('read', 0.98).width);
        const reading = Array.from({ length: 21 }, (_, k) => interaction('read', 0.2 + k / 50));
        expect(new Set(reading.map(f => f.pose.gaze)).size).toBeGreaterThan(1);
        expect(reading.some(f => f.bottom - f.top > opened.bottom - opened.top)).toBe(true);
    });

    it('faces the television, watches changing pictures and switches it off', () => {
        const off = interaction('watchTV', 0.08);
        const on = interaction('watchTV', 0.3);
        expect(off.width).toBeGreaterThan(0);
        expect(on.pose.low).toBe(2);
        expect(on.pose.gaze).toBe(1);
        expect(perform({ ...REST, air: 2 }, on.trick, true).air).toBe(0);
        expect(on.pixels).not.toEqual(off.pixels);
        expect(on.pixels).not.toEqual(interaction('watchTV', 0.55).pixels);
        expect(interaction('watchTV', 0.92).pixels).toEqual(off.pixels);
    });

    it('throws the ball, bounces it off the ground and catches it again', () => {
        const [launch, apex, bounce, rebound, caught] = [0.16, 0.38, 0.6, 0.75, 0.9].map(t => interaction('toss', t));
        expect(launch.pose.arms).toBe('out');
        expect(caught.pose.arms).toBe('out');
        expect(apex.pose.up).toBe(true);
        expect(apex.top).toBeGreaterThanOrEqual(0);
        expect(apex.top).toBeLessThan(launch.top);
        expect(bounce.left).toBeGreaterThan(apex.left);
        expect(bounce.bottom).toBe(sheetBase(stop.act) - 1);
        expect(bounce.width).toBeGreaterThan(apex.width);
        expect(rebound.top).toBeGreaterThan(apex.top);
        expect(rebound.top).toBeLessThan(caught.top);
        expect(caught.left).toBeLessThan(rebound.left);
        expect(Math.abs(caught.left - launch.left)).toBeLessThanOrEqual(1);
    });

    it.each(characters)('keeps the umbrella above %s with the shaft ending at the hand', character => {
        const trick = doing('umbrella', 1, 6);
        const pose = perform(REST, trick, true);
        const actor = sheet(character, pose, null);
        const held = sheet(character, pose, trick);
        const shaft = held.reduce((last, pixel, i) => pixel !== actor[i] ? i : last, -1);
        expect(held.findIndex(Boolean)).toBeLessThan(actor.findIndex(Boolean));
        expect(actor[shaft + 48]).toBeTruthy();
    });

    it.each(characters)('shifts the body, feet and yo-yo together and mirrors them for %s', character => {
        const trick = doing('yoyo', 1);
        const pose = perform(REST, trick, true);
        const positions = ([-1, 1] as const).map(sway => {
            const shifted = { ...pose, sway };
            const actor = sheet(character, shifted, null);
            const held = sheet(character, shifted, trick);
            const flipped = sheet(character, { ...shifted, flip: true }, trick);
            expect(mirrors(flipped, held)).toBe(true);
            const string = held.findIndex((pixel, i) => pixel !== actor[i]);
            expect(actor[string - 48]).toBeTruthy();
            return { head: actor.findIndex(Boolean) % 48, feet: feetAt(actor).findIndex(Boolean), string: string % 48 };
        });
        expect(positions[1].head).toBeGreaterThan(positions[0].head);
        expect(positions[1].feet).toBeGreaterThan(positions[0].feet);
        expect(positions[1].string).toBeGreaterThan(positions[0].string);
    });

    it.each(characters)('dips and stretches above planted feet, then settles for %s', character => {
        const frames = Array.from({ length: 91 }, (_, k) => {
            const trick = doing('stretch', k / 30, 3);
            const pose = perform(REST, trick, true);
            const pixels = sheet(character, pose, trick);
            return {
                top: Math.floor(pixels.findIndex(Boolean) / 48),
                planted: feetAt(pixels).some(Boolean),
            };
        });
        const tops = frames.map(f => f.top);
        const dip = Math.max(...tops);
        const stretch = Math.min(...tops);
        expect(dip).toBeGreaterThan(tops[0]);
        expect(stretch).toBeLessThan(tops[0]);
        expect(tops.indexOf(dip)).toBeLessThan(tops.indexOf(stretch));
        expect(frames.every(f => f.planted)).toBe(true);
        expect(frames.at(-1)).toEqual(frames[0]);
    });
});
