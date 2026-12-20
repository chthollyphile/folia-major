import type { SongResult } from '../../types';

// src/utils/lyrics/metadataIdentity.ts
// The id a platform's song is stored by as a local song's metadata identity (`onlineMetadata.songId`): the platform's
// own media id where the song carries one (the two fields below), the song's id elsewhere. The metadata match stores it
// (onlineMetadataSearchService.ts normalizeOnlineMetadataCandidate) and the lyric match recognises the stored song again
// by it (autoMatchBestLyric.ts): one rule, so that what is stored is found again.

export const metadataIdentityOf = (
    source: string,
    song: SongResult,
): number | string => (
    source === 'qq' && song.qqMid
        ? song.qqMid
        : source === 'kugou' && song.kgHash
            ? song.kgHash
            : song.id
);
