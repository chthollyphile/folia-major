import type { LyricData, SongResult } from '../../../../types';
import { getNavidromeMatchCacheKey, type NavidromeConfig, type NavidromeMatchData, type NavidromeSong } from '../../../../types/navidrome';
import type { LyricSourceFallbackPriority } from '../../../../utils/lyrics/lyricSources';
import { autoMatchBestLyric } from '../../../../utils/lyrics/autoMatchBestLyric';
import { migrateMatchedLyricsCarrierRenderHints } from '../../../../utils/lyrics/storageMigration';
import { hydrateNavidromeLyricPayload, resolvePreferredNavidromeLyrics } from '../../../../utils/appNavidromeLyrics';
import { resolveNavidromePlaybackCarrier } from '../../../../utils/appPlaybackGuards';
import { getFromCacheWithMigration, saveToCache } from '../../../../services/db';
import { getNavidromeConfig } from '../../../../services/navidromeService';
import { participants } from '../../../../services/onlineMusic/crossSource';
import { getProviderSongMetadata } from '../../../../services/onlineMusic/songMetadata';
import { setNavidromeLyricPrematcher, startLyricPrematch, takeLyricMatch } from '../../../../services/lyricPrematch';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import { findNavidromeLyricFallback } from './navidromeLyricFallback';
import { navidromeBestLyricMatchData } from './navidromeBestLyricMatch';

// src/components/app/playback/start/navidromeLyricMatch.ts
// A Navidrome song's automatic lyric match when it plays without lyrics of its own (none stored, none from the
// server): the best lyric when that setting is on, else (or when it finds none) the first ready source's first hit
// (navidromeLyricFallback.ts). The next song's match is made ahead of time by the same rules and kept in memory
// (services/lyricPrematch.ts) until it plays; only then is it stored. Kept beside the playback that uses it rather
// than in services: the fallback and the best-match details it builds on live here.

/** What a match found, before anything is stored. */
type NavidromeLyricMatchFound =
    /** The best lyric says instrumental: nothing stored, the song marked for this play. */
    | { kind: 'pure-music' }
    | {
        kind: 'lyrics';
        lyrics: LyricData | null;
        source: NavidromeMatchData['matchedLyricsSource'];
        providerPlatform?: NavidromeMatchData['matchedLyricsProviderPlatform'];
        /** The fallback's say on instrumental; left out for a best lyric, which leaves the song's mark as it is. */
        isPureMusic?: boolean;
        matchData: NavidromeMatchData;
    }
    | { kind: 'none' };

/** What the play shows and keeps on the song after the match (useLibraryPlaybackController, onPlayNavidromeSong). */
export interface NavidromeLyricMatchOutcome {
    isAutoMatched: boolean;
    lyrics: LyricData | null;
    autoMatchedLyrics: LyricData | null;
    matchedLyricsSource?: NavidromeMatchData['matchedLyricsSource'];
    matchedLyricsProviderPlatform?: NavidromeMatchData['matchedLyricsProviderPlatform'];
    /** Set on the song when given; left as it is when not. */
    matchedIsPureMusic?: boolean;
}

const searchInputs = (navidromeSong: NavidromeSong) => {
    const metadata = getProviderSongMetadata(navidromeSong);
    return {
        title: navidromeSong.name,
        artist: metadata.artists.map(artist => artist.name).filter(Boolean).join(', '),
        album: metadata.album.name || '',
        durationMs: metadata.durationMs,
    };
};

const lyricMatchKey = (navidromeSong: NavidromeSong) => `navidrome:${navidromeSong.navidromeData.id}`;

// What the match reads: a match made ahead of time for other inputs (tags, lyric settings, or the sources taking part
// in lyric matching changed) is not taken.
export const navidromeLyricMatchFingerprint = (navidromeSong: NavidromeSong): string => {
    const settings = useLyricSettingsStore.getState();
    return JSON.stringify([
        searchInputs(navidromeSong),
        settings.autoUseBestLyric,
        settings.preferredAlternativeLyricSource,
        participants('lyrics').ready,
    ]);
};

/**
 * The lyrics a Navidrome song shows without a match: the online ones stored for it, else the server's (fetched onto
 * the song now, kept there). The play and the match made ahead of time both ask this, so both judge alike whether
 * the song has lyrics of its own.
 */
export const readNavidromeSongOwnLyrics = async (
    config: NavidromeConfig,
    navidromeSong: NavidromeSong,
    matchData: NavidromeMatchData | null | undefined,
): Promise<LyricData | null> => {
    if (matchData?.lyricsSource === 'online' && matchData.matchedLyrics) return matchData.matchedLyrics;
    await hydrateNavidromeLyricPayload(config, navidromeSong);
    return await resolvePreferredNavidromeLyrics(navidromeSong);
};

/** Whether a song without lyrics of its own is matched automatically: not kept from it, not matched as instrumental. */
export const navidromeSongMayAutoMatch = (matchData: NavidromeMatchData | null | undefined): boolean => (
    !matchData?.noAutoMatch && !matchData?.matchedIsPureMusic
);

const findNavidromeSongLyricMatch = async (
    navidromeSong: NavidromeSong,
    priority: LyricSourceFallbackPriority,
): Promise<NavidromeLyricMatchFound> => {
    const { title, artist, album, durationMs } = searchInputs(navidromeSong);
    const settings = useLyricSettingsStore.getState();
    if (settings.autoUseBestLyric) {
        const bestMatch = await autoMatchBestLyric(title, artist, durationMs, {
            album,
            preferredSource: settings.preferredAlternativeLyricSource,
            fallbackPriority: priority,
            // The album is the server's tag: a source that finds nothing with it is searched again without it.
            retryWithoutAlbum: true,
        });
        if (bestMatch?.isPureMusic) return { kind: 'pure-music' };
        if (bestMatch && 'lyrics' in bestMatch) {
            const idSource = bestMatch.source === 'amll' && bestMatch.matchedLyricsProviderPlatform === 'ncm' ? 'netease' : bestMatch.source;
            return {
                kind: 'lyrics',
                lyrics: bestMatch.lyrics,
                source: bestMatch.source,
                providerPlatform: bestMatch.matchedLyricsProviderPlatform,
                matchData: await navidromeBestLyricMatchData(bestMatch, idSource === 'netease' ? idSource : null),
            };
        }
    }
    // Plan §7.1: the first source ready to match, not one named here (navidromeLyricFallback.ts).
    const fallback = await findNavidromeLyricFallback(`${title} ${artist}`.trim(), { title, artist, album, durationMs }, priority);
    if (!fallback) return { kind: 'none' };
    const isPureMusic = fallback.lyrics.isPureMusic || false;
    const lyrics = isPureMusic ? null : (fallback.lyrics.lyrics || null);
    if (!lyrics && !isPureMusic) return { kind: 'none' };
    return {
        kind: 'lyrics',
        lyrics,
        source: fallback.source,
        isPureMusic,
        matchData: {
            matchedSongId: fallback.song.id,
            matchedLyrics: lyrics || undefined,
            matchedIsPureMusic: isPureMusic,
            matchedLyricsSource: fallback.source,
            lyricsSource: 'online',
            useOnlineLyrics: true,
        },
    };
};

/**
 * The play's match of a Navidrome song with no lyrics of its own (the caller has checked the stored match and the
 * server's lyrics): the one made ahead of time for the same inputs, else its own; a match found is stored. A failure
 * to search is thrown; a failure to store is logged, the lyrics still shown.
 */
export const matchNavidromeSongLyricsOnPlay = async (navidromeSong: NavidromeSong): Promise<NavidromeLyricMatchOutcome> => {
    const found = await takeLyricMatch(
        lyricMatchKey(navidromeSong),
        navidromeLyricMatchFingerprint(navidromeSong),
        () => findNavidromeSongLyricMatch(navidromeSong, 'foreground'),
    );
    if (found.kind === 'none') return { isAutoMatched: false, lyrics: null, autoMatchedLyrics: null };
    if (found.kind === 'pure-music') return { isAutoMatched: true, lyrics: null, autoMatchedLyrics: null, matchedIsPureMusic: true };
    try {
        await saveToCache(getNavidromeMatchCacheKey(navidromeSong), found.matchData);
    } catch (error) {
        console.warn('[NaviPlay] Storing the lyric match failed:', error);
    }
    return {
        isAutoMatched: true,
        lyrics: found.lyrics,
        autoMatchedLyrics: found.lyrics,
        matchedLyricsSource: found.source,
        matchedLyricsProviderPlatform: found.providerPlatform,
        ...(found.isPureMusic === undefined ? {} : { matchedIsPureMusic: found.isPureMusic }),
    };
};

/**
 * Matches the next song's lyrics ahead of time, by the rules its play follows and at prefetch priority: only for a
 * song with no lyrics of its own (readNavidromeSongOwnLyrics, as the play asks: the server's answer stays on the song)
 * and not kept from matching or marked instrumental. Nothing is stored; only a hit is kept for the play.
 */
export const prematchNavidromeSongLyrics = async (song: SongResult): Promise<void> => {
    try {
        const navidromeSong = resolveNavidromePlaybackCarrier(song);
        const config = getNavidromeConfig();
        if (!navidromeSong || !config) return;
        const matchData = await getFromCacheWithMigration<NavidromeMatchData>(
            getNavidromeMatchCacheKey(navidromeSong),
            migrateMatchedLyricsCarrierRenderHints,
        );
        if (!navidromeSongMayAutoMatch(matchData)) return;
        if (await readNavidromeSongOwnLyrics(config, navidromeSong, matchData)) return;
        startLyricPrematch(
            lyricMatchKey(navidromeSong),
            navidromeLyricMatchFingerprint(navidromeSong),
            () => findNavidromeSongLyricMatch(navidromeSong, 'prefetch'),
            // Nothing found may be a source out of reach for a moment: the play asks again.
            found => found.kind !== 'none',
        );
    } catch (error) {
        console.warn('[NaviPlay] Preparing the next song\'s lyric match failed:', error);
    }
};

const uninstallPrematcher = setNavidromeLyricPrematcher(song => void prematchNavidromeSongLyrics(song));

// A hot reload brings a new copy of this module: the old one takes its prematch out.
if (import.meta.hot) {
    import.meta.hot.dispose(() => uninstallPrematcher());
}
