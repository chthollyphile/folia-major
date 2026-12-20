import type { LocalSong } from '../types';
import type { LocalSongImportedMetadata, LocalSongOnlineMetadata } from '../types/localLibrary';
import { cleanLocalLibraryName, splitLocalLibraryArtistNames } from './localLibraryNames';

// src/utils/localSongMetadata.ts
// Resolves canonical local-song metadata while keeping imported and online snapshots internal.

/**
 * The version of what a scan reads off a file (tags, cover, snapshot shape). A record without one is mid-scan (the
 * quick pass has only the file name); a record of an older version is re-read by the next scan. Raising it makes the
 * next scan read every file again; whether an older record's tags still count is hasReadEmbeddedMetadata's call.
 * 8: the imported snapshot records where the artist came from (importedMetadata.artistSource).
 */
export const EMBEDDED_METADATA_VERSION = 8;

/**
 * The oldest scan whose reading of the tags is still trusted: 7 decodes GBK text read as Latin-1 (older ones left it
 * garbled). A version-7 record has no importedMetadata.artistSource; its artist names count as tags then.
 */
export const OLDEST_TRUSTED_EMBEDDED_METADATA_VERSION = 7;

/**
 * Whether the record's tags have been read (by this release or one whose reading is still trusted). The quick scan
 * pass leaves the version unset: such a record holds only what the file name says, not "the tags have nothing".
 * A record of an older trusted version is not re-read for this; the next scan re-reads it like any other.
 */
export const hasReadEmbeddedMetadata = (song: Pick<LocalSong, 'embeddedMetadataVersion'>): boolean => (
  song.embeddedMetadataVersion !== undefined && song.embeddedMetadataVersion >= OLDEST_TRUSTED_EMBEDDED_METADATA_VERSION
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
