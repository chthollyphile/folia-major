import type { LocalSong, LyricData, LyricProviderSource } from '../types';
import { autoMatchBestLyric, type AutoMatchBestLyricResult } from '../utils/lyrics/autoMatchBestLyric';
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

// src/services/localLyricsMatch.ts
// The automatic lyric match of a local song when it plays. It looks lyrics up by the song's shown metadata and writes
// the lyric fields only: title, artist, album and cover stay as they are (the metadata fill is
// services/localMetadataFill.ts). A match is taken only from autoMatchBestLyric's scoring; no lyric found is no lyric.
// The next song's match is made ahead of time by the same rules and kept in memory (lyricPrematch.ts) until it plays.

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

interface PreparedLocalLyricMatch {
    /** What the match reads (lyricPrematch.ts): a prematch made for other inputs is not taken. */
    fingerprint: string;
    find: (priority: LyricSourceFallbackPriority) => Promise<AutoMatchBestLyricResult>;
    metadataCandidate: ReturnType<typeof buildLocalSongLyricMatchContext>['metadataCandidate'];
}

const lyricMatchKey = (song: LocalSong) => `local:${song.id}`;

// What matching this song would ask, or null when it asks nothing: the lyric switch off, marked instrumental, lyrics of
// its own coming first, or no source to ask.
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

    const catalog = await getLocalLibraryCatalogSnapshot();
    const resolvedMetadata = resolveLocalSongMetadata(song.id, catalog);
    const matchContext = buildLocalSongLyricMatchContext(song, {
        artistNames: resolvedMetadata.artists.map(artist => artist.name),
        albumName: resolvedMetadata.album?.name,
    });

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
        metadataCandidate: matchContext.metadataCandidate,
        find: (priority) => {
            console.log(`[LocalMusic] Searching lyrics for: "${buildLyricSearchQuery(matchContext.title, matchContext.artist, matchContext.album)}"`);
            return autoMatchBestLyric(matchContext.title, matchContext.artist, matchContext.durationMs, {
                ...options,
                fallbackPriority: priority,
            });
        },
    };
};

// Matches lyrics for a local song, respecting the configured local/online priority and the lyric auto-match switch.
// Resolves to the lyrics written, or null when none were (nothing found, nothing needed, or switched off). A match made
// ahead of time for the same inputs is taken instead of asking again. Whether to match, and the match, both read the
// song's latest record: the one the player holds may predate a metadata fill, and the match made ahead of time was made
// on the latest. `onRead` is handed that record (the one given when it cannot be read), so the caller can show it
// without reading it again; `onMatching` is called once it is decided to match (the caller says so to the listener).
export async function matchLocalSongLyrics(
    givenSong: LocalSong,
    options: { onRead?: (song: LocalSong) => void; onMatching?: () => void } = {},
): Promise<LyricData | null> {
    try {
        // A record that cannot be read leaves the one given, as before.
        const song = await getLocalSong(givenSong.id).catch(() => undefined) ?? givenSong;
        options.onRead?.(song);
        if (!localSongNeedsLyricMatch(song)) return null;
        options.onMatching?.();
        const prepared = await prepareLocalSongLyricMatch(song);
        if (!prepared) return null;
        const { metadataCandidate } = prepared;
        const bestMatch = await takeLyricMatch(lyricMatchKey(song), prepared.fingerprint, () => prepared.find('foreground'));

        if (!bestMatch) return null;
        if ('isPureMusic' in bestMatch) {
            await patchLocalSongLyricMatch(song.id, {
                matchedIsPureMusic: true,
                matchedLyrics: undefined,
                matchedLyricsSongId: bestMatch.id ?? metadataCandidate?.songId,
                matchedLyricsSource: bestMatch.source ?? metadataCandidate?.source,
            }, { skipIfMarkedPureMusic: true });
            return null;
        }
        await patchLocalSongLyricMatch(song.id, {
            matchedLyrics: bestMatch.lyrics,
            matchedIsPureMusic: false,
            matchedLyricsSongId: bestMatch.id,
            matchedLyricsSource: bestMatch.source,
            matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
        }, { skipIfMarkedPureMusic: true });
        return bestMatch.lyrics;
    } catch (error) {
        console.error('[LocalMusic] Failed to match lyrics:', error);
        return null;
    }
}

/**
 * Matches the lyrics of the local song `songId` ahead of time (the next song), by the rules its play follows and at
 * prefetch priority, on its latest record. Nothing is written: its play takes the match from memory.
 */
export async function prematchLocalSongLyrics(songId: string): Promise<void> {
    try {
        const song = await getLocalSong(songId);
        if (!song || !localSongNeedsLyricMatch(song)) return;
        const prepared = await prepareLocalSongLyricMatch(song);
        if (!prepared) return;
        // Only a hit is kept for the play: nothing found may be a source out of reach for a moment, asked again at play.
        startLyricPrematch(lyricMatchKey(song), prepared.fingerprint, () => prepared.find('prefetch'), found => found !== null);
    } catch (error) {
        console.warn('[LocalMusic] Preparing the next song\'s lyric match failed:', error);
    }
}
