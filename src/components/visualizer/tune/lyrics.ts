import type { Line } from '../../../types';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';
import type { Grid } from './grid';

// Pixel lyrics: the bitmap font, line wrapping, lane planning and where each banner sits at a given time.
// Decode only glyphs used by this song. Each pair of bitmap rows becomes one terminal row.
type Pixel = [number, number, string];
type Glyph = { width: number; pixels: Pixel[] };
/** `at`: where the character sits in the line's text, for keyword colours; -1 where the timeline and text part ways. */
type Letter = { char: string; offset: number; glyph: Glyph; startTime: number; at: number };
/**
 * Draws a character the bitmap font lacks: its advance (at most 16) and one 16-bit mask per bitmap row, bit 15 the
 * leftmost pixel; null when it cannot. `rows` and `baseline` are the font's.
 */
export type GlyphFallback = (char: string, rows: number, baseline: number) => { width: number; rows: number[] } | null;

export function pixelFont(bytes: ArrayBuffer, fallback?: GlyphFallback) {
    const view = new DataView(bytes);
    const magic = bytes.byteLength >= 12 ? String.fromCharCode(...new Uint8Array(bytes, 0, 4)) : '';
    const rows = magic ? view.getUint8(4) : 0;
    const baseline = magic ? view.getUint8(5) : 0;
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
            const blank = !found && /[\p{M}\p{Cf}\s]/u.test(char);
            // Other scripts the subset leaves out (Cyrillic, Greek, Vietnamese letters, rare ideographs) are drawn by
            // the page's own fonts at the bitmap's size; without that, a box.
            const drawn = found || blank ? null : fallback?.(char, rows, baseline) ?? null;
            const width = found ? view.getUint8(12 + count * 4 + lo) : blank ? (/\s/u.test(char) ? 4 : 0) : drawn ? drawn.width : 10;
            const pixels: Pixel[] = [];
            const bits = (y: number) => {
                if (y >= rows) return 0;
                if (found) return view.getUint16(12 + count * 5 + (lo * rows + y) * 2, true);
                if (drawn) return drawn.rows[y] ?? 0;
                if (blank || y < 3 || y > rows - 3) return 0;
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
        let cursor = 0;
        const letters: Letter[] = buildLineGraphemeTimeline(line).flatMap(({ char, startTime }) => {
            const found = line.fullText.indexOf(char, cursor);
            if (found >= 0) cursor = found + char.length;
            // Composed first: a decomposed é or ộ is one glyph in the font, its marks alone are not.
            return Array.from(char.normalize('NFC'), c => {
                const glyph = font.glyph(c);
                const offset = width;
                width += glyph.width;
                return { char: c, offset, glyph, startTime, at: found };
            });
        });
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
    const cuts: number[] = [];
    let from = 0;
    // Each cut aims at an equal share of what is left, so the parts stay even and the last one fits as well.
    while (from < line.letters.length - 1 && line.width - line.letters[from].offset > max) {
        const rest = line.width - line.letters[from].offset;
        const ideal = line.letters[from].offset + rest / Math.ceil(rest / max);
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

// All lanes share a velocity. A line whose lane is still busy enters late and glides into place just before it is
// sung; the banners ahead of it on that lane are pushed along (layoutLyrics), so no line is hidden or overlapped.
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
    const items = banners.map((line) => {
        // Enter early enough that a banner which fits is whole on screen when its singing starts.
        const lead = Math.max(0.3 * cols, Math.min(line.width + margin, cols));
        const desired = line.start - lead / speed;
        const lane = available.indexOf(Math.min(...available));
        const spawn = Math.max(desired, available[lane]);
        const y = first + lane * pitch + Math.max(0, Math.floor((pitch - height) / 2));
        const item: Banner = { ...line, spawn, y, lane, exit: 0 };
        // The glide moves it on as if it had entered `late` cells earlier, once it is done: the next one on the lane
        // keeps its distance from where it is by then.
        const after = spawn + (line.width + 8) / speed;
        available[lane] = Math.min(after, Math.max(after - lateOf(item, cols, speed) / speed, item.start));
        // A line that had to accelerate must not jump back to the right when singing ends.
        item.exit = sungLeft(item, item.end, cols, speed);
        return item;
    });
    // The same objects in both: the lyric layer keeps a banner's texture by identity, across the sung and idle states.
    const byIndex = new Map<number, Banner[]>();
    for (const item of items) byIndex.set(item.index, [...byIndex.get(item.index) ?? [], item]);
    return { items, byIndex, speed, height, lanes };
}

export type Banner = Prepared & {
    spawn: number; y: number; lane: number;
    /** Left edge when its singing ends; from there it drifts at the shared speed. */
    exit: number;
};
export type LyricPlan = ReturnType<typeof planLyrics>;
/** Where a banner sits at one moment: left edge in (fractional) cells, glyphs already sung (-1 when not the sung line). */
export type LyricLayout = { item: Banner; left: number; lit: number; light: number };

const CATCH_UP = 0.6;
/** Seconds of glide per screen width it covers: at its fastest, smoothstep's middle, two screens a second. */
const GLIDE = 0.75;
/** Cells kept between neighbouring banners on a lane when one pushes another. */
const GAP = 4;
const marginOf = (cols: number) => Math.max(2, Math.round(cols * 0.04));
const smooth = (k: number) => k * k * (3 - 2 * k);

/** How far right of its place a banner is when its singing starts, because its lane let it in late. */
function lateOf(item: Banner, cols: number, speed: number) {
    const margin = marginOf(cols);
    return Math.max(0, cols - (item.start - item.spawn) * speed - Math.max(margin, cols - item.width - margin));
}

/** The part of the glide done by `now`, in cells: it ends as singing starts, and takes longer the further it goes. */
function caughtUp(item: Banner, now: number, cols: number, speed: number) {
    const late = lateOf(item, cols, speed);
    const glide = Math.max(CATCH_UP, late / cols * GLIDE);
    return late * smooth(Math.min(1, Math.max(0, (now - item.start + glide) / glide)));
}

/** Left edge of a banner at `now`: drifting in (gliding if late), sung, then drifting out. */
function leftOf(item: Banner, now: number, cols: number, speed: number) {
    if (now < item.start) return cols - (now - item.spawn) * speed - caughtUp(item, now, cols, speed);
    if (now < item.end) return sungLeft(item, now, cols, speed);
    return item.exit - (now - item.end) * speed;
}

// Keep the sung glyph on screen even when a narrow viewport cannot fit the whole line. Never moves right as time
// passes, and starts where the drifting banner is.
export function sungLeft(item: Banner, now: number, cols: number, speed: number) {
    const drift = cols - (now - item.spawn) * speed - caughtUp(item, now, cols, speed);
    const duration = Math.max(0.001, item.end - item.start);
    const progress = Math.min(1, Math.max(0, (now - item.start) / (duration * 0.9)));
    // A banner wider than 30 % of the screen scrolls on while it is sung, so its end comes into view.
    const target = item.width > cols * 0.3 ? cols * 0.7 - (item.width - cols * 0.3) * progress : Infinity;
    const letter = item.letters[sungCount(item, now) - 1] ?? item.letters[0];
    const right = cols - letter.offset - letter.glyph.width;
    return Math.max(-letter.offset, Math.min(drift, target, right));
}

function sungCount(item: Banner, now: number) {
    let count = 0;
    while (count < item.letters.length && item.letters[count].startTime <= now) count++;
    return count;
}

/** The banners on screen at `now`, the sung one first. Each lane keeps its order with GAP cells between banners. */
export function layoutLyrics(plan: LyricPlan, cols: number, now: number, active: number): LyricLayout[] {
    // The banner being sung is the last part of the active line whose singing has started.
    const parts = plan.byIndex.get(active) ?? [];
    let current: Banner | undefined;
    for (const part of parts) if (!current || part.start <= now) current = part;
    const lanes: { item: Banner; left: number }[][] = Array.from({ length: plan.lanes }, () => []);
    for (const item of plan.items) {
        const left = leftOf(item, now, cols, plan.speed);
        // Long gone, or not near the screen yet: it neither shows nor pushes one that does.
        if (left > 2 * cols || left + item.width < -cols) continue;
        lanes[item.lane].push({ item, left });
    }
    const layout: LyricLayout[] = [];
    for (const lane of lanes) {
        // A banner gliding in pushes the ones ahead (to its left) along, and a pushed banner keeps its new distance
        // as both drift on. Only a banner on the screen pushes: beyond the edge the planner's spacing does not hold
        // yet (a late banner's glide has not begun), and once it is in it does.
        for (let i = lane.length - 2; i >= 0; i--) {
            if (lane[i + 1].left < cols) lane[i].left = Math.min(lane[i].left, lane[i + 1].left - lane[i].item.width - GAP);
        }
        for (const { item, left } of lane) {
            if (left >= cols || left + item.width < 0) continue;
            const sung = item.index === active;
            const entry = { item, left, lit: sung && item.start <= now ? sungCount(item, now) : -1, light: sung ? 0.5 : 0.3 };
            if (item === current) layout.unshift(entry);
            else layout.push(entry);
        }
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
