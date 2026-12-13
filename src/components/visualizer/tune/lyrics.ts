import type { Line } from '../../../types';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';
import type { Grid } from './grid';

// Pixel lyrics: the bitmap font, line wrapping, lane planning and where each banner sits at a given time.
// Decode only glyphs used by this song. Each pair of bitmap rows becomes one terminal row.
type Pixel = [number, number, string];
type Glyph = { width: number; pixels: Pixel[] };
type Letter = { char: string; offset: number; glyph: Glyph; startTime: number };

export function pixelFont(bytes: ArrayBuffer) {
    const view = new DataView(bytes);
    const magic = bytes.byteLength >= 12 ? String.fromCharCode(...new Uint8Array(bytes, 0, 4)) : '';
    const rows = magic ? view.getUint8(4) : 0;
    const count = magic ? view.getUint32(8, true) : 0;
    // A page served in place of the font (a gateway's index.html for a stale hashed name) must not be read as glyphs.
    if (magic !== 'FPX1' || bytes.byteLength < 12 + count * (5 + rows * 2)) throw new Error('Tune: not a pixel font');
    const cache = new Map<number, Glyph>();
    return {
        height: Math.ceil(rows / 2),
        glyph(char: string) {
            const code = char.codePointAt(0) ?? 0;
            const cached = cache.get(code);
            if (cached) return cached;
            let lo = 0;
            let hi = count;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (view.getUint32(12 + mid * 4, true) < code) lo = mid + 1;
                else hi = mid;
            }
            const found = lo < count && view.getUint32(12 + lo * 4, true) === code;
            // Marks and format characters the font lacks (zero-width space, joiners, variation selectors) take no room.
            const width = found ? view.getUint8(12 + count * 4 + lo) : /[\p{M}\p{Cf}]/u.test(char) ? 0 : /\s/u.test(char) ? 4 : 10;
            const pixels: Pixel[] = [];
            const bits = (y: number) => {
                if (y >= rows) return 0;
                if (found) return view.getUint16(12 + count * 5 + (lo * rows + y) * 2, true);
                if (width === 4 || y < 3 || y > rows - 3) return 0;
                return y === 3 || y === rows - 3 ? 0xff00 : 0x8100;
            };
            for (let y = 0; y < rows; y += 2) {
                const top = bits(y);
                const bottom = bits(y + 1);
                for (let x = 0; x < width; x++) {
                    const mask = 0x8000 >>> x;
                    const block = (top & mask ? 1 : 0) + (bottom & mask ? 2 : 0);
                    if (block) pixels.push([x, y / 2, String.fromCharCode(252 + block)]);
                }
            }
            const glyph = { width, pixels };
            cache.set(code, glyph);
            return glyph;
        },
    };
}

export function prepareLyrics(lines: Line[], font: ReturnType<typeof pixelFont>) {
    return lines.flatMap((line, index) => {
        if (/^[.…。\s]*$/u.test(line.fullText)) return [];
        let width = 0;
        const letters: Letter[] = buildLineGraphemeTimeline(line).flatMap(({ char, startTime }) =>
            Array.from(char, c => {
                const glyph = font.glyph(c);
                const offset = width;
                width += glyph.width;
                return { char: c, offset, glyph, startTime };
            }));
        return [{ index, start: line.startTime, end: line.endTime, width, letters }];
    });
}

type Prepared = ReturnType<typeof prepareLyrics>[number];

const space = /\s/u;
// Closing marks stay with the character before them, opening marks with the one after.
const closing = /[，。、！？：；,.!?:;)\]}）】」』》〉…~〜ーっッ]/u;
const opening = /[([{（【「『《〈]/u;
const wide = (char: string) => (char.codePointAt(0) ?? 0) >= 0x2e80;

function breakable(letters: Letter[], i: number) {
    const before = letters[i - 1].char;
    const after = letters[i].char;
    if (space.test(after) || closing.test(after) || opening.test(before)) return false;
    return space.test(before) || wide(before) || wide(after);
}

// A line wider than the screen becomes several banners of similar width, broken at spaces or between CJK characters.
export function wrapLine(line: Prepared, max: number): Prepared[] {
    if (line.width <= max || line.letters.length < 2 || max < 1) return [line];
    // A sliver of a screen cannot cut more parts than there are glyphs.
    const parts = Math.min(Math.ceil(line.width / max), line.letters.length);
    const cuts: number[] = [];
    let from = 0;
    for (let part = 1; part < parts && from < line.letters.length - 1; part++) {
        const ideal = line.width * part / parts;
        let best = -1;
        for (let i = from + 1; i < line.letters.length; i++) {
            const offset = line.letters[i].offset;
            if (offset - line.letters[from].offset > max) break;
            if (breakable(line.letters, i) && (best < 0 || Math.abs(offset - ideal) < Math.abs(line.letters[best].offset - ideal))) best = i;
        }
        if (best < 0) {
            // No break opportunity fits: cut at the last glyph that does.
            best = from + 1;
            while (best + 1 < line.letters.length && line.letters[best + 1].offset - line.letters[from].offset <= max) best++;
        }
        cuts.push(best);
        from = best;
    }
    const bounds = [0, ...cuts, line.letters.length];
    return bounds.slice(1).flatMap((end, k) => {
        let start = bounds[k];
        while (start < end && space.test(line.letters[start].char)) start++;
        let stop = end;
        while (stop > start && space.test(line.letters[stop - 1].char)) stop--;
        if (start === stop) return [];
        const left = line.letters[start].offset;
        const letters = line.letters.slice(start, stop).map(letter => ({ ...letter, offset: letter.offset - left }));
        const last = letters[letters.length - 1];
        return [{
            index: line.index,
            start: k ? letters[0].startTime : line.start,
            end: end < line.letters.length ? line.letters[end].startTime : line.end,
            width: last.offset + last.glyph.width,
            letters,
        }];
    });
}

// All lanes share a velocity, so reserving space at the right edge prevents later collisions.
// `top` is the first row lyrics may use (below the harmony line when one is shown).
export function planLyrics(song: ReturnType<typeof prepareLyrics>, grid: Grid, height: number, top = 0) {
    const { cols, rows } = grid;
    const margin = marginOf(cols);
    const first = Math.max(Math.ceil(rows * 0.06), top);
    const band = Math.max(0, Math.floor(rows * 0.35) - first);
    const lanes = Math.max(1, Math.min(3, Math.floor((band + 2) / (height + 2))));
    const pitch = Math.max(height + 1, Math.floor(band / lanes));
    const available = Array<number>(lanes).fill(-Infinity);
    const banners = song.flatMap(line => wrapLine(line, cols - 2 * margin));
    const total = banners.reduce((sum, line) => sum + line.width + 8, 0);
    const span = banners.length ? banners[banners.length - 1].start - banners[0].start + 8 : 8;
    const speed = Math.min(cols * 3 / 13, Math.max(cols / 13, total * 1.15 / span / lanes));
    const planned = banners.map(line => {
        // Enter early enough that a banner which fits is whole on screen when its singing starts.
        const lead = Math.max(0.3 * cols, Math.min(line.width + margin, cols));
        const desired = line.start - lead / speed;
        const lane = available.indexOf(Math.min(...available));
        const crowded = available[lane] > desired + 1.2;
        const spawn = crowded ? desired : Math.max(desired, available[lane]);
        if (!crowded) available[lane] = spawn + (line.width + 8) / speed;
        const y = first + lane * pitch + Math.max(0, Math.floor((pitch - height) / 2));
        return { ...line, spawn, y, crowded };
    });
    const items: (typeof planned[number] & { exit: number })[] = [];
    // The same objects in both: the lyric layer keeps a banner's texture by identity, across the sung and idle states.
    const byIndex = new Map<number, typeof planned>();
    for (const line of planned) {
        // A line that had to accelerate must not jump back to the right when singing ends.
        const item = line.crowded ? line : { ...line, exit: sungLeft(line, line.end, cols, speed) };
        if (item !== line) items.push(item as typeof items[number]);
        byIndex.set(item.index, [...byIndex.get(item.index) ?? [], item]);
    }
    return { items, byIndex, speed, height };
}

export type Banner = Prepared & { spawn: number; y: number };
export type LyricPlan = ReturnType<typeof planLyrics>;
/** Where a banner sits at one moment: left edge in (fractional) cells, glyphs already sung (-1 when not the sung line). */
export type LyricLayout = { item: Banner; left: number; lit: number; light: number };

const CATCH_UP = 0.6;
const marginOf = (cols: number) => Math.max(2, Math.round(cols * 0.04));

// Keep the sung glyph on screen even when a narrow viewport cannot fit the whole line.
export function sungLeft(item: Banner, now: number, cols: number, speed: number) {
    // A banner that a busy lane let in late glides left over CATCH_UP seconds once singing starts, until it fits.
    const margin = marginOf(cols);
    const late = Math.max(0, cols - (item.start - item.spawn) * speed - Math.max(margin, cols - item.width - margin));
    const k = Math.min(1, Math.max(0, (now - item.start) / CATCH_UP));
    const drift = cols - (now - item.spawn) * speed - late * k * k * (3 - 2 * k);
    const duration = Math.max(0.001, item.end - item.start);
    const progress = Math.min(1, Math.max(0, (now - item.start) / (duration * 0.9)));
    const lead = cols * 0.7;
    const target = lead - Math.max(0, item.width - cols * 0.3) * progress;
    const letter = item.letters[sungCount(item, now) - 1] ?? item.letters[0];
    const right = cols - letter.offset - letter.glyph.width;
    return Math.max(-letter.offset, Math.min(drift, target, right));
}

function sungCount(item: Banner, now: number) {
    let count = 0;
    while (count < item.letters.length && item.letters[count].startTime <= now) count++;
    return count;
}

/** The banners on screen at `now`, the sung one first: it wins over previews that would overlap it. */
export function layoutLyrics(plan: LyricPlan, cols: number, now: number, active: number): LyricLayout[] {
    // The banner being sung is the last part of the active line whose singing has started.
    const parts = plan.byIndex.get(active) ?? [];
    let current: Banner | undefined;
    for (const part of parts) if (!current || part.start <= now) current = part;
    const layout: LyricLayout[] = [];
    const focus = current ? sungLeft(current, now, cols, plan.speed) : 0;
    if (current) layout.push({ item: current, left: focus, lit: sungCount(current, now), light: 0.5 });
    for (const item of plan.items) {
        if (item.index === current?.index && item.start === current.start) continue;
        const left = now >= item.end
            ? item.exit - (now - item.end) * plan.speed
            : cols - (now - item.spawn) * plan.speed;
        if (left >= cols || left + item.width < 0) continue;
        if (current && item.y === current.y && left < focus + current.width + 2 && left + item.width + 2 > focus) continue;
        const sung = item.index === active;
        layout.push({ item, left, lit: sung ? sungCount(item, now) : -1, light: sung ? 0.5 : 0.3 });
    }
    return layout;
}

/** Clears the strip behind each banner, `pad` cells wider on each side, so the scenery never shows through a glyph. */
export function clearLyrics(grid: Grid, layout: LyricLayout[], height: number, pad: number) {
    for (const { item, left } of layout) {
        for (let row = item.y - 1; row < item.y + height + 1; row++) {
            if (row < 0 || row >= grid.rows) continue;
            const start = row * grid.cols + Math.max(0, Math.floor(left) - pad);
            const end = row * grid.cols + Math.min(grid.cols, Math.ceil(left + item.width) + pad);
            if (end > start) grid.data.fill(0, start * 4, end * 4);
        }
    }
}
