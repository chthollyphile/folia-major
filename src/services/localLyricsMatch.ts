import type { LocalSong, LyricData, LyricProviderSource } from '../types';
import { autoMatchBestLyric, type AutoMatchBestLyricResult, type AutoMatchOutcome } from '../utils/lyrics/autoMatchBestLyric';
import type { LyricSourceFallbackPriority } from '../utils/lyrics/lyricSources';
import {
    buildLocalSongLyricMatchContext,
    shouldRefreshLocalSongLyricsFromMetadata,
    shouldRunLocalSongAutomaticMatch,
} from '../utils/lyrics/localSongMatchContext';
import { buildLyricSearchQuery } from '../utils/lyrics/searchQuery';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { useLocalLibrarySettingsStore } from '../stores/useLocalLibrarySettingsStore';
import { getLocalLibraryCatalogSnapshot } from './localLibraryEntityRepository';
import { resolveLocalSongMetadata } from './playbackAdapters';
import { participants } from './onlineMusic/crossSource';
import { patchLocalSongLyricMatch } from './localLibraryFieldPlanWrites';
import { getLocalSong } from './db';
import { startLyricPrematch, takeLyricMatch } from './lyricPrematch';
import {
    clearEpochOf,
    hasStoppingLyricSearchMisses,
    isLyricSearchStoppedFor,
    LOCAL_LYRIC_SEARCH_MISS_LIMIT,
    localLyricSearchInputs,
    recordLocalSongLyricSearchMiss,
} from './localLyricSearchStop';

// src/services/localLyricsMatch.ts
// The automatic lyric match of a local song when it plays. It looks lyrics up by the song's shown metadata and writes
// the lyric fields only: title, artist, album and cover stay as they are (the metadata fill is
// services/localMetadataFill.ts). A match is taken only from autoMatchBestLyric's scoring; no lyric found is no lyric.
// The next song's match is made ahead of time by the same rules and kept in memory (lyricPrematch.ts) until it plays.
// A song whose searches found nothing LOCAL_LYRIC_SEARCH_MISS_LIMIT times in a row, every source answering, is not
// searched again on its own (localLyricSearchStop.ts): only its play counts a miss, once for each search.

const hasOwnLyrics = (song: LocalSong): boolean => Boolean(
    (song.hasLocalLyrics && song.localLyricsContent)
    || (song.hasEmbeddedLyrics && song.embeddedLyricsContent),
);

/**
 * Whether playing this song matches its lyrics: the lyric switch on, not marked instrumental, no lyrics of the file's
 * own unless online ones are preferred, nothing matched before (or a legacy match to refresh once), and not kept from
 * automatic matching.
 */
export const localSongNeedsLyricMatch = (song: LocalSong): boolean => {
    const onlineFirst = useLyricSettingsStore.getState().localLyricsPriority === 'online';
    const needsLyricsMatch = (
        (onlineFirst || (!song.hasLocalLyrics && !song.hasEmbeddedLyrics))
        && (!song.matchedLyrics && !song.matchedIsPureMusic
            || shouldRefreshLocalSongLyricsFromMetadata(song))
    );
    return !song.markedPureMusic
        && useLocalLibrarySettingsStore.getState().autoMatchLyrics
        && needsLyricsMatch
        && shouldRunLocalSongAutomaticMatch(song);
};

/** One search of a song's lyrics, as its prematch hands it to its play. */
interface LocalLyricSearch {
    result: AutoMatchBestLyricResult;
    /** How it ended (autoMatchBestLyric's AutoMatchOutcome); 'unreached' when it was not told. */
    outcome: AutoMatchOutcome;
    /** The song's clear epoch when the search began (localLyricSearchStop.clearEpochOf). */
    epoch: number;
}

interface PreparedLocalLyricMatch {
    /** What the match reads (lyricPrematch.ts): a prematch made for other inputs is not taken. */
    fingerprint: string;
    /** What is searched, as the stored misses are kept with it (localLyricSearchStop.ts). */
    inputs: string;
    find: (priority: LyricSourceFallbackPriority) => Promise<LocalLyricSearch>;
    metadataCandidate: ReturnType<typeof buildLocalSongLyricMatchContext>['metadataCandidate'];
}

// The searches whose miss was counted: plays that took the same search (one joining another's, lyricPrematch.ts) count
// it once between them.
const countedSearches = new WeakSet<LocalLyricSearch>();

// The match context of the song as it is shown now (the catalog's names), which the search and the stop read alike.
const readLocalSongLyricMatchContext = async (song: LocalSong) => {
    const catalog = await getLocalLibraryCatalogSnapshot();
    const resolvedMetadata = resolveLocalSongMetadata(song.id, catalog);
    return buildLocalSongLyricMatchContext(song, {
        artistNames: resolvedMetadata.artists.map(artist => artist.name),
        albumName: resolvedMetadata.album?.name,
    });
};

const lyricMatchKey = (song: LocalSong) => `local:${song.id}`;

/**
 * Whether the song's automatic lyric search is stopped for what it would search now (localLyricSearchStop.ts): what
 * the local tab says of a song with no lyrics.
 */
export const isLocalSongLyricSearchStopped = async (song: LocalSong): Promise<boolean> => {
    if (!hasStoppingLyricSearchMisses(song)) return false;
    return isLyricSearchStoppedFor(song, localLyricSearchInputs(await readLocalSongLyricMatchContext(song), song));
};

// What matching this song would ask, or null when it asks nothing: the lyric switch off, marked instrumental, lyrics of
// its own coming first, its search stopped after misses in a row, or no source to ask.
const prepareLocalSongLyricMatch = async (song: LocalSong): Promise<PreparedLocalLyricMatch | null> => {
    // The lyric switch off: no lyric source is asked at all.
    if (!useLocalLibrarySettingsStore.getState().autoMatchLyrics) return null;
    // 用户标记的纯音乐不再自动匹配。下面的写回带 skipIfMarkedPureMusic：匹配途中才标上的，写回时在事务里按库里的最新记录放弃。
    if (song.markedPureMusic || (song.matchedIsPureMusic && !shouldRefreshLocalSongLyricsFromMetadata(song))) {
        return null;
    }
    const lyricSettings = useLyricSettingsStore.getState();
    const onlineFirst = lyricSettings.localLyricsPriority === 'online';
    // Lyrics of the file's own come first unless online ones are preferred.
    if (hasOwnLyrics(song) && !onlineFirst) return null;

    const matchContext = await readLocalSongLyricMatchContext(song);
    const inputs = localLyricSearchInputs(matchContext, song);
    if (isLyricSearchStoppedFor(song, inputs)) {
        console.info(`[LocalMusic] Not searching lyrics for "${buildLyricSearchQuery(matchContext.title, matchContext.artist, matchContext.album)}": none found ${LOCAL_LYRIC_SEARCH_MISS_LIMIT} times in a row; the song's own data is used`);
        return null;
    }

    const shouldUseBestLyric = lyricSettings.autoUseBestLyric;
    // Without "best lyric" and without a selected identity only one source is asked: the first that takes part in
    // lyric matching now (crossSource.ts), scored as always, its lyrics taken whether word-by-word or not, no other
    // source tried. None ready: no match. It is read from the 'lyrics' feature because autoMatchBestLyric reaches the
    // source through getLyricSourceAccess for 'lyrics': a source routed to its fallback (or left out) for lyrics but
    // not for metadata must not be picked here by the metadata list.
    const onlySource = !shouldUseBestLyric && !matchContext.metadataCandidate
        ? participants('lyrics').ready[0] as LyricProviderSource | undefined
        : undefined;
    if (!shouldUseBestLyric && !matchContext.metadataCandidate && !onlySource) return null;
    // A selected metadata identity is authoritative: without "best lyric" only that song's own lyrics are taken.
    const options = {
        album: matchContext.album,
        preferredSource: shouldUseBestLyric ? lyricSettings.preferredAlternativeLyricSource : undefined,
        metadataCandidate: matchContext.metadataCandidate,
        exactMatchOnly: Boolean(matchContext.metadataCandidate && !shouldUseBestLyric),
        songHasLyrics: hasOwnLyrics(song),
        // The album is the file's own tag: a source that finds nothing with it is searched again without it.
        retryWithoutAlbum: true,
        ...(onlySource ? { onlySource } : {}),
    };
    return {
        // The sources taking part in lyric matching too: one turned on or off (or out of reach) asks others.
        fingerprint: JSON.stringify([
            matchContext.title, matchContext.artist, matchContext.durationMs, options, participants('lyrics').ready,
        ]),
        inputs,
        metadataCandidate: matchContext.metadataCandidate,
        find: async (priority) => {
            const epoch = clearEpochOf(song.id);
            let outcome: AutoMatchOutcome = 'unreached';
            console.log(`[LocalMusic] Searching lyrics for: "${buildLyricSearchQuery(matchContext.title, matchContext.artist, matchContext.album)}"`);
            const result = await autoMatchBestLyric(matchContext.title, matchContext.artist, matchContext.durationMs, {
                ...options,
                fallbackPriority: priority,
                onOutcome: (told) => { outcome = told; },
            });
            return { result, outcome, epoch };
        },
    };
};

// Matches lyrics for a local song, respecting the configured local/online priority and the lyric auto-match switch.
// Resolves to the lyrics written, or null when none were (nothing found, nothing needed, or switched off). A match made
// ahead of time for the same inputs is taken instead of asking again. Whether to match, and the match, both read the
// song's latest record: the one the player holds may predate a metadata fill, and the match made ahead of time was made
// on the latest. `onRead` is handed that record (the one given when it cannot be read), so the caller can show it
// without reading it again; `onMatching` is called once it is decided to match (the caller says so to the listener).
// A search that found nothing, every source answering, counts one miss on the song (localLyricSearchStop.ts); a hit
// forgets the misses.
export async function matchLocalSongLyrics(
    givenSong: LocalSong,
    options: { onRead?: (song: LocalSong) => void; onMatching?: () => void } = {},
): Promise<LyricData | null> {
    try {
        // A record that cannot be read leaves the one given, as before.
        const song = await getLocalSong(givenSong.id).catch(() => undefined) ?? givenSong;
        options.onRead?.(song);
        if (!localSongNeedsLyricMatch(song)) return null;
        const prepared = await prepareLocalSongLyricMatch(song);
        if (!prepared) return null;
        options.onMatching?.();
        const { metadataCandidate } = prepared;
        const search = await takeLyricMatch(lyricMatchKey(song), prepared.fingerprint, () => prepared.find('foreground'));
        const bestMatch = search.result;

        if (!bestMatch) {
            if (search.outcome === 'none' && !countedSearches.has(search)) {
                countedSearches.add(search);
                const misses = await recordLocalSongLyricSearchMiss(song.id, prepared.inputs, search.epoch);
                if (misses) console.info(`[LocalMusic] No lyrics found, every source answering: ${misses.count} in a row`);
            }
            return null;
        }
        if ('isPureMusic' in bestMatch) {
            await patchLocalSongLyricMatch(song.id, {
                matchedIsPureMusic: true,
                matchedLyrics: undefined,
                matchedLyricsSongId: bestMatch.id ?? metadataCandidate?.songId,
                matchedLyricsSource: bestMatch.source ?? metadataCandidate?.source,
                lyricSearchMisses: undefined,
            }, { skipIfMarkedPureMusic: true });
            return null;
        }
        await patchLocalSongLyricMatch(song.id, {
            matchedLyrics: bestMatch.lyrics,
            matchedIsPureMusic: false,
            matchedLyricsSongId: bestMatch.id,
            matchedLyricsSource: bestMatch.source,
            matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
            lyricSearchMisses: undefined,
        }, { skipIfMarkedPureMusic: true });
        return bestMatch.lyrics;
    } catch (error) {
        console.error('[LocalMusic] Failed to match lyrics:', error);
        return null;
    }
}

/**
 * Matches the lyrics of the local song `songId` ahead of time (the next song), by the rules its play follows and at
 * prefetch priority, on its latest record. Nothing is written, a miss not counted either: its play takes the match
 * from memory.
 */
export async function prematchLocalSongLyrics(songId: string): Promise<void> {
    try {
        const song = await getLocalSong(songId);
        if (!song || !localSongNeedsLyricMatch(song)) return;
        const prepared = await prepareLocalSongLyricMatch(song);
        if (!prepared) return;
        // A hit, or nothing found with every source answering, is kept for the play (which counts that miss). Nothing
        // found with a source out of reach is let go: the play asks again.
        startLyricPrematch(
            lyricMatchKey(song),
            prepared.fingerprint,
            () => prepared.find('prefetch'),
            found => found.result !== null || found.outcome === 'none',
        );
    } catch (error) {
        console.warn('[LocalMusic] Preparing the next song\'s lyric match failed:', error);
    }
}
