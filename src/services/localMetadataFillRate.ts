// src/services/localMetadataFillRate.ts
// How fast the background metadata fill gets through songs: songs per minute over the last FILL_RATE_WINDOW_MS (a
// sliding window, so the figure follows a slowdown), or nothing while the run is too young or has finished too few
// songs for a figure to mean anything. Keeps only the finish times inside the window.

/** The span the rate is averaged over. */
export const FILL_RATE_WINDOW_MS = 60_000;
/** A run younger than this has no rate yet: the first songs all finish together, which says nothing of the pace. */
export const FILL_RATE_MIN_SPAN_MS = 10_000;
/** Nor does a run that has finished fewer songs than this. */
export const FILL_RATE_MIN_SAMPLES = 3;

export interface FillRateMeter {
    /** A new run begins at `now`: what came before no longer counts. */
    start: (now: number) => void;
    /** A song finished at `now`. */
    record: (now: number) => void;
    /** Songs per minute over the last window (or the run so far, when shorter); null while there is too little to say. */
    perMinute: (now: number) => number | null;
}

export const createFillRateMeter = (): FillRateMeter => {
    let startedAt: number | null = null;
    let finishedInRun = 0;
    /** Finish times inside the window, oldest first. */
    let recent: number[] = [];

    const forgetBefore = (now: number) => {
        const cutoff = now - FILL_RATE_WINDOW_MS;
        let stale = 0;
        while (stale < recent.length && recent[stale] <= cutoff) stale += 1;
        if (stale > 0) recent = recent.slice(stale);
    };

    return {
        start: (now) => {
            startedAt = now;
            finishedInRun = 0;
            recent = [];
        },
        record: (now) => {
            startedAt ??= now;
            finishedInRun += 1;
            recent.push(now);
            forgetBefore(now);
        },
        perMinute: (now) => {
            if (startedAt === null) return null;
            const span = Math.min(FILL_RATE_WINDOW_MS, now - startedAt);
            if (span < FILL_RATE_MIN_SPAN_MS || finishedInRun < FILL_RATE_MIN_SAMPLES) return null;
            forgetBefore(now);
            return recent.length * 60_000 / span;
        },
    };
};
