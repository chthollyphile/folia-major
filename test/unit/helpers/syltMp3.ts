// test/unit/helpers/syltMp3.ts
// Builds a tiny MP3 whose ID3v2.3 tag holds one SYLT frame, for tests of embedded synced lyrics.

export interface SyltEntry {
    timestamp: number;
    text: string;
}

/** ID3 SYLT time stamp formats; the standard does not define 0. */
export const SYLT_FORMAT_UNSET = 0;
export const SYLT_MPEG_FRAMES = 1;
export const SYLT_MILLISECONDS = 2;

/** Word-timed SYLT entries: a line break ends each line. */
export const WORD_SYNCED_SYLT: SyltEntry[] = [
    { timestamp: 1000, text: 'Hello ' },
    { timestamp: 1400, text: 'there\n' },
    { timestamp: 3000, text: 'How ' },
    { timestamp: 3300, text: 'are ' },
    { timestamp: 3600, text: 'you\n' },
];

const latin1 = (text: string) => Uint8Array.from(text, char => char.charCodeAt(0) & 0xff);

const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
    const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        bytes.set(part, offset);
        offset += part.length;
    }
    return bytes;
};

const u32be = (value: number) => {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value);
    return bytes;
};

const syncSafe = (value: number) => new Uint8Array([(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f]);

/** Three silent MPEG-1 Layer III frames, 128 kbit/s at 44.1 kHz (417 bytes each). */
const mpegFrames = () => {
    const frame = new Uint8Array(417);
    frame.set([0xff, 0xfb, 0x90, 0x00]);
    return concat(frame, frame, frame);
};

/** An MP3 with a SYLT frame (ISO-8859-1 text, English) holding `entries`. */
export const buildSyltMp3 = (entries: SyltEntry[], timeStampFormat = SYLT_MILLISECONDS): Uint8Array<ArrayBuffer> => {
    const body = concat(
        // Encoding ISO-8859-1, language, time stamp format, content type 1 (lyrics), empty descriptor.
        new Uint8Array([0]), latin1('eng'), new Uint8Array([timeStampFormat, 1, 0]),
        ...entries.flatMap(entry => [latin1(entry.text), new Uint8Array([0]), u32be(entry.timestamp)]),
    );
    const frame = concat(latin1('SYLT'), u32be(body.length), new Uint8Array(2), body);
    const tag = concat(latin1('ID3'), new Uint8Array([3, 0, 0]), syncSafe(frame.length), frame);
    return concat(tag, mpegFrames());
};
