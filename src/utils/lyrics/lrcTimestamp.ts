// src/utils/lyrics/lrcTimestamp.ts
// The LRC line time stamp, written in one place. It imports nothing, so a worker can use it.

/**
 * `[mm:ss.xx]` for a time in milliseconds. A negative time is written as zero, the hundredths
 * are cut and not rounded, and minutes past 99 take three digits.
 */
export const formatLrcTimestamp = (timestampMs: number): string => {
    const totalMs = Math.max(0, Math.floor(timestampMs));
    const minutes = Math.floor(totalMs / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);
    const centiseconds = Math.floor((totalMs % 1000) / 10);
    return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}]`;
};

// Only the run of tags at the start of a line is its time (several when a line repeats). A clock
// later in the text must not become a word timestamp.
const LINE_HEAD_TAGS = /^[ \t]*(?:(?:\[\[\d{2,3}:\d{2}(?:[.:]\d{2,3})?\]\]|\[\d{2,3}:\d{2}(?:[.:]\d{2,3})?\])(?!\]))+/gm;
const HEAD_TAG = /\[\[?(\d{2,3}:\d{2})([.:]\d{2,3})?\]\]?/g;

export const normalizeLrcLineHeads = (text: string): string => text.replace(
    LINE_HEAD_TAGS,
    (head) => head.trim().replace(HEAD_TAG, (_tag, clock: string, fraction?: string) => `[${clock}${fraction ?? '.00'}]`)
);
