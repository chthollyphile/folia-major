import type { LocalSong } from '../types';
import type { LocalLibraryAssignment, LocalLibraryAssignmentOrigin, LocalSongTitleOrigin } from '../types/localLibrary';
import { getLocalLibraryAssignment, resolveEntityRedirect } from './localLibraryEntityRepository';

// src/services/localSongShownMetadata.ts
// What a local song shows as its artists and album, and where its shown fields come from. The assignment (what the
// field plan, the match dialogs and the editor wrote) decides; the file's values stand in only where it says nothing
// (no assignment yet, or an entity that cannot be read). Never the stored online match as a whole: which of its
// values are shown is the field plan's call, recorded in the assignment.

/** Origins of a shown value taken from an online match, picked by the user or filled automatically. */
const ONLINE_ORIGINS: ReadonlySet<LocalLibraryAssignmentOrigin | LocalSongTitleOrigin> = new Set(['auto-match', 'manual-match']);

export interface LocalSongShownMetadata {
    title: string;
    artists: string[];
    album: string;
    /** Some of the title, the artists and the album are shown from an online match. */
    usesOnlineMetadata: boolean;
    /** The cover shown is the online one. */
    usesOnlineCover: boolean;
}

/** The entity names an assignment points at; undefined when it points at some but none can be read. */
export interface LocalSongAssignmentNames {
    artists?: string[];
    album?: string;
}

/**
 * The shown metadata from a song, its assignment and the names the assignment's entities have. With no assignment, or
 * entities whose names were not read, the file's values are shown, as the library shows them.
 */
export const describeLocalSongShownMetadata = (
    song: LocalSong,
    assignment?: LocalLibraryAssignment,
    names: LocalSongAssignmentNames = {},
): LocalSongShownMetadata => ({
    title: song.title || song.importedMetadata.title,
    artists: assignment && names.artists ? names.artists : song.importedMetadata.artistNames,
    album: assignment && (names.album !== undefined || !assignment.albumEntityId)
        ? names.album ?? ''
        : song.importedMetadata.albumName ?? '',
    usesOnlineMetadata: ONLINE_ORIGINS.has(song.titleOrigin)
        || Boolean(assignment && (ONLINE_ORIGINS.has(assignment.artistOrigin) || ONLINE_ORIGINS.has(assignment.albumOrigin))),
    usesOnlineCover: Boolean(song.useOnlineCover),
});

const readNames = async (entityIds: readonly string[]): Promise<string[] | undefined> => {
    if (entityIds.length === 0) return [];
    const entities = await Promise.all(entityIds.map(resolveEntityRedirect));
    const names = entities.flatMap(entity => (entity?.displayName ? [entity.displayName] : []));
    return names.length > 0 ? names : undefined;
};

/** Reads the song's assignment and its entities' names, and describes what the song shows. */
export const loadLocalSongShownMetadata = async (song: LocalSong): Promise<LocalSongShownMetadata> => {
    const assignment = await getLocalLibraryAssignment(song.id);
    if (!assignment) return describeLocalSongShownMetadata(song);
    const [artists, album] = await Promise.all([
        readNames(assignment.artistEntityIds),
        assignment.albumEntityId ? readNames([assignment.albumEntityId]).then(found => found?.[0]) : Promise.resolve(undefined),
    ]);
    return describeLocalSongShownMetadata(song, assignment, { artists, album });
};
