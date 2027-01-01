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
 * on its own; a 'failed' one is, with backoff, up to three times (`failures` counts them). 'restored': the stored
 * match was forgotten (a restore to the file's metadata, or "don't use online data"); not searched again on its own,
 * like a 'no-match'. A build that knows only the first three reads it as a failure, retried with backoff; it does not
 * throw on it.
 */
export interface LocalSongMetadataMatchState {
  attemptedAt: number;
  result: 'matched' | 'no-match' | 'failed' | 'restored';
  failures?: number;
}

/**
 * Automatic lyric searches in a row that found nothing for a local song, all of them for the same `inputs` (what was
 * searched: services/localLyricSearchStop.ts). From LOCAL_LYRIC_SEARCH_MISS_LIMIT on, the song is not searched on its
 * own until those inputs change, a source joins that the last counted search did not ask, "best lyric" is turned on,
 * or the user asks. A value of another shape (a later build's) is read as none.
 */
export interface LocalSongLyricSearchMisses {
  inputs: string;
  count: number;
  /** The sources the last counted search asked. Left out (an earlier build's record): not compared. */
  sources?: string[];
  /** Whether "best lyric" was on for the last counted search. Left out: not compared. */
  bestLyric?: boolean;
  /** When the last miss was counted (ms since the epoch). Left out: long ago. */
  at?: number;
}

export interface LocalSongOnlineMetadata {
  source: LocalSongMetadataSource;
  songId?: number | string;
  albumId?: number | string;
  title?: string;
  artists: Array<{ id?: number | string; name: string }>;
  album?: { id?: number | string; name: string };
  coverUrl?: string;
  /**
   * 'strict': taken by the automatic metadata fill's strict acceptance (services/localMetadataFill.ts), or a near
   * candidate the user confirmed in the folder batch; only such a match may fill a song's missing fields. 'auto':
   * taken by the loose automatic match of earlier versions; kept for reference, never fills. 'legacy': carried over by
   * the v8 migration. 'manual': picked in a match dialog.
   */
  matchMode: 'strict' | 'auto' | 'manual' | 'legacy';
  matchedAt: number;
  /**
   * The audio file (LocalSong.fileSignature) a 'strict' match was accepted for. Once the file at that path changes
   * the match no longer fills anything.
   */
  fileSignature?: string;
  /**
   * A 'strict' match the user let replace the file's own cover (the folder batch's option): its cover is shown even
   * where the file has one, as long as the cover switch is on. Kept when a later automatic match replaces this one;
   * dropped when the user picks the file's cover in a match window, and gone with the match (a restore, "don't use
   * online data") or once the file changes (a match for an earlier file fills nothing, its choice included).
   */
  replacesLocalCover?: boolean;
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

