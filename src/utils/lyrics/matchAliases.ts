import type { SongResult } from '../../types';
import type { LyricSourceAccess } from './lyricSources';
import type { MatchAliases, MatchScoreDetails } from './matchScore';

// src/utils/lyrics/matchAliases.ts
// The other names a source lists for the artists of its candidates (LyricSourceAccess.artistAliases, a source's
// lyrics@1.getArtistAliases), asked for the lyric match and the metadata match (both automatic and in the match
// windows). Asked only for the few candidates whose title and length match the song while the artist does not
// (isNearAliasCandidate), in one call; kept a while per source and artist id. Asking is never in the way of a match:
// a source without the member is not asked, and one that fails, times out or is not reached gives no aliases, without
// an error or a log; the match then scores names as written, as it did before. Only the caller's cancel is passed on.

/** How many of an artist's other names are read (matchScore.ts), and kept of a source's answer (sourceAdapter/lyrics.ts). */
export const ARTIST_ALIASES_READ_PER_ARTIST = 8;
/** How many candidates of one search the aliases are asked for at most. */
export const ARTIST_ALIAS_CANDIDATES = 10;
/** How long the aliases are waited for: a search's own wait in the lyric match (PROVIDER_SEARCH_TIMEOUT_MS). */
export const ARTIST_ALIAS_TIMEOUT_MS = 3500;
/** How many artists' answers are kept, the least recently used dropped first. */
export const ARTIST_ALIAS_CACHE_LIMIT = 2000;
/** How long an artist's aliases are kept: a record's other names hardly change. */
export const ARTIST_ALIASES_KEPT_MS = 24 * 60 * 60 * 1000;
/** How long "this artist has none" is kept: shorter, as a record may gain them, and it costs one request to ask again. */
export const ARTIST_NO_ALIASES_KEPT_MS = 60 * 60 * 1000;

interface KeptAliases {
    aliases: readonly string[];
    until: number;
}

// Keyed by source and artist id; a Map keeps the order of insertion, and an entry read is moved to the end, so the
// first entry is always the least recently used.
const kept = new Map<string, KeptAliases>();
// What is being asked now, by the same key: a second match of the same artist waits for that answer.
const asking = new Map<string, Promise<readonly string[] | null>>();

const keyOf = (source: string, artistId: string) => `${source}\u0000${artistId}`;

const readKept = (key: string, now: number): readonly string[] | undefined => {
    const entry = kept.get(key);
    if (!entry) return undefined;
    kept.delete(key);
    if (entry.until <= now) return undefined;
    kept.set(key, entry);
    return entry.aliases;
};

const keep = (key: string, aliases: readonly string[], now: number) => {
    kept.delete(key);
    kept.set(key, { aliases, until: now + (aliases.length > 0 ? ARTIST_ALIASES_KEPT_MS : ARTIST_NO_ALIASES_KEPT_MS) });
    while (kept.size > ARTIST_ALIAS_CACHE_LIMIT) {
        const oldest = kept.keys().next().value;
        if (oldest === undefined) break;
        kept.delete(oldest);
    }
};

/** Forgets every kept answer (tests). */
export const resetArtistAliasCache = () => {
    kept.clear();
    asking.clear();
};

/** How many artists' answers are kept now (tests). */
export const keptArtistAliasCount = () => kept.size;

/**
 * Whether `details` is a candidate the aliases could still make the song: its title (as written, or as its brackets
 * give it) and its length match, both lengths known, while its artist does not. Nothing else is asked for.
 */
export const isNearAliasCandidate = (details: Pick<MatchScoreDetails, 'durationMatched' | 'titleMatched' | 'artistMatched'>): boolean => (
    details.durationMatched === true && details.titleMatched && !details.artistMatched
);

const idText = (id: unknown): string => (typeof id === 'string' || typeof id === 'number' ? String(id) : '');

const artistIdsOf = (song: SongResult): string[] => (Array.isArray(song.artists) ? song.artists : [])
    .map(artist => idText((artist as { id?: unknown } | null)?.id))
    .filter(Boolean);

const cancelled = () => {
    const error = new Error('Matching was cancelled');
    error.name = 'AbortError';
    return error;
};

// `request` settled, or null once `timeoutMs` passed or it failed; rejects only when `signal` is aborted.
const settleQuietly = <T>(request: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T | null> => (
    new Promise<T | null>((resolve, reject) => {
        if (signal?.aborted) {
            reject(cancelled());
            return;
        }
        const finish = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        };
        const abort = () => {
            finish();
            reject(cancelled());
        };
        const timer = setTimeout(() => {
            finish();
            resolve(null);
        }, timeoutMs);
        signal?.addEventListener('abort', abort, { once: true });
        request.then(
            value => {
                finish();
                resolve(value);
            },
            () => {
                finish();
                resolve(null);
            },
        );
    })
);

/**
 * The other names `access` lists for the artists of `songs` (the first ARTIST_ALIAS_CANDIDATES of them), from what is
 * kept and, for the rest, from one call. Undefined when the source has no such member or nothing is known: the match
 * then goes as it would without aliases. Rejects only with an AbortError, when `signal` is aborted.
 */
export async function getMatchArtistAliases(
    source: string,
    access: Pick<LyricSourceAccess, 'artistAliases'>,
    songs: readonly SongResult[],
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<MatchAliases | undefined> {
    const ask = access.artistAliases;
    if (!ask || songs.length === 0) return undefined;
    const candidates = songs.slice(0, ARTIST_ALIAS_CANDIDATES);
    const now = Date.now();
    const known = new Map<string, readonly string[]>();
    const waiting = new Map<string, Promise<readonly string[] | null>>();
    const missing = new Set<string>();
    // The entries of `asking` this match wrote: the only ones it may take back. A call it joined is another match's.
    const started = new Map<string, Promise<readonly string[] | null>>();
    for (const id of new Set(candidates.flatMap(artistIdsOf))) {
        const key = keyOf(source, id);
        const answer = readKept(key, now);
        const pending = asking.get(key);
        if (answer !== undefined) known.set(id, answer);
        else if (pending) waiting.set(id, pending);
        else missing.add(id);
    }

    if (missing.size > 0) {
        const asked = candidates.filter(song => artistIdsOf(song).some(id => missing.has(id)));
        // The call, started once, for every artist missing; each artist's answer read out of it when it comes.
        const call = (async () => {
            try {
                return await ask(asked);
            } catch {
                return null;
            }
        })();
        for (const id of missing) {
            const key = keyOf(source, id);
            const answer = call.then((aliases) => {
                if (aliases === null) return null;
                const listed = Object.prototype.hasOwnProperty.call(aliases, id) && Array.isArray(aliases[id]) ? aliases[id] : [];
                keep(key, listed, Date.now());
                return listed;
            }).finally(() => {
                if (asking.get(key) === answer) asking.delete(key);
            });
            asking.set(key, answer);
            started.set(key, answer);
            waiting.set(id, answer);
        }
    }

    if (waiting.size > 0) {
        const entries = [...waiting];
        let answers: Array<readonly string[] | null> | null = null;
        try {
            answers = await settleQuietly(Promise.all(entries.map(([, answer]) => answer)), options.timeoutMs ?? ARTIST_ALIAS_TIMEOUT_MS, options.signal);
        } finally {
            // Not answered in time (or cancelled): the next match asks again rather than wait on a call this one started
            // and that may never settle. A call it joined stays: the match that started it is still waiting on it. An
            // answer that still comes is kept.
            if (answers === null) {
                for (const [key, answer] of started) {
                    if (asking.get(key) === answer) asking.delete(key);
                }
            }
        }
        answers?.forEach((answer, index) => {
            if (answer !== null) known.set(entries[index][0], answer);
        });
    }

    const artists = new Map([...known].filter(([, aliases]) => aliases.length > 0));
    return artists.size > 0 ? { artists } : undefined;
}
