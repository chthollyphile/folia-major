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
// shows its own lyrics, or none. The misses are kept with what was searched (`inputs`: the shown title, artist and
// album, the length, the picked identity, and the file's signature), so a changed title or artist, a filled field or a
// changed file starts the count over without anyone clearing it. A hit, and every lyric or match choice of the user,
// clear it (localLyricsMatch.ts, localSongMatchSelectionService.ts, the panel's lyric import, "match all missing").
// A search begun before such a clear counts nothing after it (`clearEpochOf`). Model:
// test/formal/localLyricSearchStop.model.test.ts.

/** Misses in a row for the same inputs after which a song is not searched on its own. */
export const LOCAL_LYRIC_SEARCH_MISS_LIMIT = 2;

/** What a lyric search of a local song asks: the stored misses count only for the same. */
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

/** The stored misses as this build reads them: anything of another shape counts as none. */
const readMisses = (value: unknown): LocalSongLyricSearchMisses | undefined => {
    if (typeof value !== 'object' || value === null) return undefined;
    const { inputs, count } = value as Partial<LocalSongLyricSearchMisses>;
    return typeof inputs === 'string' && typeof count === 'number' && Number.isInteger(count) && count > 0
        ? { inputs, count }
        : undefined;
};

/** Misses in a row stored for these inputs (0 when the song was last searched for other ones, or never). */
export const lyricSearchMissesFor = (song: Pick<LocalSong, 'lyricSearchMisses'>, inputs: string): number => {
    const misses = readMisses(song.lyricSearchMisses);
    return misses?.inputs === inputs ? misses.count : 0;
};

/** Whether the song is no longer searched on its own for these inputs. */
export const isLyricSearchStoppedFor = (song: Pick<LocalSong, 'lyricSearchMisses'>, inputs: string): boolean => (
    lyricSearchMissesFor(song, inputs) >= LOCAL_LYRIC_SEARCH_MISS_LIMIT
);

/** Whether misses enough to stop are stored at all, for whatever inputs: a quick no before the inputs are worked out. */
export const hasStoppingLyricSearchMisses = (song: Pick<LocalSong, 'lyricSearchMisses'>): boolean => (
    (readMisses(song.lyricSearchMisses)?.count ?? 0) >= LOCAL_LYRIC_SEARCH_MISS_LIMIT
);

/** The misses after one more for `inputs`: counted on from those stored for the same inputs, else from one. */
export const nextLyricSearchMisses = (
    song: Pick<LocalSong, 'lyricSearchMisses'>,
    inputs: string,
): LocalSongLyricSearchMisses => ({ inputs, count: lyricSearchMissesFor(song, inputs) + 1 });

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
 * Counts one miss of a search for `inputs` begun at clear epoch `epoch`, on the latest record. Nothing is written when
 * a clear came since the search began, the song is gone, or it has an answer now (a match, a pure-music verdict or
 * mark, written meanwhile by its window or another play). Resolves to the misses stored, or undefined when nothing was
 * written. The views hear of it when the song has just stopped.
 */
export const recordLocalSongLyricSearchMiss = async (
    songId: string,
    inputs: string,
    epoch: number,
): Promise<LocalSongLyricSearchMisses | undefined> => {
    const stored = await appDatabase.transaction('rw', [appDatabase.local_music], async () => {
        if (clearEpochOf(songId) !== epoch) return undefined;
        const song = await appDatabase.local_music.get(songId);
        if (!song || song.matchedLyrics || song.matchedIsPureMusic || song.markedPureMusic) return undefined;
        const misses = nextLyricSearchMisses(song, inputs);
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
