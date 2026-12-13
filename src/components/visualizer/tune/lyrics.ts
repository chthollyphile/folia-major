import type { Line } from '../../../types';
import { buildLineGraphemeTimeline } from '../../../utils/lyrics/graphemeTiming';
import type { Grid } from './grid';

// Decode only glyphs used by this song. Each pair of bitmap rows becomes one terminal row.
type Pixel = [number, number, string];
type Glyph = { width: number; pixels: Pixel[] };

export function pixelFont(bytes: ArrayBuffer) {
    const view = new DataView(bytes);
    const rows = view.getUint8(4);
    const count = view.getUint32(8, true);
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
            const width = found ? view.getUint8(12 + count * 4 + lo) : /\s/u.test(char) ? 4 : 10;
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
        const letters = buildLineGraphemeTimeline(line).flatMap(({ char, startTime }) =>
            Array.from(char, c => {
                const glyph = font.glyph(c);
                const offset = width;
                width += glyph.width;
                return { offset, glyph, startTime };
            }));
        return [{ index, start: line.startTime, end: line.endTime, width, letters }];
    });
}

// All lanes share a velocity, so reserving space at the right edge prevents later collisions.
export function planLyrics(song: ReturnType<typeof prepareLyrics>, grid: Grid, height: number) {
    const { cols, rows } = grid;
    const band = Math.floor(rows * 0.29);
    const lanes = Math.max(1, Math.min(3, Math.floor((band + 2) / (height + 2))));
    const pitch = Math.floor(band / lanes);
    const available = Array<number>(lanes).fill(-Infinity);
    const total = song.reduce((sum, line) => sum + line.width + 8, 0);
    const span = song.length ? song[song.length - 1].start - song[0].start + 8 : 8;
    const speed = Math.min(cols * 3 / 13, Math.max(cols / 13, total * 1.15 / span / lanes));
    const banners = song.map(line => {
        const desired = line.start - 0.3 * cols / speed;
        const lane = available.indexOf(Math.min(...available));
        const crowded = available[lane] > desired + 1.2;
        const spawn = crowded ? desired : Math.max(desired, available[lane]);
        if (!crowded) available[lane] = spawn + (line.width + 8) / speed;
        const y = Math.ceil(rows * 0.06) + lane * pitch + Math.max(0, Math.floor((pitch - height) / 2));
        return { ...line, spawn, y, crowded };
    });
    const items = banners.filter(item => !item.crowded).map(item => ({
        ...item,
        // A line that had to accelerate must not jump back to the right when singing ends.
        exit: sungLeft(item, item.end, cols, speed),
    }));
    const byIndex = new Map(banners.map(item => [item.index, item]));
    return { items, byIndex, speed, height };
}

type Banner = ReturnType<typeof prepareLyrics>[number] & { spawn: number; y: number };

// Keep the sung glyph on screen even when a narrow viewport cannot fit the whole line.
export function sungLeft(item: Banner, now: number, cols: number, speed: number) {
    const drift = cols - (now - item.spawn) * speed;
    const duration = Math.max(0.001, item.end - item.start);
    const progress = Math.min(1, Math.max(0, (now - item.start) / (duration * 0.9)));
    const lead = cols * 0.7;
    const target = lead - Math.max(0, item.width - cols * 0.3) * progress;
    let cursor = 0;
    while (cursor + 1 < item.letters.length && item.letters[cursor + 1].startTime <= now) cursor++;
    const letter = item.letters[cursor];
    const right = cols - letter.offset - letter.glyph.width;
    return Math.floor(Math.max(-letter.offset, Math.min(drift, target, right)));
}

export function drawLyrics(grid: Grid, plan: ReturnType<typeof planLyrics>, now: number, active: number) {
    const current = plan.byIndex.get(active);
    const focus = current ? sungLeft(current, now, grid.cols, plan.speed) : 0;
    // When all lanes are occupied the sung line takes precedence over overlapping previews.
    if (current) paint(current, focus);
    for (const item of plan.items) {
        if (item.index === active) continue;
        const left = now >= item.end
            ? Math.floor(item.exit - (now - item.end) * plan.speed)
            : Math.floor(grid.cols - (now - item.spawn) * plan.speed);
        if (left >= grid.cols || left + item.width < 0) continue;
        if (current && item.y === current.y && left < focus + current.width + 2 && left + item.width + 2 > focus) continue;
        paint(item, left);
    }

    function paint(item: Banner, left: number) {
        // Clear the narrow strip behind this banner before inking it.
        for (let row = item.y - 1; row < item.y + plan.height + 1; row++) {
            const start = row * grid.cols + Math.max(0, left - 1);
            const end = row * grid.cols + Math.min(grid.cols, left + item.width + 1);
            grid.data.fill(0, start * 4, end * 4);
        }
        for (const letter of item.letters) {
            const x = left + letter.offset;
            if (x >= grid.cols) break;
            if (x + letter.glyph.width < 0) continue;
            const light = item.index !== active ? 0.3 : letter.startTime <= now ? 1 : 0.5;
            for (const [dx, dy, block] of letter.glyph.pixels) grid.put(x + dx, item.y + dy, block, light);
        }
    }
}
