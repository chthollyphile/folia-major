import type { LocalSong } from '../types';
import type { LocalSongLyricSearchMisses } from '../types/localLibrary';
import type { LocalSongLyricMatchContext } from '../utils/lyrics/localSongMatchContext';
import { appDatabase } from './appDatabase';
import { notifyLocalLyricSearchStopChanged } from './localMusicEvents';
import { sanitizeLocalSongForStorage } from './repositories/localSongRepository';

// src/services/localLyricSearchStop.ts
// The stop on a local song's automatic lyric search. A search that ended with nothing to take, every source that was
// asked having answered (autoMatchBestLyric's 'none'), counts one miss; a search that did not reach the sources (a
// failure, a timeout, a breaker, offline, none answering) counts nothing and clears nothing. After
// LOCAL_LYRIC_SEARCH_MISS_LIMIT misses in a row the song is no longer searched on its own (its play, its prematch): it
// shows its own lyrics, or none. A miss counted less than LOCAL_LYRIC_SEARCH_MISS_GAP_MS after the one before counts
// nothing either (and clears nothing): a fallback's cache answers again what it answered then, which is not a second
// answer.
// The misses are kept with what the search asked (LocalLyricSearchAsk): `inputs` (the shown title, artist and album,
// the length, the picked identity, the file's signature), the sources asked and whether "best lyric" was on. What is
// asked now counts on from them only while the inputs are the same and nothing more is asked: a changed title or file,
// a source that joins (one that leaves does not count), or "best lyric" turned on starts the count over without anyone
// clearing it. A record of an earlier build, without the sources, is not compared by them.
// A hit, and every explicit word of the user on the song's lyrics or match, clear it (localLyricsMatch.ts,
// localSongMatchSelectionService.ts, the panel's lyric import, the match window's search button, "best lyric", "match
// all missing"). A search begun before such a clear counts nothing after it (`clearEpochOf`). Model:
// test/formal/localLyricSearchStop.model.test.ts.

/** Misses in a row for the same search after which a song is not searched on its own. */
export const LOCAL_LYRIC_SEARCH_MISS_LIMIT = 2;

/** The least time between two misses that both count: 30 minutes. */
export const LOCAL_LYRIC_SEARCH_MISS_GAP_MS = 30 * 60 * 1000;

/** What one automatic lyric search of a local song asks. */
export interface LocalLyricSearchAsk {
    /** What is searched for (localLyricSearchInputs). */
    inputs: string;
    /** The sources it asks. */
    sources: readonly string[];
    /** Whether "best lyric" is on. */
    bestLyric: boolean;
}

/** What a lyric search of a local song searches for: the stored misses count only for the same. */
export const localLyricSearchInputs = (
    context: LocalSongLyricMatchContext,
    song: Pick<LocalSong, 'fileSignature'>,
): string => JSON.stringify([
    context.title,
    context.artist,
    context.album,
    context.durationMs,
    context.metadataCandidate ? [context.metadataCandidate.source, String(context.metadataCandidate.songId)] : null,
    song.fileSignature ?? null,
]);

/** The stored misses as this build reads them: anything of another shape counts as none, a part of another as left out. */
const readMisses = (value: unknown): LocalSongLyricSearchMisses | undefined => {
    if (typeof value !== 'object' || value === null) return undefined;
    const { inputs, count, sources, bestLyric, at } = value as Partial<LocalSongLyricSearchMisses>;
    if (typeof inputs !== 'string' || typeof count !== 'number' || !Number.isInteger(count) || count <= 0) return undefined;
    return {
        inputs,
        count,
        ...(Array.isArray(sources) && sources.every(source => typeof source === 'string') ? { sources } : {}),
        ...(typeof bestLyric === 'boolean' ? { bestLyric } : {}),
        ...(typeof at === 'number' && Number.isFinite(at) ? { at } : {}),
    };
};

// Whether `ask` asks more than the stored misses' search did: a source it did not ask, or "best lyric" turned on.
// What the stored record does not say (an earlier build's) is not compared.
const asksMore = ({ sources: asked, bestLyric }: LocalSongLyricSearchMisses, ask: LocalLyricSearchAsk): boolean => (
    (asked !== undefined && ask.sources.some(source => !asked.includes(source)))
    || (bestLyric === false && ask.bestLyric)
);

// The stored misses when `ask` counts on from them, else undefined.
const missesToCountOn = (song: Pick<LocalSong, 'lyricSearchMisses'>, ask: LocalLyricSearchAsk) => {
    const misses = readMisses(song.lyricSearchMisses);
    return misses && misses.inputs === ask.inputs && !asksMore(misses, ask) ? misses : undefined;
};

/** Misses in a row stored that `ask` counts on from (0 when the song was last searched otherwise, or never). */
export const lyricSearchMissesFor = (song: Pick<LocalSong, 'lyricSearchMisses'>, ask: LocalLyricSearchAsk): number => (
    missesToCountOn(song, ask)?.count ?? 0
);

/** Whether the song is no longer searched on its own for `ask`. */
export const isLyricSearchStoppedFor = (song: Pick<LocalSong, 'lyricSearchMisses'>, ask: LocalLyricSearchAsk): boolean => (
    lyricSearchMissesFor(song, ask) >= LOCAL_LYRIC_SEARCH_MISS_LIMIT
);

/** Whether misses enough to stop are stored at all, for whatever search: a quick no before the search is worked out. */
export const hasStoppingLyricSearchMisses = (song: Pick<LocalSong, 'lyricSearchMisses'>): boolean => (
    (readMisses(song.lyricSearchMisses)?.count ?? 0) >= LOCAL_LYRIC_SEARCH_MISS_LIMIT
);

/**
 * The misses after one more for `ask` at `now`: counted on from those stored for the same search, else from one.
 * Undefined when it does not count: the last counted miss of the same search was less than
 * LOCAL_LYRIC_SEARCH_MISS_GAP_MS before. One stamped later than now (the clock was turned back) holds nothing back:
 * the miss counts, stamped now.
 */
export const nextLyricSearchMisses = (
    song: Pick<LocalSong, 'lyricSearchMisses'>,
    ask: LocalLyricSearchAsk,
    now: number,
): LocalSongLyricSearchMisses | undefined => {
    const before = missesToCountOn(song, ask);
    if (before?.at !== undefined && now >= before.at && now - before.at < LOCAL_LYRIC_SEARCH_MISS_GAP_MS) return undefined;
    return { inputs: ask.inputs, count: (before?.count ?? 0) + 1, sources: [...ask.sources], bestLyric: ask.bestLyric, at: now };
};

/*
 * Clears so far, counted; the count at the latest that cleared each song, and at the latest of the whole library. A
 * search notes the count for its song when it begins (clearEpochOf) and counts its miss only while that is still the
 * count: a clear since is the user's word, and what was searched before it is not one of the misses after it. Kept in
 * memory only: a search does not outlive the session.
 */
let clearCount = 0;
let lastClearOfAll = 0;
const lastClearOf = new Map<string, number>();

/** The count of the latest clear that reached this song. */
export const clearEpochOf = (songId: string): number => Math.max(lastClearOfAll, lastClearOf.get(songId) ?? 0);

const noteClear = (songIds: readonly string[] | 'all') => {
    clearCount += 1;
    if (songIds === 'all') lastClearOfAll = clearCount;
    else songIds.forEach(songId => lastClearOf.set(songId, clearCount));
};

/**
 * Counts one miss of a search that asked `ask`, begun at clear epoch `epoch`, on the latest record. Nothing is written
 * when a clear came since the search began, the song is gone, it has an answer now (a match, a pure-music verdict or
 * mark, written meanwhile by its window or another play), or the last miss of the same search was counted too short a
 * while ago (nextLyricSearchMisses). Resolves to the misses stored, or undefined when nothing was written. The views
 * hear of it when the song has just stopped.
 */
export const recordLocalSongLyricSearchMiss = async (
    songId: string,
    ask: LocalLyricSearchAsk,
    epoch: number,
): Promise<LocalSongLyricSearchMisses | undefined> => {
    const stored = await appDatabase.transaction('rw', [appDatabase.local_music], async () => {
        if (clearEpochOf(songId) !== epoch) return undefined;
        const song = await appDatabase.local_music.get(songId);
        if (!song || song.matchedLyrics || song.matchedIsPureMusic || song.markedPureMusic) return undefined;
        const misses = nextLyricSearchMisses(song, ask, Date.now());
        if (!misses) return undefined;
        await appDatabase.local_music.put(sanitizeLocalSongForStorage({ ...song, lyricSearchMisses: misses }));
        return misses;
    });
    if (stored?.count === LOCAL_LYRIC_SEARCH_MISS_LIMIT) notifyLocalLyricSearchStopChanged([songId]);
    return stored;
};

/**
 * Forgets the misses of these songs ('all': the whole library), so that each is searched on its own again and counts
 * from none; a search under way for one of them counts nothing. Resolves to the songs that had misses stored; the
 * views hear of those.
 */
export const forgetLocalSongLyricSearchMisses = async (songIds: readonly string[] | 'all'): Promise<string[]> => {
    noteClear(songIds);
    const cleared = await appDatabase.transaction('rw', [appDatabase.local_music], async () => {
        const songs = songIds === 'all'
            ? await appDatabase.local_music.filter(song => song.lyricSearchMisses !== undefined).toArray()
            : (await appDatabase.local_music.bulkGet([...new Set(songIds)]))
                .filter((song): song is LocalSong => song?.lyricSearchMisses !== undefined);
        if (songs.length === 0) return [];
        await appDatabase.local_music.bulkPut(songs.map(song => {
            const { lyricSearchMisses: _forgotten, ...rest } = song;
            return sanitizeLocalSongForStorage(rest);
        }));
        return songs.map(song => song.id);
    });
    if (cleared.length > 0) notifyLocalLyricSearchStopChanged(cleared);
    return cleared;
};

/**
 * The epoch-only half of a clear, for a write that drops the field itself (a lyric or match choice): a search under
 * way for these songs counts nothing once it ends.
 */
export const noteLocalSongLyricSearchCleared = (songIds: readonly string[]): void => {
    noteClear(songIds);
};

/**
 * Sets the stored misses of `records` (read from the library) on the copies of the same songs in `songs`, in place and
 * nothing else of them: a copy held in memory and written back whole later does not bring back misses that were let go.
 */
export const applyStoredLyricSearchMisses = (songs: readonly LocalSong[], records: readonly LocalSong[]): void => {
    const byId = new Map(records.map(record => [record.id, record]));
    songs.forEach((song) => {
        const record = byId.get(song.id);
        if (!record) return;
        if (record.lyricSearchMisses === undefined) delete song.lyricSearchMisses;
        else song.lyricSearchMisses = record.lyricSearchMisses;
    });
};
