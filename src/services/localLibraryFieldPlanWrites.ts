import type { LocalSong } from '../types';
import type {
    LocalLibraryAssignment,
    LocalLibraryEntity,
    LocalSongMetadataMatchState,
    LocalSongOnlineMetadata,
} from '../types/localLibrary';
import {
    LOCAL_SONG_FIELD_PLAN_ALL_OFF,
    LOCAL_SONG_PLANNED_FIELDS,
    buildLocalSongFieldTargets,
    canFillFromOnlineMetadata,
    completeTargetsFromFile,
    forgetOnlineMatch,
    getChangedFieldTargets,
    getLocalSongFieldsToFill,
    hasAutoMatchToForget,
    hasLocalCoverForPlan,
    isLocalSongExcludedFromAutoMatch,
    isLocalSongReadyForFieldPlan,
    keepFillingTargets,
    resolveLocalSongFieldPlan,
    type LocalSongFieldPlanSettings,
    type LocalSongFieldTargets,
    type LocalSongFillOptions,
    type LocalSongPlannedField,
} from '../utils/localSongFieldPlan';
import { getImportedAlbumName, normalizeLocalLibraryName } from '../utils/localLibraryNames';
import { appDatabase } from './appDatabase';
import {
    emptyFieldPlanEntityLookup,
    fieldPlanEntityNeedsReads,
    prefetchFieldPlanEntityLookup,
    type FieldPlanEntityLookup,
    type FieldPlanEntityNeeds,
} from './localLibraryFieldPlanLookup';
import { sanitizeLocalSongForStorage } from './repositories/localSongRepository';

// src/services/localLibraryFieldPlanWrites.ts
// Writes a local song's shown fields (title, artist and album assignment, which cover) from its field plan
// (utils/localSongFieldPlan.ts), in Dexie transactions against the latest records. Every automatic change of
// those fields goes through here: the online fill, a switch turned off or on, a restore, a changed file. The match
// dialogs write through applyMatchedMetadata instead (localLibraryCatalogService.ts) and record their choice as manual.
//
// Records whose tags are not read yet (mid-scan) are never planned: see
// isLocalSongReadyForFieldPlan. Library-wide writes go in batches, one transaction each, with the entities a batch
// needs read by index (localLibraryFieldPlanLookup.ts) and the main thread given back between batches.

/**
 * A song whose cover switched between its own and the online one, or whose online cover moved to another address:
 * the per-song cover cache has to follow.
 */
export interface LocalSongCoverChange {
    songId: string;
    useOnlineCover: boolean;
    coverUrl?: string;
}

export interface LocalSongFieldPlanWriteResult {
    changedSongIds: string[];
    coverChanges: LocalSongCoverChange[];
}

/**
 * 'full' writes whatever the plan says, taking back online values the plan no longer allows (a switch turned off, a
 * restore, a changed file). 'fill' only adds online values where the plan allows them and takes nothing back (a
 * switch turned on): a field shown from an older match stays until a strict match replaces it.
 */
export type LocalSongFieldPlanWriteMode = 'full' | 'fill';

const PLAN_TABLES = () => [appDatabase.local_music, appDatabase.local_library_entities, appDatabase.local_library_assignments];

/** Songs per transaction for library-wide writes. */
export const FIELD_PLAN_BATCH_SIZE = 200;

const yieldToMainThread = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

interface FieldWriteContext {
    lookup: FieldPlanEntityLookup;
    /** The online match was just replaced: re-resolve fields already shown from it. */
    onlineChanged: boolean;
}

interface FieldWrite {
    songId: string;
    song?: LocalSong;
    assignment?: LocalLibraryAssignment;
    coverChange?: LocalSongCoverChange;
    /** Written even when no field changed (a stored match). */
    forceSong?: LocalSong;
}

/**
 * Applies the targets to one song and its assignment in memory; returns what changed (nothing when the record already
 * matches). A field the import catalog already owns ('import' before and after) is left to it.
 */
const applyFieldTargets = (
    song: LocalSong,
    current: LocalLibraryAssignment | undefined,
    targets: LocalSongFieldTargets,
    context: FieldWriteContext,
): Omit<FieldWrite, 'songId' | 'forceSong'> => {
    let nextSong: LocalSong | undefined;
    let nextAssignment: LocalLibraryAssignment | undefined;
    const base: LocalLibraryAssignment = current ?? {
        songId: song.id,
        artistEntityIds: [],
        artistOrigin: 'import',
        albumOrigin: 'import',
        updatedAt: Date.now(),
    };

    // Which fields change is decided once, in getChangedFieldTargets: the restore's "anything to take back?" asks it too.
    const changed = new Set(getChangedFieldTargets(song, current, targets, context.onlineChanged));
    if (targets.title && changed.has('title')) {
        nextSong = { ...song, title: targets.title.value, titleOrigin: targets.title.origin };
    }
    if (targets.useOnlineCover !== undefined && changed.has('cover')) {
        nextSong = { ...(nextSong ?? song), useOnlineCover: targets.useOnlineCover };
    }
    if (targets.artists && changed.has('artists')) {
        nextAssignment = {
            ...(nextAssignment ?? base),
            artistEntityIds: context.lookup.resolve('artist', targets.artists.names, base.artistEntityIds),
            artistOrigin: targets.artists.origin,
        };
    }
    if (targets.album && changed.has('album')) {
        const albumName = targets.album.name;
        nextAssignment = {
            ...(nextAssignment ?? base),
            albumEntityId: albumName
                ? context.lookup.resolve('album', [albumName], base.albumEntityId ? [base.albumEntityId] : [])[0]
                : undefined,
            albumOrigin: targets.album.origin,
        };
    }
    if (nextAssignment) nextAssignment = { ...nextAssignment, updatedAt: Date.now() };

    const coverChange = nextSong && Boolean(nextSong.useOnlineCover) !== Boolean(song.useOnlineCover)
        ? { songId: song.id, useOnlineCover: Boolean(nextSong.useOnlineCover), coverUrl: nextSong.onlineMetadata?.coverUrl }
        : undefined;
    return { song: nextSong, assignment: nextAssignment, coverChange };
};

/** The names the targets may resolve and the entity ids the current assignments hold. */
const collectEntityNeeds = (
    items: ReadonlyArray<{ assignment?: LocalLibraryAssignment; targets: LocalSongFieldTargets }>,
): FieldPlanEntityNeeds => {
    const needs: FieldPlanEntityNeeds = { names: [], entityIds: [] };
    items.forEach(({ assignment, targets }) => {
        targets.artists?.names.forEach(name => needs.names.push({ kind: 'artist', name }));
        if (targets.album?.name) needs.names.push({ kind: 'album', name: targets.album.name });
        if (assignment) {
            needs.entityIds.push(...assignment.artistEntityIds);
            if (assignment.albumEntityId) needs.entityIds.push(assignment.albumEntityId);
        }
    });
    return needs;
};

/** Writes the changed songs, assignments and the entities created on the way; call inside the transaction. */
const persistFieldWrites = async (
    writes: FieldWrite[],
    created: readonly LocalLibraryEntity[],
): Promise<LocalSongFieldPlanWriteResult> => {
    const songs = writes.flatMap(write => {
        const song = write.song ?? write.forceSong;
        return song ? [sanitizeLocalSongForStorage(song)] : [];
    });
    const assignments = writes.flatMap(write => (write.assignment ? [write.assignment] : []));
    if (songs.length > 0) await appDatabase.local_music.bulkPut(songs);
    if (assignments.length > 0) await appDatabase.local_library_assignments.bulkPut(assignments);
    if (created.length > 0) await appDatabase.local_library_entities.bulkPut([...created]);
    return {
        changedSongIds: writes.filter(write => write.song || write.assignment || write.forceSong).map(write => write.songId),
        coverChanges: writes.flatMap(write => (write.coverChange ? [write.coverChange] : [])),
    };
};

const decideTargets = (
    song: LocalSong,
    assignment: LocalLibraryAssignment | undefined,
    settings: LocalSongFieldPlanSettings,
    fields: readonly LocalSongPlannedField[],
    mode: LocalSongFieldPlanWriteMode,
): LocalSongFieldTargets => {
    const planned = buildLocalSongFieldTargets(song, resolveLocalSongFieldPlan(song, assignment, settings), fields);
    const targets = mode === 'fill' ? keepFillingTargets(planned) : planned;
    return assignment ? targets : completeTargetsFromFile(song, targets);
};

interface FieldPlanWriteOptions {
    mode: LocalSongFieldPlanWriteMode;
    /** The restore of every field: automatic matches are forgotten too, in the same transaction (hasAutoMatchToForget). */
    forgetAutoMatchesAt?: number;
    /** Called with each batch's songs right before its transaction is opened, in the same task. */
    beforeBatch?: (songIds: readonly string[]) => void;
}

/** Plans and writes one batch of songs in one transaction. */
const writeFieldPlanBatch = (
    songIds: readonly string[],
    settings: LocalSongFieldPlanSettings,
    fields: readonly LocalSongPlannedField[],
    options: FieldPlanWriteOptions,
): Promise<LocalSongFieldPlanWriteResult> => appDatabase.transaction('rw', PLAN_TABLES(), async () => {
    const [songs, assignments] = await Promise.all([
        appDatabase.local_music.bulkGet([...songIds]),
        appDatabase.local_library_assignments.bulkGet([...songIds]),
    ]);
    const items = songs.flatMap((song, position) => {
        if (!song || !isLocalSongReadyForFieldPlan(song)) return [];
        const assignment = assignments[position];
        return [{ song, assignment, targets: decideTargets(song, assignment, settings, fields, options.mode) }];
    });
    const needs = collectEntityNeeds(items);
    const lookup = fieldPlanEntityNeedsReads(needs) ? await prefetchFieldPlanEntityLookup(needs) : emptyFieldPlanEntityLookup();
    const context: FieldWriteContext = { lookup, onlineChanged: false };
    const forgetAt = options.forgetAutoMatchesAt;
    const writes = items.map(({ song, assignment, targets }) => {
        const write = applyFieldTargets(song, assignment, targets, context);
        const written = write.song ?? song;
        return forgetAt !== undefined && hasAutoMatchToForget(written, write.assignment ?? assignment)
            ? { songId: song.id, ...write, song: forgetOnlineMatch(written, forgetAt) }
            : { songId: song.id, ...write };
    });
    return await persistFieldWrites(writes, lookup.created);
});

/** Library-wide, in batches of FIELD_PLAN_BATCH_SIZE songs, one transaction each. */
const writeFieldPlans = async (
    songIds: readonly string[] | 'all',
    settings: LocalSongFieldPlanSettings,
    fields: readonly LocalSongPlannedField[],
    options: FieldPlanWriteOptions,
): Promise<LocalSongFieldPlanWriteResult> => {
    const ids = songIds === 'all'
        ? await appDatabase.local_music.toCollection().primaryKeys()
        : Array.from(new Set(songIds));
    const result: LocalSongFieldPlanWriteResult = { changedSongIds: [], coverChanges: [] };
    for (let offset = 0; offset < ids.length; offset += FIELD_PLAN_BATCH_SIZE) {
        if (offset > 0) await yieldToMainThread();
        const batchIds = ids.slice(offset, offset + FIELD_PLAN_BATCH_SIZE);
        options.beforeBatch?.(batchIds);
        const batch = await writeFieldPlanBatch(batchIds, settings, fields, options);
        result.changedSongIds.push(...batch.changedSongIds);
        result.coverChanges.push(...batch.coverChanges);
    }
    return result;
};

/**
 * Re-plans the given fields of the given songs under the given switches and writes what differs. Used when a switch
 * is turned off ('full', that field) or on ('fill', that field), when a file changed ('full', all fields), and by the
 * restore below. Library-wide, it goes in batches of FIELD_PLAN_BATCH_SIZE songs, one transaction each.
 */
export const reconcileLocalSongFieldPlans = async (
    songIds: readonly string[] | 'all',
    settings: LocalSongFieldPlanSettings,
    fields: readonly LocalSongPlannedField[] = LOCAL_SONG_PLANNED_FIELDS,
    options: { mode?: LocalSongFieldPlanWriteMode } = {},
): Promise<LocalSongFieldPlanWriteResult> => writeFieldPlans(songIds, settings, fields, { mode: options.mode ?? 'full' });

/**
 * Puts the file's own values back where an automatic match had set them: artist and album assignments and titles of
 * origin 'auto-match', and a cover switched to the online one automatically. Manual changes stay; noAutoMatch is not
 * set. Restoring every field (no `fields`, or all four) also forgets the stored match automatic matching took, in the
 * same transaction (hasAutoMatchToForget, forgetOnlineMatch): a switch turned on later has no match to fill from, and
 * the song, marked 'restored', is not searched again on its own. It is searched again only when the user asks
 * ("match all missing") or the file changes. A match picked by hand stays. Such a song counts as changed even when no
 * shown field did. Restoring only some fields forgets nothing: the others still show the match.
 * `beforeBatch` is called with each batch's songs right before its transaction opens, in the same task (the fill lets
 * go of them there: a run that started reading one before then cannot write after).
 */
export const restoreAutoMatchedFieldPlans = async (
    songIds: readonly string[] | 'all',
    fields: readonly LocalSongPlannedField[] = LOCAL_SONG_PLANNED_FIELDS,
    options: { beforeBatch?: (songIds: readonly string[]) => void } = {},
): Promise<LocalSongFieldPlanWriteResult> => writeFieldPlans(songIds, LOCAL_SONG_FIELD_PLAN_ALL_OFF, fields, {
    mode: 'full',
    beforeBatch: options.beforeBatch,
    forgetAutoMatchesAt: LOCAL_SONG_PLANNED_FIELDS.every(field => fields.includes(field)) ? Date.now() : undefined,
});

export type AutoMatchedOnlineMetadata = Omit<LocalSongOnlineMetadata, 'matchMode' | 'matchedAt' | 'fileSignature' | 'replacesLocalCover'>;

export type ApplyAutoMatchedOnlineMetadataResult =
    | { status: 'applied'; changed: boolean; coverChange?: LocalSongCoverChange }
    | { status: 'skipped' };

/**
 * Stores a match the strict automatic acceptance took, or a near one the user confirmed (matchMode 'strict', for the
 * file as it is now), and fills what the plan lets it fill; it never takes back a shown value. Decided on the latest
 * record inside the transaction, not on the copy the search started from: a song marked instrumental, set to its own
 * data, matched by hand or not yet re-read meanwhile is left alone, and a local cover found meanwhile keeps the online
 * one out unless the match replaces the file's cover (replacesLocalCover: asked for now, or kept from the match it
 * replaces). Once `signal` is aborted (the run was cancelled, or the song restored) nothing is written: it is checked
 * inside the transaction, right before the writes, so a restore that aborted it and then wrote its own transaction
 * always wins.
 */
export const applyAutoMatchedOnlineMetadata = async (
    songId: string,
    metadata: AutoMatchedOnlineMetadata,
    settings: LocalSongFieldPlanSettings,
    now = Date.now(),
    options: { signal?: AbortSignal; searchedSignature?: string } & LocalSongFillOptions = {},
): Promise<ApplyAutoMatchedOnlineMetadataResult> => appDatabase.transaction('rw', PLAN_TABLES(), async () => {
    const skipped = { status: 'skipped' } as const;
    if (options.signal?.aborted) return skipped;
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    if (!song || isLocalSongExcludedFromAutoMatch(song)) return skipped;
    if (!isLocalSongReadyForFieldPlan(song)) return skipped;
    if ('searchedSignature' in options && options.searchedSignature !== song.fileSignature) return skipped;
    const coverOnly = options.replaceLocalCover && hasLocalCoverForPlan(song)
        && getLocalSongFieldsToFill(song, assignment, settings).length === 0;
    // A search may fall back to the same recording on another release. Keep the approved picture
    // across those matches, even while the cover switch temporarily hides it.
    const previous = canFillFromOnlineMetadata(song) ? song.onlineMetadata : undefined;
    const previousCover = previous?.replacesLocalCover ? previous.coverUrl : undefined;
    const wantsReplacement = hasLocalCoverForPlan(song) && (previousCover || (options.replaceLocalCover && settings.autoMatchCover));
    let replacement: string | undefined;
    if (wantsReplacement && metadata.coverUrl) {
        const album = assignment?.albumEntityId
            ? (await appDatabase.local_library_entities.get(assignment.albumEntityId))?.displayName
            : getImportedAlbumName(song);
        if (!album || (options.replaceLocalCover && options.allowDifferentAlbum)
            || normalizeLocalLibraryName(album) === normalizeLocalLibraryName(metadata.album?.name ?? '')) {
            replacement = metadata.coverUrl;
        }
    }
    // A cover-only retry must not replace a previous match's credits or report a fill for a rejected picture.
    if (coverOnly && !replacement) return { status: 'applied', changed: false } as const;
    const approvedCover = replacement ?? previousCover;
    const matched = withShownCoverKept(song, {
        ...song,
        onlineMetadata: {
            ...(coverOnly && previous ? previous : metadata),
            matchMode: 'strict',
            matchedAt: now,
            fileSignature: song.fileSignature,
            ...(approvedCover ? { replacesLocalCover: true, coverUrl: approvedCover } : {}),
        },
        metadataMatchState: { attemptedAt: now, result: 'matched' },
    }, assignment, settings);
    const targets = decideTargets(matched, assignment, settings, coverOnly ? ['cover'] : LOCAL_SONG_PLANNED_FIELDS, 'fill');
    const needs = collectEntityNeeds([{ assignment, targets }]);
    const lookup = fieldPlanEntityNeedsReads(needs) ? await prefetchFieldPlanEntityLookup(needs) : emptyFieldPlanEntityLookup();
    if (options.signal?.aborted) return skipped;
    const write = applyFieldTargets(matched, assignment, targets, { lookup, onlineChanged: true });
    await persistFieldWrites([{ songId, ...write, forceSong: matched }], lookup.created);
    const coverChange = write.coverChange ?? coverPictureChange(song, write.song ?? matched);
    return { status: 'applied', changed: Boolean(write.song || write.assignment || coverChange), coverChange } as const;
});

/**
 * A shown online cover stays as it is unless the new match may fill the cover with a picture of its own: when the
 * match has no cover, the shown one counts as picked (resolveCover: an online cover shown since before the v8
 * migration), or the plan does not let the match supply the cover (the cover switch is off), the stored match keeps
 * the cover address the song shows.
 */
const withShownCoverKept = (
    song: LocalSong,
    matched: LocalSong,
    assignment: LocalLibraryAssignment | undefined,
    settings: LocalSongFieldPlanSettings,
): LocalSong => {
    const shownCoverUrl = song.useOnlineCover ? song.onlineMetadata?.coverUrl : undefined;
    if (!shownCoverUrl || !matched.onlineMetadata) return matched;
    const replaces = Boolean(matched.onlineMetadata.coverUrl)
        && resolveLocalSongFieldPlan(song, assignment, settings).cover !== 'manual'
        && resolveLocalSongFieldPlan(matched, assignment, settings).cover === 'online';
    if (replaces) return matched;
    return { ...matched, onlineMetadata: { ...matched.onlineMetadata, coverUrl: shownCoverUrl } };
};

/** The song kept showing an online cover but at another address: the per-song cover cache holds the old picture. */
const coverPictureChange = (before: LocalSong, after: LocalSong): LocalSongCoverChange | undefined => (
    before.useOnlineCover && after.useOnlineCover && before.onlineMetadata?.coverUrl !== after.onlineMetadata?.coverUrl
        ? { songId: after.id, useOnlineCover: true, coverUrl: after.onlineMetadata?.coverUrl }
        : undefined
);

/**
 * Records the outcome of an automatic search that found nothing or failed, worked out from the state stored now (a
 * failure counts on from the last one; undefined forgets the state); the song's fields are not touched. Nothing is written once `signal` is aborted,
 * nor for a record whose tags are not read (yet): what was searched for was not what its tags say.
 */
export const recordLocalSongMetadataMatchState = (
    songId: string,
    next: (previous: LocalSongMetadataMatchState | undefined) => LocalSongMetadataMatchState | undefined,
    options: { signal?: AbortSignal; searchedSignature?: string } = {},
): Promise<boolean> => (
    // Whether it wrote: false when aborted, or when the song is gone or not ready for a field plan.
    appDatabase.transaction('rw', [appDatabase.local_music], async () => {
        if (options.signal?.aborted) return false;
        const song = await appDatabase.local_music.get(songId);
        if (!song || options.signal?.aborted || !isLocalSongReadyForFieldPlan(song)) return false;
        if ('searchedSignature' in options && options.searchedSignature !== song.fileSignature) return false;
        await appDatabase.local_music.put(sanitizeLocalSongForStorage({ ...song, metadataMatchState: next(song.metadataMatchState) }));
        return true;
    })
);

/** The fields a lyric match writes. Nothing else of the song is touched by it. */
export type LocalSongLyricPatch = Partial<Pick<
    LocalSong,
    | 'matchedLyrics'
    | 'matchedIsPureMusic'
    | 'matchedLyricsSongId'
    | 'matchedLyricsSource'
    | 'matchedLyricsProviderPlatform'
    | 'lyricSearchMisses'
    | 'markedPureMusic'
    | 'lyricsSource'
>>;

/**
 * Writes a lyric match onto the latest record. `skipIfMarkedPureMusic` is for automatic matches: a song the user marked
 * instrumental while the match ran is left as it is.
 */
export const patchLocalSongLyricMatch = async (
    songId: string,
    patch: LocalSongLyricPatch,
    options: { skipIfMarkedPureMusic?: boolean } = {},
): Promise<LocalSong | undefined> => appDatabase.transaction('rw', [appDatabase.local_music], async () => {
    const song = await appDatabase.local_music.get(songId);
    if (!song) return undefined;
    if (options.skipIfMarkedPureMusic && song.markedPureMusic) return song;
    const updated: LocalSong = { ...song, ...patch };
    await appDatabase.local_music.put(sanitizeLocalSongForStorage(updated));
    return updated;
});
