// Convert vocal levels and positive flux to an envelope without loading the stem analyser or its cache.

/** beat_this' frame rate (BEAT_THIS_FPS), spelled out: read at load, where a test may stand in for beatThis.ts. */
export const VOCAL_FPS = 50;

export interface VocalEnvelope {
    fps: number;
    /** Level per frame, dB. */
    db: Float32Array;
    /** The track's loud singing, dB: the 97th percentile of `db`. */
    top: number;
    /** Frames where a sung syllable starts, ascending. */
    onsets: Uint32Array;
    /** The first frame read: before it the stem was not separated. Missing for the whole track. */
    from?: number;
}

const TOP_SHARE = 0.97;
/** Below `top` minus this it is not singing: no onset there (the prototype's floor). */
const SINGING_DB = 28;
/** A peak is the highest of PEAK_REACH frames either side... */
const PEAK_REACH = 3;
/** ...above the mean from AVERAGE_BEFORE frames before to PEAK_REACH after, by ONSET_DELTA flux deviations. */
const AVERAGE_BEFORE = 10;
const ONSET_DELTA = 0.7;
/** The level falling by more than this across a frame's neighbours: a release, not an onset. */
const FALLING_DB = 3;
/** Onsets at least this many frames apart (60 ms). */
const ONSET_GAP = 3;

/** The value at `share` of the sorted values. */
const quantile = (values: Float32Array, share: number): number => {
    if (!values.length) return -120;
    const sorted = values.slice().sort();
    return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
};

/**
 * Onset frames: a flux peak (the highest within PEAK_REACH either side), clear of the local mean by
 * ONSET_DELTA of the flux's deviation, while singing (`db` over `top` - SINGING_DB), ONSET_GAP apart.
 */
export const pickVocalOnsets = (flux: Float32Array, db: Float32Array, top: number, from = 0): Uint32Array => {
    const n = Math.min(flux.length, db.length);
    // Part way, the flux of the frame at `from` is the step from silence: its spread is read after it.
    const first = from > 0 ? from + 1 : 0;
    const count = Math.max(1, n - first);
    let mean = 0;
    for (let at = first; at < n; at += 1) mean += flux[at];
    mean /= count;
    let variance = 0;
    for (let at = first; at < n; at += 1) variance += (flux[at] - mean) ** 2;
    const delta = ONSET_DELTA * Math.sqrt(variance / count);
    const onsets: number[] = [];
    let last = -Infinity;
    for (let frame = from > 0 ? first + AVERAGE_BEFORE : PEAK_REACH; frame < n - PEAK_REACH; frame += 1) {
        if (db[frame] <= top - SINGING_DB || frame - last < ONSET_GAP) continue;
        // A note let go splatters across the spectrum as it falls: an onset is where the level holds or rises.
        if (db[frame + 1] < db[frame - 1] - FALLING_DB) continue;
        let peak = true;
        for (let at = frame - PEAK_REACH; at <= frame + PEAK_REACH && peak; at += 1) peak = flux[at] <= flux[frame];
        if (!peak) continue;
        let local = 0;
        const from = Math.max(0, frame - AVERAGE_BEFORE);
        for (let at = from; at <= frame + PEAK_REACH; at += 1) local += flux[at];
        if (flux[frame] < local / (frame + PEAK_REACH + 1 - from) + delta) continue;
        onsets.push(frame);
        last = frame;
    }
    return Uint32Array.from(onsets);
};

/**
 * The envelope of a stem's level `db` and flux per frame, read from frame `from` on (0: the whole
 * track; see vocalEnvelope.ts): `db` before it is set to silence.
 */
export const vocalEnvelopeOfFeatures = (db: Float32Array, flux: Float32Array, from: number): VocalEnvelope => {
    if (from > 0) db.fill(-120, 0, from);
    const top = quantile(db.subarray(from), TOP_SHARE);
    const onsets = pickVocalOnsets(flux, db, top, from);
    return from > 0 ? { fps: VOCAL_FPS, db, top, onsets, from } : { fps: VOCAL_FPS, db, top, onsets };
};
