import type { LocalSong, LyricData, LyricProviderSource } from '../types';
import { autoMatchBestLyric } from '../utils/lyrics/autoMatchBestLyric';
import { buildLocalSongLyricMatchContext, shouldRefreshLocalSongLyricsFromMetadata } from '../utils/lyrics/localSongMatchContext';
import { buildLyricSearchQuery } from '../utils/lyrics/searchQuery';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { useLocalLibrarySettingsStore } from '../stores/useLocalLibrarySettingsStore';
import { getLocalLibraryCatalogSnapshot } from './localLibraryEntityRepository';
import { resolveLocalSongMetadata } from './playbackAdapters';
import { participants } from './onlineMusic/crossSource';
import { patchLocalSongLyricMatch } from './localLibraryFieldPlanWrites';

// src/services/localLyricsMatch.ts
// The automatic lyric match of a local song when it plays. It looks lyrics up by the song's shown metadata and writes
// the lyric fields only: title, artist, album and cover stay as they are (the metadata fill is
// services/localMetadataFill.ts). A match is taken only from autoMatchBestLyric's scoring; no lyric found is no lyric.

const hasOwnLyrics = (song: LocalSong): boolean => Boolean(
    (song.hasLocalLyrics && song.localLyricsContent)
    || (song.hasEmbeddedLyrics && song.embeddedLyricsContent),
);

// Matches lyrics for a local song, respecting the configured local/online priority and the lyric auto-match switch.
// Resolves to the lyrics written, or null when none were (nothing found, nothing needed, or switched off).
export async function matchLocalSongLyrics(song: LocalSong): Promise<LyricData | null> {
    // The lyric switch off: no lyric source is asked at all.
    if (!useLocalLibrarySettingsStore.getState().autoMatchLyrics) return null;
    // 用户标记的纯音乐不再自动匹配。下面的写回带 skipIfMarkedPureMusic：匹配途中才标上的，写回时在事务里按库里的最新记录放弃。
    if (song.markedPureMusic || (song.matchedIsPureMusic && !shouldRefreshLocalSongLyricsFromMetadata(song))) {
        return null;
    }
    try {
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
        console.log(`[LocalMusic] Searching lyrics for: "${buildLyricSearchQuery(matchContext.title, matchContext.artist, matchContext.album)}"`);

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
        const bestMatch = await autoMatchBestLyric(
            matchContext.title,
            matchContext.artist,
            matchContext.durationMs,
            {
                album: matchContext.album,
                preferredSource: shouldUseBestLyric ? lyricSettings.preferredAlternativeLyricSource : undefined,
                metadataCandidate: matchContext.metadataCandidate,
                exactMatchOnly: Boolean(matchContext.metadataCandidate && !shouldUseBestLyric),
                songHasLyrics: hasOwnLyrics(song),
                ...(onlySource ? { onlySource } : {}),
            },
        );

        if (!bestMatch) return null;
        if ('isPureMusic' in bestMatch) {
            await patchLocalSongLyricMatch(song.id, {
                matchedIsPureMusic: true,
                matchedLyrics: undefined,
                matchedLyricsSongId: bestMatch.id ?? matchContext.metadataCandidate?.songId,
                matchedLyricsSource: bestMatch.source ?? matchContext.metadataCandidate?.source,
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
