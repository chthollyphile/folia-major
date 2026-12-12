import type { LocalSong } from '../types';
import type {
    LocalLibraryAssignment,
    LocalLibraryEntity,
    LocalSongMetadataMatchState,
    LocalSongOnlineMetadata,
} from '../types/localLibrary';
import {
    LOCAL_SONG_PLANNED_FIELDS,
    buildLocalSongFieldTargets,
    resolveLocalSongFieldPlan,
    type LocalSongFieldPlanSettings,
    type LocalSongFieldTargets,
    type LocalSongPlannedField,
} from '../utils/localSongFieldPlan';
import { appDatabase } from './appDatabase';
import { resolveEntityNames } from './localLibraryCatalogInternals';
import { sanitizeLocalSongForStorage } from './repositories/localSongRepository';

// src/services/localLibraryFieldPlanWrites.ts
// Writes a local song's shown fields (title, artist and album assignment, which cover) from its field plan
// (utils/localSongFieldPlan.ts), each in one Dexie transaction against the latest record. Every automatic change of
// those fields goes through here: the online fill, a switch turned off, a restore, a changed file. The match dialogs
// write through applyMatchedMetadata instead (localLibraryCatalogService.ts) and record their choice as manual.

/** A song whose cover switched between its own and the online one: the per-song cover cache has to follow. */
export interface LocalSongCoverChange {
    songId: string;
    useOnlineCover: boolean;
    coverUrl?: string;
}

export interface LocalSongFieldPlanWriteResult {
    changedSongIds: string[];
    coverChanges: LocalSongCoverChange[];
}

const PLAN_TABLES = () => [appDatabase.local_music, appDatabase.local_library_entities, appDatabase.local_library_assignments];

const ALL_OFF: LocalSongFieldPlanSettings = {
    autoMatchTitle: false,
    autoMatchArtists: false,
    autoMatchAlbum: false,
    autoMatchCover: false,
};

interface FieldWriteContext {
    entities: LocalLibraryEntity[];
    /** The online match was just replaced: re-resolve fields already shown from it. */
    onlineChanged: boolean;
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
): { song?: LocalSong; assignment?: LocalLibraryAssignment; coverChange?: LocalSongCoverChange } => {
    let nextSong: LocalSong | undefined;
    let nextAssignment: LocalLibraryAssignment | undefined;
    const base: LocalLibraryAssignment = current ?? {
        songId: song.id,
        artistEntityIds: [],
        artistOrigin: 'import',
        albumOrigin: 'import',
        updatedAt: Date.now(),
    };

    if (targets.title && (song.title !== targets.title.value || song.titleOrigin !== targets.title.origin)) {
        nextSong = { ...song, title: targets.title.value, titleOrigin: targets.title.origin };
    }
    if (targets.useOnlineCover !== undefined && Boolean(song.useOnlineCover) !== targets.useOnlineCover) {
        nextSong = { ...(nextSong ?? song), useOnlineCover: targets.useOnlineCover };
    }

    const resolves = (origin: 'import' | 'auto-match', currentOrigin: LocalLibraryAssignment['artistOrigin']) => (
        !current
        || currentOrigin !== origin
        || (origin === 'auto-match' && context.onlineChanged)
    );
    if (targets.artists && resolves(targets.artists.origin, base.artistOrigin)) {
        nextAssignment = {
            ...(nextAssignment ?? base),
            artistEntityIds: resolveEntityNames(context.entities, 'artist', targets.artists.names, base.artistEntityIds),
            artistOrigin: targets.artists.origin,
        };
    }
    if (targets.album && resolves(targets.album.origin, base.albumOrigin)) {
        const albumName = targets.album.name;
        nextAssignment = {
            ...(nextAssignment ?? base),
            albumEntityId: albumName
                ? resolveEntityNames(context.entities, 'album', [albumName], base.albumEntityId ? [base.albumEntityId] : [])[0]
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

/** Writes the changed songs, assignments and the entities created on the way; call inside the transaction. */
const persistFieldWrites = async (
    writes: Array<ReturnType<typeof applyFieldTargets> & { songId: string; forceSong?: LocalSong }>,
    entities: LocalLibraryEntity[],
    knownEntityCount: number,
): Promise<LocalSongFieldPlanWriteResult> => {
    const songs = writes.flatMap(write => {
        const song = write.song ?? write.forceSong;
        return song ? [sanitizeLocalSongForStorage(song)] : [];
    });
    const assignments = writes.flatMap(write => (write.assignment ? [write.assignment] : []));
    const created = entities.slice(knownEntityCount);
    await Promise.all([
        songs.length > 0 ? appDatabase.local_music.bulkPut(songs) : Promise.resolve(),
        assignments.length > 0 ? appDatabase.local_library_assignments.bulkPut(assignments) : Promise.resolve(),
        created.length > 0 ? appDatabase.local_library_entities.bulkPut(created) : Promise.resolve(),
    ]);
    return {
        changedSongIds: writes.filter(write => write.song || write.assignment || write.forceSong).map(write => write.songId),
        coverChanges: writes.flatMap(write => (write.coverChange ? [write.coverChange] : [])),
    };
};

const readSongsAndAssignments = async (songIds: readonly string[] | 'all') => {
    if (songIds === 'all') {
        const [songs, assignments] = await Promise.all([
            appDatabase.local_music.toArray(),
            appDatabase.local_library_assignments.toArray(),
        ]);
        const bySongId = new Map(assignments.map(assignment => [assignment.songId, assignment]));
        return songs.map(song => ({ song, assignment: bySongId.get(song.id) }));
    }
    const ids = Array.from(new Set(songIds));
    const [songs, assignments] = await Promise.all([
        appDatabase.local_music.bulkGet(ids),
        appDatabase.local_library_assignments.bulkGet(ids),
    ]);
    return songs.flatMap((song, index) => (song ? [{ song, assignment: assignments[index] }] : []));
};

/**
 * Re-plans the given fields of the given songs under the given switches and writes what differs. Used when a switch
 * is turned off or on (only that field), when a file changed (all fields), and by the restore below.
 */
export const reconcileLocalSongFieldPlans = async (
    songIds: readonly string[] | 'all',
    settings: LocalSongFieldPlanSettings,
    fields: readonly LocalSongPlannedField[] = LOCAL_SONG_PLANNED_FIELDS,
): Promise<LocalSongFieldPlanWriteResult> => {
    if (songIds !== 'all' && songIds.length === 0) return { changedSongIds: [], coverChanges: [] };
    return await appDatabase.transaction('rw', PLAN_TABLES(), async () => {
        const [records, entities] = await Promise.all([
            readSongsAndAssignments(songIds),
            appDatabase.local_library_entities.toArray(),
        ]);
        const knownEntityCount = entities.length;
        const context: FieldWriteContext = { entities, onlineChanged: false };
        const writes = records.map(({ song, assignment }) => {
            const plan = resolveLocalSongFieldPlan(song, assignment, settings);
            return { songId: song.id, ...applyFieldTargets(song, assignment, buildLocalSongFieldTargets(song, plan, fields), context) };
        });
        return await persistFieldWrites(writes, entities, knownEntityCount);
    });
};

/**
 * Puts the file's own values back where an automatic match had set them: artist and album assignments and titles of
 * origin 'auto-match', and a cover switched to the online one automatically. Manual changes stay; noAutoMatch is not
 * set and the stored online match is kept. A field whose file value is only the file name may be filled again later,
 * but only when the user starts a fill (a switch turned on, "match all missing") or the file changes.
 */
export const restoreAutoMatchedFieldPlans = async (
    songIds: readonly string[] | 'all',
    fields: readonly LocalSongPlannedField[] = LOCAL_SONG_PLANNED_FIELDS,
): Promise<LocalSongFieldPlanWriteResult> => reconcileLocalSongFieldPlans(songIds, ALL_OFF, fields);

export type AutoMatchedOnlineMetadata = Omit<LocalSongOnlineMetadata, 'matchMode' | 'matchedAt'>;

export type ApplyAutoMatchedOnlineMetadataResult =
    | { status: 'applied'; changed: boolean; coverChange?: LocalSongCoverChange }
    | { status: 'skipped' };

/**
 * Stores an automatically accepted online match and fills what the plan lets it fill. Decided on the latest record
 * inside the transaction, not on the copy the search started from: a song marked instrumental, set to its own data or
 * matched by hand meanwhile is left alone, and a local cover found meanwhile keeps the online one out.
 */
export const applyAutoMatchedOnlineMetadata = async (
    songId: string,
    metadata: AutoMatchedOnlineMetadata,
    settings: LocalSongFieldPlanSettings,
    now = Date.now(),
): Promise<ApplyAutoMatchedOnlineMetadataResult> => appDatabase.transaction('rw', PLAN_TABLES(), async () => {
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    if (!song || song.markedPureMusic || song.noAutoMatch || song.onlineMetadata?.matchMode === 'manual') {
        return { status: 'skipped' } as const;
    }
    const matched: LocalSong = {
        ...song,
        onlineMetadata: { ...metadata, matchMode: 'auto', matchedAt: now },
        metadataMatchState: { attemptedAt: now, result: 'matched' },
    };
    const entities = await appDatabase.local_library_entities.toArray();
    const knownEntityCount = entities.length;
    const plan = resolveLocalSongFieldPlan(matched, assignment, settings);
    const write = applyFieldTargets(matched, assignment, buildLocalSongFieldTargets(matched, plan), { entities, onlineChanged: true });
    await persistFieldWrites([{ songId, ...write, forceSong: matched }], entities, knownEntityCount);
    return { status: 'applied', changed: Boolean(write.song || write.assignment), coverChange: write.coverChange } as const;
});

/**
 * Records the outcome of an automatic search that found nothing or failed, worked out from the state stored now (a
 * failure counts on from the last one); the song's fields are not touched.
 */
export const recordLocalSongMetadataMatchState = async (
    songId: string,
    next: (previous: LocalSongMetadataMatchState | undefined) => LocalSongMetadataMatchState,
): Promise<void> => {
    await appDatabase.transaction('rw', [appDatabase.local_music], async () => {
        const song = await appDatabase.local_music.get(songId);
        if (!song) return;
        await appDatabase.local_music.put(sanitizeLocalSongForStorage({ ...song, metadataMatchState: next(song.metadataMatchState) }));
    });
};

/** The fields a lyric match writes. Nothing else of the song is touched by it. */
export type LocalSongLyricPatch = Partial<Pick<
    LocalSong,
    | 'matchedLyrics'
    | 'matchedIsPureMusic'
    | 'matchedLyricsSongId'
    | 'matchedLyricsSource'
    | 'matchedLyricsProviderPlatform'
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
