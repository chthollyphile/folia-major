import type { SongResult } from '../../../../types';
import type { LocalSongMetadataSource } from '../../../../types/localLibrary';
import { participants } from '../../../../services/onlineMusic/crossSource';
import { omni } from '../../../../services/onlineMusic/omni';
import { getLyricSourceAccess, type LyricMatchSearchTarget } from '../../../../utils/lyrics/lyricMatchSources';
import type { LyricSourceFallbackPriority } from '../../../../utils/lyrics/lyricSources';
import { resolveProviderLyricsChorus } from '../../../../utils/lyrics/chorusResolver';

// src/components/app/playback/start/navidromeLyricFallback.ts
// A Navidrome song's last try for lyrics, when no best match was found: the first hit of a plain search on the
// first source that can match a song from elsewhere now (plan §7.1, crossSource.ts), in the metadata order. With
// the nine there that is the source this always asked; with none ready, nothing is searched, and that is no failure.
// Where the host's anonymous fallback stands in for that source, it is asked through its access: omni knows only
// the registered providers.

export interface NavidromeLyricFallback {
    source: LocalSongMetadataSource;
    song: SongResult;
    lyrics: Awaited<ReturnType<typeof omni.getLyrics>>;
}

/**
 * Searches `query` on the first ready metadata source and fetches the first hit's lyrics; null when none is ready or
 * found. `target` is the song being matched, for a fallback that chooses its candidates itself; `priority` how urgent
 * its calls are to the anonymous fallback's gate ('prefetch' for the next song's, ahead of time).
 */
export const findNavidromeLyricFallback = async (
    query: string,
    target: LyricMatchSearchTarget = { title: query, artist: '', durationMs: 0 },
    priority: LyricSourceFallbackPriority = 'foreground',
): Promise<NavidromeLyricFallback | null> => {
    const { ready, routes } = participants('metadata', { report: true });
    const source = ready[0] as LocalSongMetadataSource | undefined;
    if (!source) {
        console.info('[NaviPlay] No online source can match this song now; lyric match skipped');
        return null;
    }
    if (routes[source] === 'fallback') return await askFallback(source, query, target, priority);
    const page = await omni.searchProviderSongs(source, query, { limit: 1, offset: 0 });
    if (page.items.length === 0) return null;
    const song = page.items[0];
    return { source, song, lyrics: await omni.getLyrics(song) };
};

const askFallback = async (
    source: LocalSongMetadataSource,
    query: string,
    target: LyricMatchSearchTarget,
    priority: LyricSourceFallbackPriority,
): Promise<NavidromeLyricFallback | null> => {
    const access = getLyricSourceAccess(source, 'metadata', priority);
    const songs = await access.search(query, 1, target);
    if (songs.length === 0) return null;
    const song = songs[0];
    const fetched = await access.fetch(song, { chorusRanges: [] }) ?? { lyrics: null, isPureMusic: false };
    // As omni.getLyrics does for a provider's answer: the chorus from the ranges it gave, or from the text.
    const { result } = await resolveProviderLyricsChorus(fetched, { providerId: source, songId: song.id });
    return { source, song, lyrics: result };
};
