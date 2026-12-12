import type { PlatformLyricSource } from '../utils/lyrics/lyricSources';

// src/types/localLibrary.ts
// Defines stable local-library identities independently from file paths and online source ids.

export type LocalLibraryEntityKind = 'artist' | 'album';

export interface LocalLibraryEntity {
  id: string;
  kind: LocalLibraryEntityKind;
  displayName: string;
  aliases: string[];
  normalizedAliases: string[];
  mergedInto?: string;
  needsReview?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type LocalLibraryAssignmentOrigin = 'import' | 'auto-match' | 'manual-match' | 'manual' | 'split';

export type LocalSongTitleOrigin = 'import' | 'auto-match' | 'manual-match';
// Every lyric source that is a platform: a lyric matched from one brings that platform's metadata
// along. The metadata dialog searches NetEase, QQ and KuGou only; `spotify` comes only with lyrics
// matched from Spotify. A platform whose lyric source a source mod registers (Folium 2.0, sources/<id>/)
// is an id the host's own table does not list.
export type LocalSongMetadataSource = PlatformLyricSource;

export interface LocalSongImportedMetadata {
  title: string;
  titleSource: 'embedded' | 'filename';
  artistNames: string[];
  /**
   * Where artistNames came from: the file's tags, its name, or nowhere. Records scanned before the field
   * existed have none until their next scan, and are read as 'embedded' meanwhile (see localSongFieldPlan.ts).
   */
  artistSource?: 'embedded' | 'filename' | 'none';
  albumName?: string;
}

/**
 * Which parts of a local song may come from an online match (stores/useLocalLibrarySettingsStore.ts). An online
 * value only fills what the file does not have (utils/localSongFieldPlan.ts); with all five off, a local song makes
 * no network request.
 */
export interface LocalSongAutoMatchSettings {
  autoMatchLyrics: boolean;
  autoMatchTitle: boolean;
  autoMatchArtists: boolean;
  autoMatchAlbum: boolean;
  autoMatchCover: boolean;
}

/**
 * The last automatic metadata search for a song (services/localMetadataFill.ts). A 'no-match' is not retried
 * on its own; a 'failed' one is, with backoff, up to three times (`failures` counts them).
 */
export interface LocalSongMetadataMatchState {
  attemptedAt: number;
  result: 'matched' | 'no-match' | 'failed';
  failures?: number;
}

export interface LocalSongOnlineMetadata {
  source: LocalSongMetadataSource;
  songId?: number | string;
  albumId?: number | string;
  title?: string;
  artists: Array<{ id?: number | string; name: string }>;
  album?: { id?: number | string; name: string };
  coverUrl?: string;
  matchMode: 'auto' | 'manual' | 'legacy';
  matchedAt: number;
}

export interface LocalSongReference {
  songId: string;
}

export interface LocalLibraryAssignment {
  songId: string;
  artistEntityIds: string[];
  artistOrigin: LocalLibraryAssignmentOrigin;
  albumEntityId?: string;
  albumOrigin: LocalLibraryAssignmentOrigin;
  updatedAt: number;
}

export interface LocalLibrarySplitTarget {
  entityId?: string;
  displayName: string;
}

export type LocalLibraryArtistAssignmentMode = 'append' | 'replace';

