import type { SongResult } from '../types';

// src/services/lyricPrematch.ts
// Lyric matches made ahead of time for the next library song (local, Navidrome), kept in memory only: nothing is
// written until the song plays. Each is keyed by the song (its playback key) and the inputs it was made for (a
// fingerprint: the title, artist, album, length and the lyric settings the match read), so a song whose tags or
// settings changed since is matched again. The play takes the match (`take`): one made for the same inputs, fresh and
// not failed, is used as it is, or waited for while it is still under way, so the prematch and the play send one
// request between them; otherwise the play runs its own, and a prematch asked for the song meanwhile joins that one.
// Only what the song's own rules call an answer is handed to the play (`isHit`, given with each prematch): a hit, and
// for a local song also a search that found nothing with every source answering (localLyricsMatch.ts, which counts
// that miss at the play). Anything else (nothing found with a source out of reach for a moment) is not: the play asks
// again as it would have without it.
// A match is let go when its song is no longer next or playing (`retain`, at every prefetch pass), when it fails or
// finds nothing, or after LYRIC_PREMATCH_TTL_MS. The rules of each kind of song live with its own match (localLyricsMatch.ts, and for
// Navidrome components/app/playback/start/navidromeLyricMatch.ts, which a service may not import: it hands its
// prematch in here with setNavidromeLyricPrematcher). Model: test/formal/lyricPrematch.model.test.ts.

/**
 * How long a match made ahead of time is used. Longer than a long track, during which the next one waits its turn;
 * short enough that a match a source has since corrected is not kept for a session.
 */
export const LYRIC_PREMATCH_TTL_MS = 30 * 60_000;

/** One match in memory, as `view` shows it. */
export interface LyricPrematchEntryView {
    songKey: string;
    fingerprint: string;
    state: 'pending' | 'fulfilled' | 'rejected';
    /** A play is waiting for it: no prefetch pass lets it go, and it leaves memory once it ends. */
    taken: boolean;
    stale: boolean;
}

export interface LyricPrematchStore {
    /**
     * A match ahead of time; nothing new is asked when one for these inputs is under way or fresh, or a play holds the
     * song. `isHit` says whether what it found may be handed to the play (anything, unless given); what may not is let go.
     */
    start: <T>(songKey: string, fingerprint: string, run: () => Promise<T>, isHit?: (found: T) => boolean) => void;
    /** The play's match: the one made ahead of time for these inputs, else `run`'s. A failure of `run` is the play's. */
    take: <T>(songKey: string, fingerprint: string, run: () => Promise<T>) => Promise<T>;
    /** Lets go of every match made ahead of time but for these songs (the one playing and the next). */
    retain: (songKeys: Iterable<string>) => void;
    clear: () => void;
    view: () => LyricPrematchEntryView[];
}

interface Entry {
    fingerprint: string;
    startedAt: number;
    promise: Promise<unknown>;
    /** 'rejected' also for a match ahead of time that found nothing the play may take. */
    state: 'pending' | 'fulfilled' | 'rejected';
    taken: boolean;
    /** Begun by a play (its own match): whatever it finds is the play's answer. */
    byPlay: boolean;
    isHit: (found: unknown) => boolean;
}

const anything = () => true;

export const createLyricPrematchStore = (deps: { now: () => number; ttlMs?: number }): LyricPrematchStore => {
    const ttlMs = deps.ttlMs ?? LYRIC_PREMATCH_TTL_MS;
    const entries = new Map<string, Entry>();

    // A match under way is never stale: waiting for it costs less than asking again.
    const isStale = (entry: Entry) => entry.state === 'fulfilled' && deps.now() - entry.startedAt >= ttlMs;
    const usable = (entry: Entry | undefined, fingerprint: string): entry is Entry => (
        entry !== undefined && entry.fingerprint === fingerprint && entry.state !== 'rejected' && !isStale(entry)
    );

    const begin = (
        songKey: string,
        fingerprint: string,
        run: () => Promise<unknown>,
        byPlay: boolean,
        isHit: (found: unknown) => boolean = anything,
    ): Entry => {
        let promise: Promise<unknown>;
        try {
            promise = run();
        } catch (error) {
            promise = Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        const entry: Entry = { fingerprint, startedAt: deps.now(), promise, state: 'pending', taken: byPlay, byPlay, isHit };
        entries.set(songKey, entry);
        promise.then(
            (found) => {
                if (!entry.isHit(found)) {
                    entry.state = 'rejected';
                    if (entries.get(songKey) === entry) entries.delete(songKey);
                    return;
                }
                entry.state = 'fulfilled';
                // A play's match leaves memory once it ends: it has been used.
                if (entry.taken && entries.get(songKey) === entry) entries.delete(songKey);
            },
            () => {
                entry.state = 'rejected';
                if (entries.get(songKey) === entry) entries.delete(songKey);
            },
        );
        return entry;
    };

    return {
        start: (songKey, fingerprint, run, isHit) => {
            const existing = entries.get(songKey);
            // The song is playing and being matched for it: whatever its inputs, nothing is asked beside that.
            if (existing?.taken) return;
            if (usable(existing, fingerprint)) return;
            begin(songKey, fingerprint, run, false, isHit as ((found: unknown) => boolean) | undefined);
        },
        take: async <T>(songKey: string, fingerprint: string, run: () => Promise<T>): Promise<T> => {
            const join = (entry: Entry): Promise<unknown> => {
                entry.taken = true;
                if (entry.state === 'fulfilled' && entries.get(songKey) === entry) entries.delete(songKey);
                return entry.promise;
            };
            const existing = entries.get(songKey);
            if (usable(existing, fingerprint)) {
                try {
                    const found = await join(existing);
                    // A prematch's answer (its isHit); another play's own match takes whatever it found (begin: a
                    // play's isHit is `anything`), so it is this play's answer too.
                    if (existing.isHit(found)) return found as T;
                    // It found nothing: the play asks on its own, as it would have without it.
                } catch {
                    // It failed: the play asks on its own, as it would have without it.
                }
                // Unless another play of the song has begun asking meanwhile: one request serves both.
                const again = entries.get(songKey);
                if (usable(again, fingerprint) && again.byPlay) return await join(again) as T;
            }
            return await begin(songKey, fingerprint, run, true).promise as T;
        },
        retain: (songKeys) => {
            const kept = new Set(songKeys);
            entries.forEach((entry, songKey) => {
                if (!entry.taken && !kept.has(songKey)) entries.delete(songKey);
            });
        },
        clear: () => entries.clear(),
        view: () => [...entries].map(([songKey, entry]) => ({
            songKey,
            fingerprint: entry.fingerprint,
            state: entry.state,
            taken: entry.taken,
            stale: isStale(entry),
        })),
    };
};

const store = createLyricPrematchStore({ now: () => Date.now() });

export const startLyricPrematch = store.start;
export const takeLyricMatch = store.take;
export const retainLyricPrematches = store.retain;
export const clearLyricPrematches = store.clear;
export const lyricPrematchView = store.view;

let navidromePrematcher: ((song: SongResult) => void) | null = null;

/** Installed by the Navidrome lyric match (see the file header); returns the function that takes it out again. */
export const setNavidromeLyricPrematcher = (prematcher: (song: SongResult) => void): (() => void) => {
    navidromePrematcher = prematcher;
    return () => {
        if (navidromePrematcher === prematcher) navidromePrematcher = null;
    };
};

/** Matches a Navidrome song's lyrics ahead of time, when the Navidrome lyric match has installed itself. */
export const requestNavidromeLyricPrematch = (song: SongResult): void => {
    navidromePrematcher?.(song);
};
