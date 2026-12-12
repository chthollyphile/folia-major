// packages/lyric-fallback/src/kugou/md5.ts
// MD5 of a text's UTF-8 bytes, as hex: the signed search's signature and its `mid` are MD5s (requests.ts). Web Crypto
// has no MD5, and the package takes nothing from outside itself but the kit (D308), so it carries its own (RFC 1321).

const SHIFTS = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const CONSTANTS = Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32) >>> 0);

/** The MD5 of `text` (its UTF-8 bytes), as 32 lower-case hex digits. */
export const md5 = (text: string): string => {
    const bytes = new TextEncoder().encode(text);
    // The message, a 1 bit, zeros to 56 bytes of a 64-byte block, and its length in bits (little-endian, 64 bits).
    const blocks = Math.ceil((bytes.length + 9) / 64);
    const padded = new Uint8Array(blocks * 64);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, (bytes.length * 8) >>> 0, true);
    view.setUint32(padded.length - 4, Math.floor(bytes.length / 0x20000000), true);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;
    const words = new Uint32Array(16);
    for (let block = 0; block < blocks; block += 1) {
        for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(block * 64 + index * 4, true);
        let a = a0;
        let b = b0;
        let c = c0;
        let d = d0;
        for (let step = 0; step < 64; step += 1) {
            let f: number;
            let word: number;
            if (step < 16) {
                f = (b & c) | (~b & d);
                word = step;
            } else if (step < 32) {
                f = (d & b) | (~d & c);
                word = (5 * step + 1) % 16;
            } else if (step < 48) {
                f = b ^ c ^ d;
                word = (3 * step + 5) % 16;
            } else {
                f = c ^ (b | ~d);
                word = (7 * step) % 16;
            }
            const sum = (a + f + CONSTANTS[step] + words[word]) >>> 0;
            a = d;
            d = c;
            c = b;
            b = (b + ((sum << SHIFTS[step]) | (sum >>> (32 - SHIFTS[step])))) >>> 0;
        }
        a0 = (a0 + a) >>> 0;
        b0 = (b0 + b) >>> 0;
        c0 = (c0 + c) >>> 0;
        d0 = (d0 + d) >>> 0;
    }

    const digest = new DataView(new ArrayBuffer(16));
    [a0, b0, c0, d0].forEach((value, index) => digest.setUint32(index * 4, value, true));
    let hex = '';
    for (let index = 0; index < 16; index += 1) hex += digest.getUint8(index).toString(16).padStart(2, '0');
    return hex;
};
