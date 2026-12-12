import type { LocalSong } from '../../types';
import { isParticipantReady, participantSkipReason } from '../../services/onlineMusic/crossSource';
import { sourcesSettledNow } from '../../services/onlineMusic/sourceReadiness';
import { getPlatformLyricSource, type PlatformLyricSource } from './lyricSources';

// src/utils/lyrics/localSongMatchContext.ts

export interface LocalSongMetadataLyricCandidate {
    source: PlatformLyricSource;
    songId: number | string;
}

export interface LocalSongLyricMatchContext {
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    metadataCandidate?: LocalSongMetadataLyricCandidate;
}

export interface ResolvedLocalSongLyricMetadata {
    artistNames: string[];
    albumName?: string;
}

const stripAudioExtension = (fileName: string): string => (
    fileName.replace(/\.(mp3|flac|m4a|wav|ogg|opus|aac)$/i, '')
);

/*
 * Whether the platform a local song's details were matched on takes part in lyric matching now (crossSource.ts; the same
 * as lyricMatchSources.isLyricMatchSourceOffered), through its source or through the host's fallback. Its entry alone is
 * not enough: the fallback's is registered for good, so the entry stays while the source is switched off, the fallback
 * is off or the first-run question is not answered, and an identity no one can be asked for leaves the song with no
 * lyric at all (exactMatchOnly asks only that platform).
 */
const takesPartNow = (source: PlatformLyricSource): boolean => isParticipantReady('lyrics', source);

/*
 * Whether the platform is left out only for a while: the sources have not settled yet (the first seconds of a start,
 * sourceReadiness.sourcesSettledNow), or the fallback standing in for it is paused by its breaker (gate.ts).
 */
const outForNow = (source: PlatformLyricSource): boolean => (
    !sourcesSettledNow() || participantSkipReason('lyrics', source) === 'fallback-paused'
);

// Uses the canonical title for scoring and the latest provider identity only as a lookup accelerator. The identity is
// kept while its platform takes part in lyric matching, and also while it is left out only for a while (outForNow):
// without "best lyric" the match then finds nothing this time rather than keeping another platform's lyrics for good.
// With "best lyric" the other platforms are asked as usual.
export const buildLocalSongLyricMatchContext = (
    song: LocalSong,
    resolvedMetadata?: ResolvedLocalSongLyricMetadata,
): LocalSongLyricMatchContext => {
    const title = song.title || stripAudioExtension(song.fileName);
    const artist = resolvedMetadata?.artistNames.join(', ')
        || song.onlineMetadata?.artists.map(item => item.name).join(', ')
        || song.importedMetadata.artistNames.join(', ');
    const album = resolvedMetadata?.albumName
        || song.onlineMetadata?.album?.name
        || song.importedMetadata.albumName
        || '';
    const source = getPlatformLyricSource(song.onlineMetadata?.source);
    const songId = song.onlineMetadata?.songId;
    const hasSelectedIdentity = source?.localMetadataIdentity === true
        && (takesPartNow(source.id) || outForNow(source.id))
        && songId !== undefined
        && songId !== null
        && String(songId).trim() !== '';

    return {
        title,
        artist,
        album,
        durationMs: song.duration || 0,
        ...(hasSelectedIdentity ? {
            metadataCandidate: {
                source: source.id,
                songId,
            },
        } : {}),
    };
};

// Explicit metadata identity may accelerate lookup without bypassing the normal lyric scoring pipeline. It overrides
// the song's no-auto-match flag only while its platform takes part now: not while it is left out for a while, when the
// match would ask the other platforms in its stead.
export const shouldRunLocalSongAutomaticMatch = (song: LocalSong): boolean => {
    if (!song.noAutoMatch) return true;
    const candidate = buildLocalSongLyricMatchContext(song).metadataCandidate;
    return Boolean(candidate && takesPartNow(candidate.source));
};

// Legacy automatic lyric records have no provider-scoped lyric ID and are refreshed once against the selected metadata,
// once its platform takes part (so the one refresh is not spent while it is left out for a while). A song the user
// marked as instrumental is never refreshed.
export const shouldRefreshLocalSongLyricsFromMetadata = (song: LocalSong): boolean => {
    const candidate = buildLocalSongLyricMatchContext(song).metadataCandidate;
    return !song.markedPureMusic
    && !song.hasManualLyricSelection
    && Boolean(candidate && takesPartNow(candidate.source))
    && Boolean(song.matchedLyrics || song.matchedIsPureMusic)
    && song.matchedLyricsSongId === undefined;
};
