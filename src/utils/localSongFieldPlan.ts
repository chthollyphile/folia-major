import type { LocalSong } from '../types';
import type {
    LocalLibraryAssignment,
    LocalLibraryAssignmentOrigin,
    LocalSongAutoMatchSettings,
} from '../types/localLibrary';
import { cleanLocalLibraryName, getImportedAlbumName, getImportedArtistNames, getMatchedArtistNames } from './localLibraryNames';
import { hasReadEmbeddedMetadata } from './localSongMetadata';

// src/utils/localSongFieldPlan.ts
// Which layer each shown field of a local song comes from: manual > the file's tags > an online match (only where
// its switch is on) > a value read off the file name > nothing. One exception: a cover the user let a match replace
// (LocalSongOnlineMetadata.replacesLocalCover) goes before the file's. Pure; services/localLibraryFieldPlanWrites.ts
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

/** Any of the title, artists, album or cover switches on: with all four off nothing of a song's tags is filled online. */
export const isAnyLocalSongFieldSwitchOn = (settings: LocalSongFieldPlanSettings): boolean => (
    settings.autoMatchTitle || settings.autoMatchArtists || settings.autoMatchAlbum || settings.autoMatchCover
);

/** A song never matched automatically: set not to be, marked instrumental, or matched by hand. */
export const isLocalSongExcludedFromAutoMatch = (song: LocalSong): boolean => (
    song.noAutoMatch || song.markedPureMusic || song.onlineMetadata?.matchMode === 'manual'
);

export type LocalSongFieldPlanAssignment = Pick<LocalLibraryAssignment, 'artistOrigin' | 'albumOrigin'>;

/** Every auto-match switch off: the plan a restore to the file's metadata writes. */
export const LOCAL_SONG_FIELD_PLAN_ALL_OFF: LocalSongFieldPlanSettings = {
    autoMatchTitle: false,
    autoMatchArtists: false,
    autoMatchAlbum: false,
    autoMatchCover: false,
};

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
 * Whether the stored online match may fill this song's gaps: only a match the strict automatic acceptance took, or a
 * near one the user confirmed in the folder batch ('strict'), and only for the file it was taken for. Not an older
 * loose ('auto') or migrated ('legacy') match, not a candidate the user picked by hand (its metadata was either taken,
 * and then the fields are manual, or declined), and not when the user asked for the file's own data (noAutoMatch).
 */
export const canFillFromOnlineMetadata = (song: LocalSong): boolean => (
    !song.noAutoMatch
    && song.onlineMetadata?.matchMode === 'strict'
    && song.onlineMetadata.fileSignature === song.fileSignature
);

/**
 * Whether the field plan may be applied to this record at all. A record mid-scan (the quick pass, before its tags are
 * read) has an importedMetadata that only knows the file name: planning it would take tags for missing. Such records
 * are left as they are; the scan plans the changed files once their tags are in. A record an older release read
 * (down to OLDEST_TRUSTED_EMBEDDED_METADATA_VERSION) is planned as it is: an upgrade must not leave the library unplanned.
 */
export const isLocalSongReadyForFieldPlan = (song: LocalSong): boolean => hasReadEmbeddedMetadata(song);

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
    // An online cover shown since before the v8 migration may have been picked by hand: it is kept like one.
    if (song.onlineMetadata?.matchMode === 'legacy' && song.useOnlineCover) return 'manual';
    // The user let this match replace the file's cover: it goes before the file's own while the switch allows it.
    if (online && song.onlineMetadata?.replacesLocalCover && song.onlineMetadata.coverUrl) return 'online';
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
 * name once what the song already has (including a stored strict match) is counted. A field shown from an older
 * loose match counts as missing: a strict search may replace it, and until one finds something it stays shown.
 * Empty for a song that must not be matched automatically, and for a record whose tags are not read yet.
 * With `replaceLocalCover` (the folder batch's option) a cover from the file counts as one to fill too.
 */
export const getLocalSongFieldsToFill = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
    settings: LocalSongFieldPlanSettings,
    options: LocalSongFillOptions = {},
): LocalSongPlannedField[] => {
    if (isLocalSongExcludedFromAutoMatch(song)) return [];
    if (!isLocalSongReadyForFieldPlan(song)) return [];
    const plan = resolveLocalSongFieldPlan(song, assignment, settings);
    return LOCAL_SONG_PLANNED_FIELDS.filter(field => settings[LOCAL_SONG_FIELD_SETTING[field]] && (
        isFillableFieldSource(plan[field]) || (field === 'cover' && options.replaceLocalCover === true && plan.cover === 'import')
    ));
};

/**
 * The song with its stored match no longer replacing the file's cover: for a dialog where the user picked the file's
 * cover, so the field plan does not switch the online one back in later.
 */
export const withoutLocalCoverReplacement = (song: LocalSong): LocalSong => {
    if (!song.onlineMetadata?.replacesLocalCover) return song;
    const { replacesLocalCover: _dropped, ...onlineMetadata } = song.onlineMetadata;
    return { ...song, onlineMetadata };
};

export interface LocalSongFillOptions {
    /** The match found may replace the file's own cover (stored as LocalSongOnlineMetadata.replacesLocalCover). */
    replaceLocalCover?: boolean;
    /** Only for this batch. A later background search must check the album again. */
    allowDifferentAlbum?: boolean;
}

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

/**
 * Only the targets that fill from the online match: an online value for a field, or the online cover. Used where a
 * write may only add (a strict match stored, a switch turned on), never take back what is shown.
 */
export const keepFillingTargets = (targets: LocalSongFieldTargets): LocalSongFieldTargets => ({
    ...(targets.title?.origin === 'auto-match' ? { title: targets.title } : {}),
    ...(targets.artists?.origin === 'auto-match' ? { artists: targets.artists } : {}),
    ...(targets.album?.origin === 'auto-match' ? { album: targets.album } : {}),
    ...(targets.useOnlineCover === true ? { useOnlineCover: true } : {}),
});

/**
 * For a song that has no assignment yet: the artist and album the targets leave out, from the file, so writing the
 * new assignment does not leave them empty.
 */
export const completeTargetsFromFile = (song: LocalSong, targets: LocalSongFieldTargets): LocalSongFieldTargets => ({
    ...targets,
    artists: targets.artists ?? { names: getImportedArtistNames(song), origin: 'import' },
    album: targets.album ?? { name: getImportedAlbumName(song), origin: 'import' },
});

/**
 * The fields writing these targets changes, compared the way the write compares (applyFieldTargets in
 * services/localLibraryFieldPlanWrites.ts, which asks this): the title by value and origin, the cover by which one is
 * shown, artists and album by origin, every target when the song has no assignment yet (one is written), and an
 * 'auto-match' field again when the online match was just replaced (`onlineChanged`).
 */
export const getChangedFieldTargets = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
    targets: LocalSongFieldTargets,
    onlineChanged = false,
): LocalSongPlannedField[] => {
    const resolves = (origin: 'import' | 'auto-match', currentOrigin: LocalLibraryAssignmentOrigin | undefined) => (
        !assignment || currentOrigin !== origin || (origin === 'auto-match' && onlineChanged)
    );
    const fields: LocalSongPlannedField[] = [];
    if (targets.title && (song.title !== targets.title.value || song.titleOrigin !== targets.title.origin)) fields.push('title');
    if (targets.artists && resolves(targets.artists.origin, assignment?.artistOrigin)) fields.push('artists');
    if (targets.album && resolves(targets.album.origin, assignment?.albumOrigin)) fields.push('album');
    if (targets.useOnlineCover !== undefined && Boolean(song.useOnlineCover) !== targets.useOnlineCover) fields.push('cover');
    return fields;
};

/** What a restore to the file's metadata sets: the plan with every switch off, completed from the file without an assignment. */
export const getFileMetadataRestoreTargets = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
    fields: readonly LocalSongPlannedField[] = LOCAL_SONG_PLANNED_FIELDS,
): LocalSongFieldTargets => {
    const targets = buildLocalSongFieldTargets(song, resolveLocalSongFieldPlan(song, assignment, LOCAL_SONG_FIELD_PLAN_ALL_OFF), fields);
    return assignment ? targets : completeTargetsFromFile(song, targets);
};

/**
 * The fields a restore to the file's metadata would change (restoreAutoMatchedFieldPlans in
 * services/localLibraryFieldPlanWrites.ts): its own targets compared as its write compares them, so this is non-empty
 * exactly when the restore changes a shown field of the song (it may also forget the stored match: see
 * isLocalSongRestorableToFile). Never a manual field; nothing of a record whose tags are not read yet,
 * which the restore leaves alone. Besides what automatic matching set, that takes in a song without an assignment
 * (the restore writes one from the file) and a title that no longer is its tag's.
 */
export const getAutoMatchedFieldsToRestore = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
): LocalSongPlannedField[] => (
    isLocalSongReadyForFieldPlan(song)
        ? getChangedFieldTargets(song, assignment, getFileMetadataRestoreTargets(song, assignment))
        : []
);

/**
 * Whether a migrated 'legacy' match is still what something shown stands on, so a restore must keep it: the song
 * shows its online cover (resolveCover keeps that cover as picked by hand, and the match holds its address), the
 * migration carried over fields taken from the match ('manual-match', the old "use online metadata"), or the song has
 * no cover of its own and a collection's cover falls back to the match's (localCollectionCover.ts and the grid views).
 */
const isLegacyMatchInUse = (song: LocalSong, assignment: LocalSongFieldPlanAssignment | undefined): boolean => (
    Boolean(song.useOnlineCover)
    || song.titleOrigin === 'manual-match'
    || assignment?.artistOrigin === 'manual-match'
    || assignment?.albumOrigin === 'manual-match'
    || (!song.localCoverAssetId && Boolean(song.onlineMetadata?.coverUrl))
);

/**
 * Whether a restore of every field forgets this song's stored online match: one automatic matching took ('strict', or
 * the loose 'auto' of earlier versions), and a migrated 'legacy' one that nothing shown stands on any more
 * (isLegacyMatchInUse). A match picked in a dialog ('manual') stays: the manual fields and the cover the user chose
 * stand on it. Nothing of a record whose tags are not read yet, which the restore leaves alone.
 */
export const hasAutoMatchToForget = (song: LocalSong, assignment: LocalSongFieldPlanAssignment | undefined): boolean => {
    if (!isLocalSongReadyForFieldPlan(song)) return false;
    const matchMode = song.onlineMetadata?.matchMode;
    if (matchMode === 'legacy') return !isLegacyMatchInUse(song, assignment);
    return matchMode === 'strict' || matchMode === 'auto';
};

/**
 * Whether the restore to the file's metadata has anything to do for this song: a field to take back
 * (getAutoMatchedFieldsToRestore), or only a stored match to forget (hasAutoMatchToForget).
 */
export const isLocalSongRestorableToFile = (
    song: LocalSong,
    assignment: LocalSongFieldPlanAssignment | undefined,
): boolean => getAutoMatchedFieldsToRestore(song, assignment).length > 0 || hasAutoMatchToForget(song, assignment);

/**
 * The song with its stored online match forgotten and marked so ('restored'): no automatic search takes it again on
 * its own (the match would just be found and filled in again); one asked for by hand ("match all missing") or a changed
 * file still searches. The lyric match fields stay. Shared by the restore and "don't use online data".
 */
export const forgetOnlineMatch = (song: LocalSong, now: number): LocalSong => {
    const { onlineMetadata: _forgotten, ...rest } = song;
    return { ...rest, metadataMatchState: { attemptedAt: now, result: 'restored' } };
};
