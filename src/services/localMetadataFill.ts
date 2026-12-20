import type { LocalSong } from '../types';
import type { LocalLibraryAssignment, LocalSongMetadataMatchState } from '../types/localLibrary';
import {
    getLocalSongFieldsToFill,
    LOCAL_SONG_FIELD_SETTING,
    LOCAL_SONG_PLANNED_FIELDS,
    type LocalSongPlannedField,
} from '../utils/localSongFieldPlan';
import {
    getLocalSongAutoMatchSettings,
    useLocalLibrarySettingsStore,
    type LocalLibrarySettingsState,
} from '../stores/useLocalLibrarySettingsStore';
import { appDatabase } from './appDatabase';
import { participants } from './onlineMusic/crossSource';
import { removeCachedCover } from './coverCache';
import {
    reconcileLocalSongFieldPlans,
    recordLocalSongMetadataMatchState,
    restoreAutoMatchedFieldPlans,
} from './localLibraryFieldPlanWrites';
import { isLocalMetadataAutoMatchEnabled } from './onlineMetadataSearchService';
import { fillLocalSongMetadataOnline } from './localSongMetadataMatchService';
import { autoMatchedCoverLane, BACKGROUND_COVER_OWNER } from './localMetadataCoverDownloads';
import {
    createLocalMetadataFillQueue,
    LOCAL_METADATA_FILL_MAX_FAILURES,
    LOCAL_METADATA_FILL_RETRY_BASE_MS,
    type LocalMetadataFillForgiven,
    type LocalMetadataFillProgress,
    type LocalMetadataFillResult,
} from './localMetadataFillQueue';
import { notifyLocalMusicUpdated, notifyLocalSongMatchStored, notifyLocalSongsPatched } from './localMusicEvents';
import { forgetLocalSongLyricSearchMisses } from './localLyricSearchStop';

// src/services/localMetadataFill.ts
// The background metadata fill of local songs: one app-wide queue (localMetadataFillQueue.ts) that searches online for
// the songs missing a field whose switch is on and fills only those gaps. Songs are queued when their file is new or
// changed (after a scan has read its tags), when a switch is turned on, and by "match all missing"; never just because
// the app was upgraded. The next songs to play are put at the front of the queue (prioritizeLocalMetadataFill). A
// switch turned off puts that field back to the file's value wherever a match had set it.
//
// A run lets go of its slot once the match is written: the cover it switched the song to is downloaded in the cover
// lane (localMetadataCoverDownloads.ts), unless more than COVER_BACKLOG covers already wait there, when the run holds
// its slot until they have thinned out (the searches cannot pile up covers without end). Stopping the fill stops its
// covers; a restore, every switch off, the cover switch off and a changed file stop the covers of the songs concerned,
// whoever asked for them (a folder batch too): none of those may still write a picture.
//
// The views hear of filled songs in batches (LOCAL_SONGS_PATCHED_EVENT with their ids, at most every
// PATCH_NOTIFY_DELAY_MS or PATCH_NOTIFY_EVERY songs; a song again once its cover is cached), and once in full when the
// queue and the cover lane have both run dry after changing any.
// A restore lets go of the songs it restores first, and again right before each batch it writes, so no run in flight
// writes over it (the runs check their signal inside each write's transaction). An ask, forced or not, that read songs
// before a restore leaves them out (noteRestoreOf), and a run asks its song again on the latest record. Model:
// test/formal/localMetadataFillWrites.model.test.ts.

/** Songs whose fill changed something, collected until the views are told. */
const PATCH_NOTIFY_EVERY = 25;
const PATCH_NOTIFY_DELAY_MS = 1500;
const patchedSongIds = new Set<string>();
let patchNotifyTimer: ReturnType<typeof setTimeout> | null = null;
let changedSinceIdle = false;
/** Cover downloads of the background fill that failed since the queue and the cover lane were last both idle. */
let coverFailures = 0;

const flushPatchedSongs = () => {
    if (patchNotifyTimer !== null) {
        clearTimeout(patchNotifyTimer);
        patchNotifyTimer = null;
    }
    if (patchedSongIds.size === 0) return;
    const songIds = [...patchedSongIds];
    patchedSongIds.clear();
    notifyLocalSongsPatched(songIds);
};

const notePatchedSong = (songId: string) => {
    patchedSongIds.add(songId);
    changedSinceIdle = true;
    if (patchedSongIds.size >= PATCH_NOTIFY_EVERY) flushPatchedSongs();
    else patchNotifyTimer ??= setTimeout(flushPatchedSongs, PATCH_NOTIFY_DELAY_MS);
};

/**
 * The queue's breaker took these failures back: those whose run stored them (the queue carries that with each failure)
 * also counted on the song's stored state (which decides whether a later fill may try it again), so they come off there
 * too. A failure that was never written (the run threw first, or the write failed or found nothing to write to) takes
 * nothing off, so a take-back never eats into the failures an earlier session stored.
 */
const forgiveStoredFailures = (failed: readonly LocalMetadataFillForgiven[]) => {
    const counts = new Map<string, number>();
    failed.forEach(({ songId, stored }) => {
        if (stored) counts.set(songId, (counts.get(songId) ?? 0) + 1);
    });
    counts.forEach((count, songId) => {
        void recordLocalSongMetadataMatchState(songId, (previous) => {
            if (previous?.result !== 'failed') return previous;
            const failures = (previous.failures ?? 1) - count;
            return failures > 0 ? { ...previous, failures } : undefined;
        }).catch((error: unknown) => {
            console.warn('[LocalMetadataFill] Taking back a failed match failed:', error);
        });
    });
};

/** Covers waiting in the lane past which a run waits before letting go of its slot: twice what the lane downloads at once. */
const COVER_BACKLOG = 4;

/**
 * A search ended that waits for the user to ask (force) before an automatic run searches the song again: no match was
 * found, or the song was restored to its file's metadata.
 */
const isAnsweredUntilAsked = (state: LocalSongMetadataMatchState | undefined): boolean => (
    state?.result === 'no-match' || state?.result === 'restored'
);

/**
 * Songs queued with force (the user asked, or the file changed) whose run has not started yet: that run searches even
 * a song restored or answered 'no-match'. Taken by the run as it starts, so a forced ask that came while an earlier
 * run of the song was under way goes to the run after it; put back when the run fails, for the queue's retry. Let go of
 * with the song (a restore, a cancel, every switch off).
 */
const forcedSongIds = new Set<string>();

const runFill = async (songId: string, signal: AbortSignal, forced: boolean): Promise<LocalMetadataFillResult> => {
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    // Asked again on the latest record: what was missing when it was queued may have been filled meanwhile.
    if (!song || getLocalSongFieldsToFill(song, assignment, getLocalSongAutoMatchSettings()).length === 0) return 'skipped';
    // Also asked again: an unforced ask decided on a record read before a restore (or a 'no-match') landed, and was
    // queued only after the restore had let go of the song. The latest record says to leave it.
    if (!forced && isAnsweredUntilAsked(song.metadataMatchState)) return 'skipped';
    // A song put at the front searches as any other (findAutomaticOnlineMetadataCandidate): only its turn is earlier.
    const update = await fillLocalSongMetadataOnline(song, { signal });
    if (signal.aborted) return 'skipped';
    if (update.status === 'failed') return { outcome: 'failed', stored: update.failureRecorded === true };
    // A match that only confirms what is shown changes nothing the views show; only whether a restore has something
    // to do (forget that match) changed, which the playing song's restore button hears of by itself.
    if (update.status === 'matched' || update.status === 'matched-cover-failed') {
        if (update.changed) notePatchedSong(songId);
        else notifyLocalSongMatchStored([songId]);
    }
    // Checked just above, in the same task: a cancel or restore before this point already aborted the signal.
    if (update.coverToCache) {
        autoMatchedCoverLane.submit(songId, update.coverToCache, {
            owner: BACKGROUND_COVER_OWNER,
            onEnd: (result) => {
                if (result === 'done') notePatchedSong(songId);
                else if (result === 'failed') noteCoverFailure();
            },
        });
        await autoMatchedCoverLane.whenPendingAtMost(COVER_BACKLOG, signal);
    }
    return update.status === 'matched-cover-failed' ? 'matched' : update.status;
};

const isFailed = (result: LocalMetadataFillResult) => (typeof result === 'string' ? result : result.outcome) === 'failed';

const queue = createLocalMetadataFillQueue({
    process: async (songId, signal) => {
        const forced = forcedSongIds.delete(songId);
        let result: LocalMetadataFillResult = 'failed';
        try {
            result = await runFill(songId, signal, forced);
            return result;
        } finally {
            if (forced && !signal.aborted && isFailed(result)) forcedSongIds.add(songId);
        }
    },
    schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return () => clearTimeout(timer);
    },
    now: () => Date.now(),
    onFailuresForgiven: forgiveStoredFailures,
});
queue.setEnabled(isLocalMetadataAutoMatchEnabled());

export interface LocalMetadataCoverDownloadProgress {
    /** A cover of the background fill waiting or downloading (a folder batch's covers are its own to show). */
    active: boolean;
    waiting: number;
    running: number;
    /** The background fill's cover downloads that failed since the fill and the lane were last both idle. */
    failed: number;
}

const coverProgressListeners = new Set<() => void>();
let coverProgress: LocalMetadataCoverDownloadProgress = { active: false, waiting: 0, running: 0, failed: 0 };
let fillBusy = false;

const updateCoverProgress = () => {
    const lane = autoMatchedCoverLane.getProgress(BACKGROUND_COVER_OWNER);
    const next = { active: lane.active, waiting: lane.pending, running: lane.running, failed: coverFailures };
    if (next.active === coverProgress.active && next.waiting === coverProgress.waiting
        && next.running === coverProgress.running && next.failed === coverProgress.failed) return;
    coverProgress = next;
    coverProgressListeners.forEach(listener => listener());
};

function noteCoverFailure() {
    coverFailures += 1;
    updateCoverProgress();
}

/** Either side moved: a new fill starts the failure count over; both run dry, the views hear of what changed. */
const handleActivity = () => {
    const busy = queue.getProgress().active || autoMatchedCoverLane.getProgress(BACKGROUND_COVER_OWNER).active;
    if (busy && !fillBusy) coverFailures = 0;
    fillBusy = busy;
    updateCoverProgress();
    if (busy) return;
    flushPatchedSongs();
    if (!changedSinceIdle) return;
    changedSinceIdle = false;
    notifyLocalMusicUpdated();
};
const unsubscribeQueueActivity = queue.subscribe(handleActivity);
const unsubscribeCoverActivity = autoMatchedCoverLane.subscribe(handleActivity);

/**
 * Whether an automatic run may search this song again, given how its last one ended. A song restored to its file's
 * metadata waits, like a 'no-match', for the user to ask (force); a result this build does not know counts as a failure.
 */
const mayRetryAutomatically = (state: LocalSongMetadataMatchState | undefined, now: number): boolean => {
    if (!state || state.result === 'matched') return true;
    if (isAnsweredUntilAsked(state)) return false;
    const failures = state.failures ?? 1;
    if (failures >= LOCAL_METADATA_FILL_MAX_FAILURES) return false;
    return now - state.attemptedAt >= LOCAL_METADATA_FILL_RETRY_BASE_MS * 2 ** (failures - 1);
};

const readSongsWithAssignments = async (songIds: readonly string[] | 'all') => {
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

export interface EnqueueLocalMetadataFillOptions {
    /** Search again even after a 'no-match' or used-up failures: the file changed, or the user asked. */
    force?: boolean;
    /** Only songs missing one of these fields; all switched-on fields when left out. */
    fields?: readonly LocalSongPlannedField[];
    /** Asked by hand: with nothing running, a new count and speed (localMetadataFillQueue.ts, enqueue). */
    restart?: boolean;
}

const selectSongsToFill = (
    records: Array<{ song: LocalSong; assignment?: LocalLibraryAssignment }>,
    options: EnqueueLocalMetadataFillOptions,
    now: number,
): string[] => {
    const settings = getLocalSongAutoMatchSettings();
    const fields = new Set(options.fields ?? LOCAL_SONG_PLANNED_FIELDS);
    return records.flatMap(({ song, assignment }) => {
        const missing = getLocalSongFieldsToFill(song, assignment, settings).filter(field => fields.has(field));
        if (missing.length === 0) return [];
        if (!options.force && !mayRetryAutomatically(song.metadataMatchState, now)) return [];
        return [song.id];
    });
};

/**
 * Restores so far, counted; the count at the latest one that let go of each song, and at the latest of the whole
 * library. An ask notes the count before it reads the songs and, once read, leaves out those restored since: what it
 * read is from before the restore, which wins, forced or not.
 */
let restoreCount = 0;
let lastRestoreOfAll = 0;
const lastRestoreOf = new Map<string, number>();

const noteRestoreOf = (songIds: readonly string[] | 'all') => {
    restoreCount += 1;
    if (songIds === 'all') lastRestoreOfAll = restoreCount;
    else songIds.forEach(songId => lastRestoreOf.set(songId, restoreCount));
};

const restoredSince = (songId: string, count: number) => (
    lastRestoreOfAll > count || (lastRestoreOf.get(songId) ?? 0) > count
);

/**
 * Queues the songs that miss a switched-on field. Returns how many were queued. Nothing is queued while every metadata
 * switch is off, or while no source can match a local song (crossSource.ts): that is no error.
 */
export const enqueueLocalMetadataFill = async (
    songIds: readonly string[] | 'all',
    options: EnqueueLocalMetadataFillOptions = {},
): Promise<number> => {
    if (!isLocalMetadataAutoMatchEnabled()) return 0;
    if (participants('metadata').ready.length === 0) return 0;
    const askedAt = restoreCount;
    const read = await readSongsWithAssignments(songIds);
    // A restore after the read wins: those songs are left out, forced or not (a changed file's ask too). Asked again
    // after it, they are searched as ever.
    const ids = selectSongsToFill(read, options, Date.now()).filter(songId => !restoredSince(songId, askedAt));
    if (options.force) ids.forEach(songId => forcedSongIds.add(songId));
    queue.enqueue(ids, { restart: options.restart });
    return ids.length;
};

/**
 * Whether "match all missing" can do anything now: a metadata switch is on and some source can match a local song.
 * The settings page's button and the palette command both ask this, so neither offers what the other refuses.
 */
export const canFillMissingLocalMetadata = (): boolean => (
    isLocalMetadataAutoMatchEnabled() && participants('metadata').ready.length > 0
);

/**
 * "Match all missing", asked by hand: every song of the library that misses a switched-on field, earlier misses
 * included. Also ends a breaker pause (the user's explicit ask goes first), and lets every song whose automatic lyric
 * search stopped after misses in a row be searched again when it plays (localLyricSearchStop.ts).
 */
export const fillAllMissingLocalMetadata = (): Promise<number> => {
    queue.lift();
    void forgetLocalSongLyricSearchMisses('all').catch((error: unknown) => {
        console.warn('[LocalMetadataFill] Letting stopped lyric searches go again failed:', error);
    });
    return enqueueLocalMetadataFill('all', { force: true, restart: true });
};

/**
 * The songs about to play (the prefetch of the next two): those the background fill would take, by the same rules (a
 * switched-on field missing, not given up after its failures, no earlier no-match, not restored), go to the front of
 * its queue, in the order given; the songs put there before and not among them go back behind the others. `isPlaying`
 * is asked once the records are read: the song playing by then is left out, so a fill is not started for it mid-song.
 * `signal` is the asking pass's: once aborted (a newer pass took over) nothing is handed to the queue, so an older list
 * read last does not replace the newer one. Returns how many songs were handed to the queue.
 */
export const prioritizeLocalMetadataFill = async (
    songIds: readonly string[],
    options: { isPlaying?: (songId: string) => boolean; signal?: AbortSignal } = {},
): Promise<number> => {
    // A newer pass has its own list: this one, older, would undo it.
    if (options.signal?.aborted) return 0;
    // None of the next songs to fill: the songs put there before leave the front all the same.
    if (songIds.length === 0) {
        queue.prioritize([]);
        return 0;
    }
    if (!isLocalMetadataAutoMatchEnabled()) return 0;
    if (participants('metadata').ready.length === 0) return 0;
    const read = await readSongsWithAssignments(songIds);
    // Superseded while the records were read: a newer pass may have placed its list already.
    if (options.signal?.aborted) return 0;
    const ids = selectSongsToFill(read, {}, Date.now()).filter(songId => !options.isPlaying?.(songId));
    queue.prioritize(ids);
    return ids.length;
};

/**
 * The song now playing leaves the front of the fill (one put there while it was next): it waits as an ordinary song
 * and is searched as one. It stays queued: only its place changes.
 */
export const unprioritizeLocalMetadataFill = (songIds: readonly string[]): void => {
    queue.unprioritize(songIds);
};

/** Whether the fill still has this song to do: waiting, being searched, or waiting out a retry. */
export const isLocalMetadataFillDueFor = (songId: string): boolean => {
    const state = queue.getState();
    return state.pendingSongIds.includes(songId) || state.runningSongIds.includes(songId) || state.retrySongIds.includes(songId);
};

/**
 * Whether the fill may still change what a lyric match of this song reads: it still has the song to do and, on its
 * latest record, one of the fields it would fill is the title, the artists or the album. A song missing only its cover
 * is matched the same before and after, with one exception taken as it is: a fill that finds the song writes the
 * identity it matched (source and song id), which is in the match's fingerprint, so the match made ahead of time for
 * such a song is not used by its play, which matches again.
 */
export const mayLocalMetadataFillChangeLyricMatch = async (songId: string): Promise<boolean> => {
    if (!isLocalMetadataFillDueFor(songId)) return false;
    const read = await readSongsWithAssignments([songId]);
    return read.some(({ song, assignment }) => (
        getLocalSongFieldsToFill(song, assignment, getLocalSongAutoMatchSettings()).some(field => field !== 'cover')
    ));
};

/**
 * New or changed files, once a scan has read their tags: their fields are planned again (a tag now present wins over an
 * earlier online value) and their gaps searched for.
 */
export const handleLocalSongFilesChanged = async (songIds: readonly string[]): Promise<void> => {
    if (songIds.length === 0) return;
    const result = await reconcileLocalSongFieldPlans(songIds, getLocalSongAutoMatchSettings());
    // A cover the file now supplies itself: a matched one still downloading must not write the online picture.
    autoMatchedCoverLane.drop(result.coverChanges.map(change => change.songId));
    await dropCoverCaches(result.coverChanges.map(change => change.songId));
    if (result.changedSongIds.length > 0) notifyLocalMusicUpdated();
    await enqueueLocalMetadataFill(songIds, { force: true });
};

/**
 * A restore lets go of these songs: their runs and covers are stopped, their waits and forced asks dropped, and an ask
 * that read them before now leaves them out (noteRestoreOf).
 */
const letGoOf = (songIds: readonly string[]) => {
    noteRestoreOf(songIds);
    queue.drop(songIds);
    autoMatchedCoverLane.drop(songIds);
    songIds.forEach(songId => forcedSongIds.delete(songId));
};

/**
 * Puts the file's own metadata back over what automatic matching set: 'auto-match' artists, albums and titles, and a
 * cover switched to the online one automatically. With every field (no `fields`) it also forgets the stored match
 * automatic matching took and marks the song 'restored', so neither a switch turned on nor the background fill puts
 * the online values back; "match all missing" and a changed file still search it. Manual edits and a match picked by
 * hand stay, and noAutoMatch is not set (unlike useImportedSnapshotForLocalSong, which also turns automatic matching
 * off for the song). `fields` limits it to some of title, artists, album and cover, and then forgets no match.
 * Returns the songs that changed, those whose only change was the forgotten match included.
 * Lives here rather than in localLibraryCatalogService.ts because it clears the per-song cover cache, and the cover
 * cache module depends on db.ts, which depends on the catalog service.
 */
export const restoreAutoMatchedMetadata = async (
    songIds: readonly string[] | 'all',
    fields?: readonly LocalSongPlannedField[],
): Promise<string[]> => {
    // First let go of these songs: a run in flight must not write a match over the restore (its writes check the
    // aborted signal inside their transaction, which this restore's transaction then follows).
    if (songIds === 'all') {
        noteRestoreOf('all');
        queue.cancel();
        autoMatchedCoverLane.cancel();
        forcedSongIds.clear();
    } else {
        letGoOf(songIds);
    }
    // And again right before each batch is written (the library goes in several): a run started since, from an ask
    // that read the song before the restore, is stopped too. A run started after that reads the restored record.
    const result = await restoreAutoMatchedFieldPlans(songIds, fields, { beforeBatch: letGoOf });
    // The per-song cover cache holds the online picture; the player would keep showing it over the local one.
    await dropCoverCaches(result.coverChanges.map(change => change.songId));
    if (result.changedSongIds.length > 0) notifyLocalMusicUpdated();
    return result.changedSongIds;
};

/** Stops the background fill and its covers; a folder batch's covers go on (its own cancel stops them). */
export const cancelLocalMetadataFill = (): void => {
    queue.cancel();
    autoMatchedCoverLane.cancel(BACKGROUND_COVER_OWNER);
    forcedSongIds.clear();
};

export const getLocalMetadataFillProgress = (): LocalMetadataFillProgress => queue.getProgress();

export const subscribeLocalMetadataFillProgress = (listener: () => void): (() => void) => queue.subscribe(listener);

/** Songs the background fill got through per minute lately; null while it is idle or it is too early to say. */
export const getLocalMetadataFillRatePerMinute = (): number | null => queue.getRatePerMinute();

export const getLocalMetadataCoverProgress = (): LocalMetadataCoverDownloadProgress => coverProgress;

export const subscribeLocalMetadataCoverProgress = (listener: () => void): (() => void) => {
    coverProgressListeners.add(listener);
    return () => {
        coverProgressListeners.delete(listener);
    };
};

const dropCoverCaches = async (songIds: readonly string[]) => {
    await Promise.all(songIds.map(songId => removeCachedCover(`cover_local_${songId}`)));
};

const METADATA_SETTING_KEYS = LOCAL_SONG_PLANNED_FIELDS.map(field => [field, LOCAL_SONG_FIELD_SETTING[field]] as const);

/**
 * A metadata switch changed: re-plan that field over the library, then, for a switch turned on, queue the songs still
 * missing it. Off puts the file's value back where a match had set it; on only lets stored strict matches fill.
 */
const handleSwitchChange = async (next: LocalLibrarySettingsState, previous: LocalLibrarySettingsState) => {
    const changed = METADATA_SETTING_KEYS.filter(([, key]) => next[key] !== previous[key]).map(([field]) => field);
    if (changed.length === 0) return;
    const turnedOn = changed.filter(field => next[LOCAL_SONG_FIELD_SETTING[field]]);
    const turnedOff = changed.filter(field => !next[LOCAL_SONG_FIELD_SETTING[field]]);
    const settings = getLocalSongAutoMatchSettings();
    const results = [
        turnedOff.length > 0 ? await reconcileLocalSongFieldPlans('all', settings, turnedOff, { mode: 'full' }) : null,
        turnedOn.length > 0 ? await reconcileLocalSongFieldPlans('all', settings, turnedOn, { mode: 'fill' }) : null,
    ].filter(result => result !== null);
    await dropCoverCaches(results.flatMap(result => result.coverChanges.map(change => change.songId)));
    if (results.some(result => result.changedSongIds.length > 0)) notifyLocalMusicUpdated();
    if (turnedOn.length > 0) await enqueueLocalMetadataFill('all', { fields: turnedOn });
};

let switchChange: Promise<void> = Promise.resolve();
const unsubscribeSettings = useLocalLibrarySettingsStore.subscribe((next, previous) => {
    // At once, not after the re-plan below: with every metadata switch off nothing more may be asked or written.
    const enabled = isLocalMetadataAutoMatchEnabled();
    queue.setEnabled(enabled);
    // As a cancel does (that one is tested). Not tested here: turning a switch on again first re-plans the library and
    // queues every song still missing it, whose runs take any mark left over; a mark would matter only to an ask that
    // read a song just before an outside write found nothing for it, which the tests cannot hold between those steps.
    if (!enabled) forcedSongIds.clear();
    // Every switch off, or the cover switch alone: no matched cover may be written any more, whoever asked for it.
    if (!enabled || (previous.autoMatchCover && !next.autoMatchCover)) autoMatchedCoverLane.cancel();
    // One after another: two quick toggles must not re-plan the library from two overlapping reads.
    switchChange = switchChange
        .then(() => handleSwitchChange(next, previous))
        .catch((error: unknown) => {
            console.warn('[LocalMetadataFill] Applying a changed auto-match switch failed:', error);
        });
});

/**
 * Stops everything in flight and waits for the switch work already started: the queue is cancelled (it keeps taking
 * songs afterwards), pending view notices dropped. For tests between cases, and for teardown.
 */
export const resetLocalMetadataFill = async (): Promise<void> => {
    queue.cancel();
    autoMatchedCoverLane.cancel();
    forcedSongIds.clear();
    await switchChange;
    if (patchNotifyTimer !== null) clearTimeout(patchNotifyTimer);
    patchNotifyTimer = null;
    patchedSongIds.clear();
    changedSinceIdle = false;
    coverFailures = 0;
    updateCoverProgress();
};

// A hot reload brings a new copy of this module: the old one lets go of the store and stops its queue.
if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        unsubscribeSettings();
        unsubscribeQueueActivity();
        unsubscribeCoverActivity();
        void resetLocalMetadataFill();
    });
}
