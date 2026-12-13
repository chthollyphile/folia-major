import type { OmniProviderId } from '../../../../types/onlineMusic';
import type { NavidromeMatchData, NavidromeSong } from '../../../../types/navidrome';
import type { AutoMatchBestLyricMatch } from '../../../../utils/lyrics/autoMatchBestLyric';
import { omni } from '../../../../services/onlineMusic/omni';
import { getProviderSongMetadata } from '../../../../services/onlineMusic/songMetadata';
import { resolvePreferredNavidromeLyrics } from '../../../../utils/appNavidromeLyrics';
import { hasRenderableLyrics } from '../../../../utils/appPlaybackHelpers';

// src/components/app/playback/start/navidromeBestLyricMatch.ts
// What a Navidrome song's automatic best-lyric match stores. A match under `detailSource` (the one source whose song
// lends a Navidrome song its details, named by the caller) keeps that song's id and, when the source is there to ask,
// its artists, album and cover. A match taken on a cover's timing alone (AutoMatchBestLyricMatch.coverTimingOnly)
// lends only its lyrics: the song it was found under is the original, not this cover.

export const navidromeBestLyricMatchData = async (
    bestMatch: AutoMatchBestLyricMatch,
    detailSource: OmniProviderId | null,
): Promise<NavidromeMatchData> => {
    const matchData: NavidromeMatchData = {
        matchedLyrics: bestMatch.lyrics,
        matchedLyricsSource: bestMatch.source,
        matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
        lyricsSource: 'online',
        useOnlineLyrics: true,
    };
    if (!detailSource) return matchData;
    matchData.matchedSongId = bestMatch.id;
    if (bestMatch.coverTimingOnly) return matchData;
    // An AMLL match names the song by that source's id even when the source is not there to ask (plan §7.1): the id
    // is kept, its details are not fetched.
    const canAsk = omni.getMatchingProviderSummaries().some(provider => provider.providerId === detailSource);
    if (!canAsk) return matchData;
    try {
        const detail = await omni.getSongDetail(detailSource, bestMatch.id);
        if (detail) {
            const metadata = getProviderSongMetadata(detail, detailSource);
            matchData.matchedArtists = metadata.artists.map(artist => artist.name).join(', ');
            matchData.matchedAlbumName = metadata.album.name;
            const coverUrl = metadata.coverUrl;
            if (coverUrl) {
                matchData.matchedCoverUrl = coverUrl.replace('http:', 'https:');
                matchData.useOnlineCover = true;
            }
        }
    } catch (err) {
        console.error(`[NaviPlay] Failed to fetch ${detailSource} song detail for metadata:`, err);
    }
    return matchData;
};

/**
 * Whether the server gave the song lyrics (those already on the song, nothing fetched): a best-lyric match then takes
 * no original's lyrics on a cover's timing alone (AutoMatchBestLyricOptions.songHasLyrics).
 *
 * What it reads: the server's lyrics cached on this carrier object (`cachedStructuredLyrics`, `cachedPlainLyrics`),
 * chosen as playback chooses them (resolvePreferredNavidromeLyrics), counted only when a line has text or a translation
 * (hasRenderableLyrics). A match stored for the song (NavidromeMatchData) is not the song's own and is not read.
 *
 * Where it falls short: it answers for what was fetched onto this object, not for the server. A carrier whose lyrics
 * were never fetched onto it (hydrateNavidromeLyricPayload: playback and the next song's prematch do it first, the
 * manual best-lyric match does not), one rebuilt since without them, or one whose fetch failed answers false although
 * the server may have lyrics. Navidrome has no instrumental flag, so an instrumental track answers false as well. A
 * false only lets the cover's-timing last resort through; it never drops lyrics the song shows.
 */
export const navidromeSongHasServerLyrics = async (
    navidromeSong: Pick<NavidromeSong, 'cachedStructuredLyrics' | 'cachedPlainLyrics'>,
): Promise<boolean> => hasRenderableLyrics(await resolvePreferredNavidromeLyrics(navidromeSong));
