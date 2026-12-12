import type { LocalSong } from '../types';
import type { LocalSongImportedMetadata, LocalSongOnlineMetadata } from '../types/localLibrary';
import { cleanLocalLibraryName, splitLocalLibraryArtistNames } from './localLibraryNames';

// src/utils/localSongMetadata.ts
// Resolves canonical local-song metadata while keeping imported and online snapshots internal.

/**
 * The version of what a scan reads off a file (tags, cover, snapshot shape). A record of another version is either
 * mid-scan (the quick pass has only the file name) or awaiting a re-read: its importedMetadata is not to be trusted
 * as "the file's tags" yet. Raising it makes the next scan read every file again.
 * 8: the imported snapshot records where the artist came from (importedMetadata.artistSource).
 */
export const EMBEDDED_METADATA_VERSION = 8;

/** Whether the record holds what the current scan reads off its file (see EMBEDDED_METADATA_VERSION). */
export const hasCurrentEmbeddedMetadata = (song: Pick<LocalSong, 'embeddedMetadataVersion'>): boolean => (
  song.embeddedMetadataVersion === EMBEDDED_METADATA_VERSION
);

export const stripLocalAudioExtension = (fileName: string): string => (
  fileName.replace(/\.(mp3|flac|m4a|wav|ogg|opus|aac)$/iu, '').trim()
);

export const buildImportedMetadataSnapshot = ({
  fileName,
  embeddedTitle,
  fallbackTitle,
  embeddedArtist,
  embeddedArtists,
  fallbackArtist,
  embeddedAlbum,
  fallbackAlbum,
}: {
  fileName: string;
  embeddedTitle?: string;
  fallbackTitle?: string;
  embeddedArtist?: string;
  embeddedArtists?: string[];
  fallbackArtist?: string;
  embeddedAlbum?: string;
  fallbackAlbum?: string;
}): LocalSongImportedMetadata => {
  const normalizedEmbeddedTitle = cleanLocalLibraryName(embeddedTitle);
  const title = normalizedEmbeddedTitle
    || cleanLocalLibraryName(fallbackTitle)
    || stripLocalAudioExtension(fileName)
    || fileName;
  const embeddedArtistNames = (embeddedArtists || []).flatMap(splitLocalLibraryArtistNames);
  const singleEmbeddedArtistNames = splitLocalLibraryArtistNames(embeddedArtist);
  const artistNames = embeddedArtistNames.length > 0
    ? embeddedArtistNames
    : singleEmbeddedArtistNames.length > 0 ? singleEmbeddedArtistNames : splitLocalLibraryArtistNames(fallbackArtist);
  return {
    title,
    titleSource: normalizedEmbeddedTitle ? 'embedded' : 'filename',
    artistNames,
    artistSource: embeddedArtistNames.length > 0 || singleEmbeddedArtistNames.length > 0
      ? 'embedded'
      : artistNames.length > 0 ? 'filename' : 'none',
    albumName: cleanLocalLibraryName(embeddedAlbum || fallbackAlbum),
  };
};

export const getLocalSongImportedArtistNames = (song: LocalSong): string[] => (
  song.importedMetadata.artistNames
);

export const getLocalSongImportedAlbumName = (song: LocalSong): string | undefined => (
  song.importedMetadata.albumName
);

export const getLocalSongOnlineCoverUrl = (song: LocalSong): string | undefined => (
  song.onlineMetadata?.coverUrl
);

export const getLocalSongOnlineArtistNames = (online?: LocalSongOnlineMetadata): string[] => (
  online?.artists.map(artist => cleanLocalLibraryName(artist.name)).filter((name): name is string => Boolean(name)) || []
);
