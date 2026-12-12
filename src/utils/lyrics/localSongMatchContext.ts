import type { LocalSong } from '../../types';
import { isParticipantReady } from '../../services/onlineMusic/crossSource';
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

// Uses the canonical title for scoring and the latest provider identity only as a lookup accelerator. The identity is
// kept while its platform takes part in lyric matching, and also while the sources have not settled (the first seconds
// of a start, sourceReadiness.sourcesSettledNow): the match then finds nothing rather than taking another platform's
// lyrics just before the song's own platform registers.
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
        && (!sourcesSettledNow() || takesPartNow(source.id))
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
// the song's no-auto-match flag only while its platform takes part now: not in the first seconds of a start, when the
// match would ask the other platforms in its stead.
export const shouldRunLocalSongAutomaticMatch = (song: LocalSong): boolean => {
    if (!song.noAutoMatch) return true;
    const candidate = buildLocalSongLyricMatchContext(song).metadataCandidate;
    return Boolean(candidate && takesPartNow(candidate.source));
};

// Legacy automatic lyric records have no provider-scoped lyric ID and are refreshed once against the selected metadata.
// A song the user marked as instrumental is never refreshed.
export const shouldRefreshLocalSongLyricsFromMetadata = (song: LocalSong): boolean => (
    !song.markedPureMusic
    && !song.hasManualLyricSelection
    && Boolean(buildLocalSongLyricMatchContext(song).metadataCandidate)
    && Boolean(song.matchedLyrics || song.matchedIsPureMusic)
    && song.matchedLyricsSongId === undefined
);
