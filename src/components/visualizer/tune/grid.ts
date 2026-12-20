// RGBA8 cell texture. Printable ASCII uses its code point, block elements use the top three codes.
export class Grid {
    readonly data: Uint8Array;
    readonly floor: number;
    readonly horizon: number;

    constructor(readonly cols: number, readonly rows: number) {
        this.data = new Uint8Array(cols * rows * 4);
        this.floor = Math.floor(rows * 0.74);
        this.horizon = Math.floor(rows * 0.56);
    }

    put(x: number, y: number, char: string, light: number, accent = 0) {
        if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) return;
        const i = (y * this.cols + x) * 4;
        this.data[i] = char.charCodeAt(0);
        this.data[i + 1] = Math.min(255, Math.max(0, light * 255));
        this.data[i + 2] = accent * 255;
        this.data[i + 3] = 255;
    }

    art(x: number, bottom: number, lines: string[], light = 0.65) {
        lines.forEach((line, row) => {
            for (let i = 0; i < line.length; i++) this.put(x + i, bottom + row + 1 - lines.length, line[i], light);
        });
    }

    wipe(previous: Grid, progress: number) {
        for (let y = 0; y < this.rows; y++) {
            for (let x = 0; x < this.cols; x++) {
                if (noise(Math.floor(x / 3), y) * 0.35 + y / this.rows * 0.65 < progress) continue;
                const i = (y * this.cols + x) * 4;
                this.data[i] = previous.data[i];
                this.data[i + 1] = previous.data[i + 1];
                this.data[i + 2] = previous.data[i + 2];
                this.data[i + 3] = previous.data[i + 3];
            }
        }
    }
}

// Integer spatial noise stays anchored to the landscape during camera pans.
export function noise(x: number, y: number) {
    let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function terrain(x: number, seed: number) {
    const i = Math.floor(x);
    const f = x - i;
    const a = noise(i, seed);
    return a + (noise(i + 1, seed) - a) * f * f * (3 - 2 * f);
}
