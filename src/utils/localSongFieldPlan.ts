import type { LocalSong } from '../types';
import type {
    LocalLibraryAssignment,
    LocalLibraryAssignmentOrigin,
    LocalSongAutoMatchSettings,
} from '../types/localLibrary';
import { cleanLocalLibraryName, getImportedAlbumName, getImportedArtistNames, getMatchedArtistNames } from './localLibraryNames';

// src/utils/localSongFieldPlan.ts
// Which layer each shown field of a local song comes from: manual > the file's tags > an online match (only where
// its switch is on) > a value read off the file name > nothing. Pure; services/localLibraryFieldPlanWrites.ts
// writes the result back into the song record and its assignment.

export type LocalSongPlannedField = 'title' | 'artists' | 'album' | 'cover';

export const LOCAL_SONG_PLANNED_FIELDS: readonly LocalSongPlannedField[] = ['title', 'artists', 'album', 'cover'];

/** 'filename' counts as missing: an online value may take its place. */
export type LocalSongFieldSource = 'manual' | 'import' | 'online' | 'filename' | 'empty';

export type LocalSongFieldPlan = Record<LocalSongPlannedField, LocalSongFieldSource>;

export type LocalSongFieldPlanSettings = Pick<
    LocalSongAutoMatchSettings,
    'autoMatchTitle' | 'autoMatchArtists' | 'autoMatchAlbum' | 'autoMatchCover'
>;

export type LocalSongFieldPlanAssignment = Pick<LocalLibraryAssignment, 'artistOrigin' | 'albumOrigin'>;

/** Which switch lets an online value into each field. */
export const LOCAL_SONG_FIELD_SETTING: Record<LocalSongPlannedField, keyof LocalSongFieldPlanSettings> = {
    title: 'autoMatchTitle',
    artists: 'autoMatchArtists',
    album: 'autoMatchAlbum',
    cover: 'autoMatchCover',
};

const MANUAL_ORIGINS: ReadonlySet<LocalLibraryAssignmentOrigin> = new Set(['manual', 'manual-match', 'split']);

export const isManualAssignmentOrigin = (origin: LocalLibraryAssignmentOrigin | undefined): boolean => (
    origin !== undefined && MANUAL_ORIGINS.has(origin)
);

/**
 * Whether the stored online match may fill this song's gaps. Not when the user asked for the file's own data
 * (noAutoMatch), and not from a candidate the user picked by hand: its metadata was either taken (and then the
 * fields are manual) or declined.
 */
export const canFillFromOnlineMetadata = (song: LocalSong): boolean => (
    !song.noAutoMatch && Boolean(song.onlineMetadata) && song.onlineMetadata?.matchMode !== 'manual'
);

/** A cover still being moved into the asset store counts as there: it must not be swapped for an online one meanwhile. */
export const hasLocalCoverForPlan = (song: LocalSong): boolean => (
    Boolean(song.localCoverAssetId || song.localCoverNeedsAssetMigration)
);

export const getOnlineTitle = (song: LocalSong): string | undefined => cleanLocalLibraryName(song.onlineMetadata?.title);

export const getOnlineAlbumName = (song: LocalSong): string | undefined => cleanLocalLibraryName(song.onlineMetadata?.album?.name);

const resolveTitle = (song: LocalSong, online: boolean): LocalSongFieldSource => {
    if (song.titleOrigin === 'manual-match') return 'manual';
    if (song.importedMetadata.titleSource === 'embedded') return 'import';
    if (online && getOnlineTitle(song)) return 'online';
    return 'filename';
};

const resolveArtists = (song: LocalSong, assignment: LocalSongFieldPlanAssignment | undefined, online: boolean): LocalSongFieldSource => {
    if (isManualAssignmentOrigin(assignment?.artistOrigin)) return 'manual';
    const hasImported = getImportedArtistNames(song).length > 0;
    // A record scanned before artistSource existed: its names may be tags, so they are kept (conservative).
    const source = song.importedMetadata.artistSource ?? (hasImported ? 'embedded' : 'none');
    if (source === 'embedded' && hasImported) return 'import';
    if (online && getMatchedArtistNames(song).length > 0) return 'online';
    return source === 'filename' && hasImported ? 'filename' : 'empty';
};

const resolveAlbum = (song: LocalSong, assignment: LocalSongFieldPlanAssignment | undefined, online: boolean): LocalSongFieldSource => {
    if (isManualAssignmentOrigin(assignment?.albumOrigin)) return 'manual';
    if (getImportedAlbumName(song)) return 'import';
    if (online && getOnlineAlbumName(song)) return 'online';
    return 'empty';
};

const resolveCover = (song: LocalSong, online: boolean): LocalSongFieldSource => {
    // Picked in the match dialog (online cover or the embedded one): the user's choice stands.
    if (song.onlineMetadata?.matchMode === 'manual') return 'manual';
    if (hasLocalCoverForPlan(song)) return 'import';
    if (online && song.onlineMetadata?.coverUrl) return 'online';
    return 'empty';
};

/** The layer each field is shown from, given the song record, its assignment and the auto-match switches. */
export const resolveLocalSongFieldPlan = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
    settings: LocalSongFieldPlanSettings,
): LocalSongFieldPlan => {
    const onlineUsable = canFillFromOnlineMetadata(song);
    return {
        title: resolveTitle(song, onlineUsable && settings.autoMatchTitle),
        artists: resolveArtists(song, assignment, onlineUsable && settings.autoMatchArtists),
        album: resolveAlbum(song, assignment, onlineUsable && settings.autoMatchAlbum),
        cover: resolveCover(song, onlineUsable && settings.autoMatchCover),
    };
};

/** Whether a field is something an online match could fill: missing, or only read off the file name. */
export const isFillableFieldSource = (source: LocalSongFieldSource): boolean => (
    source === 'filename' || source === 'empty'
);

/**
 * The fields an automatic metadata search would fill for this song: switched on, and missing or only from the file
 * name once what the song already has (including a stored online match) is counted. Empty for a song that must
 * not be matched automatically.
 */
export const getLocalSongFieldsToFill = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
    settings: LocalSongFieldPlanSettings,
): LocalSongPlannedField[] => {
    if (song.noAutoMatch || song.markedPureMusic || song.onlineMetadata?.matchMode === 'manual') return [];
    const plan = resolveLocalSongFieldPlan(song, assignment, settings);
    return LOCAL_SONG_PLANNED_FIELDS.filter(field => (
        settings[LOCAL_SONG_FIELD_SETTING[field]] && isFillableFieldSource(plan[field])
    ));
};

/** What a field should be set to; manual fields are never in it. */
export interface LocalSongFieldTargets {
    title?: { value: string; origin: 'import' | 'auto-match' };
    artists?: { names: string[]; origin: 'import' | 'auto-match' };
    album?: { name?: string; origin: 'import' | 'auto-match' };
    useOnlineCover?: boolean;
}

/**
 * The values the given fields should have under the plan, for fields that are not manual. The origin written is the
 * layer in force: 'auto-match' for an online value, 'import' for the file's own (tags, file name or nothing).
 */
export const buildLocalSongFieldTargets = (
    song: LocalSong,
    plan: LocalSongFieldPlan,
    fields: readonly LocalSongPlannedField[] = LOCAL_SONG_PLANNED_FIELDS,
): LocalSongFieldTargets => {
    const targets: LocalSongFieldTargets = {};
    const wanted = new Set(fields);
    if (wanted.has('title') && plan.title !== 'manual') {
        targets.title = plan.title === 'online'
            ? { value: getOnlineTitle(song) ?? song.importedMetadata.title, origin: 'auto-match' }
            : { value: song.importedMetadata.title, origin: 'import' };
    }
    if (wanted.has('artists') && plan.artists !== 'manual') {
        targets.artists = plan.artists === 'online'
            ? { names: getMatchedArtistNames(song), origin: 'auto-match' }
            : { names: getImportedArtistNames(song), origin: 'import' };
    }
    if (wanted.has('album') && plan.album !== 'manual') {
        targets.album = plan.album === 'online'
            ? { name: getOnlineAlbumName(song), origin: 'auto-match' }
            : { name: getImportedAlbumName(song), origin: 'import' };
    }
    if (wanted.has('cover') && plan.cover !== 'manual') {
        targets.useOnlineCover = plan.cover === 'online';
    }
    return targets;
};
