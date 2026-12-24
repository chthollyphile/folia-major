import type { LocalSong } from '../types';
import type { LocalLibraryAssignment, LocalSongMetadataMatchState } from '../types/localLibrary';
import { cleanLocalLibraryName } from '../utils/localLibraryNames';
import { isLocalSongExcludedFromAutoMatch, isManualAssignmentOrigin, type LocalSongFillOptions } from '../utils/localSongFieldPlan';
import { getLocalSongAutoMatchSettings } from '../stores/useLocalLibrarySettingsStore';
import { applyLocalSongMatchSelection, resolveMatchSwitchSelection, type LocalSongMatchSwitches } from './localSongMatchSelectionService';
import {
    applyAutoMatchedOnlineMetadata,
    recordLocalSongMetadataMatchState,
    type AutoMatchedOnlineMetadata,
} from './localLibraryFieldPlanWrites';
import { getLocalLibraryAssignment, resolveEntityRedirect } from './localLibraryEntityRepository';
import { getLocalSongCoverCacheKey, removeCachedCover } from './coverCache';
import { autoMatchedCoverLane } from './localMetadataCoverDownloads';
import { participants } from './onlineMusic/crossSource';
import {
    findAutomaticOnlineMetadataCandidate,
    isLocalMetadataAutoMatchEnabled,
    type OnlineMetadataCandidate,
    type OnlineMetadataSearchTarget,
} from './onlineMetadataSearchService';

// src/services/localSongMetadataMatchService.ts
// The automatic metadata fill of one local song (search, strict acceptance, write through the field plan) and the
// cancellable two-worker folder batch built on it, with its second pass for the near candidates the user confirmed;
// also the metadata dialog's manual writes. The cover a match switched a song to is downloaded by the caller, in the
// cover lane (localMetadataCoverDownloads.ts), not in the search slot.

export type LocalSongMetadataMatchStatus = 'matched' | 'matched-cover-failed' | 'no-match' | 'skipped' | 'failed';

export interface LocalSongMetadataMatchUpdate {
    songId: string;
    status: LocalSongMetadataMatchStatus;
    candidate?: OnlineMetadataCandidate;
    /** For a match: whether a shown field or the cover choice changed (a match may only confirm what is shown). */
    changed?: boolean;
    /**
     * For a 'no-match': the candidate the strict acceptance turned down for its artist alone
     * (isNearAutomaticMetadataCandidate), which the folder batch offers for the user to confirm. Nothing of it is stored.
     */
    nearCandidate?: OnlineMetadataCandidate;
    /**
     * For a match that switched the song to an online cover: its URL, not downloaded yet (the old cached picture is
     * already dropped). The caller hands it to autoMatchedCoverLane.
     */
    coverToCache?: string;
    /**
     * For a failure: whether it was counted on the song's stored state (the write may itself fail, or find the song
     * gone or not ready).
     */
    failureRecorded?: boolean;
    error?: unknown;
}

export interface BatchLocalSongMetadataMatchResult {
    updates: LocalSongMetadataMatchUpdate[];
    cancelled: boolean;
}

/** The dialog's switches: undefined leaves that part as it is (see LocalSongMatchSwitches). */
export type ApplyOnlineMetadataCandidateOptions = LocalSongMatchSwitches;

// Stores the candidate the user picked in the metadata dialog, with metadata and cover chosen independently.
export const applyOnlineMetadataCandidate = async (
    song: LocalSong,
    candidate: OnlineMetadataCandidate,
    options: ApplyOnlineMetadataCandidateOptions,
): Promise<{ song?: LocalSong; coverAttempted: boolean; coverCached: boolean }> => {
    const selection = resolveMatchSwitchSelection(candidate, options);
    const result = await applyLocalSongMatchSelection({
        songId: song.id,
        ...selection,
        lyrics: 'keep',
        setNoAutoMatch: selection.metadata === 'online' || selection.cover === 'online' ? false : undefined,
    });
    return { coverAttempted: result.coverAttempted, coverCached: result.coverCached };
};

// Restores the complete imported snapshot, forgets the stored online match and keeps future automatic matching from
// replacing it ("don't use online data", the same as saveLocalSongNoMatch).
export const useImportedSnapshotForLocalSong = async (songId: string): Promise<void> => {
    await applyLocalSongMatchSelection({
        songId,
        metadata: 'imported',
        cover: 'embedded',
        lyrics: 'automatic',
        setNoAutoMatch: true,
        forgetOnlineMatch: true,
    });
};

const abortError = () => {
    const error = new Error('Metadata matching was cancelled');
    error.name = 'AbortError';
    return error;
};

const entityNames = async (entityIds: readonly string[]): Promise<string[]> => {
    const entities = await Promise.all(entityIds.map(resolveEntityRedirect));
    return entities.flatMap(entity => (entity?.displayName ? [entity.displayName] : []));
};

/**
 * What a song says about itself, as the target of its automatic search: a value the user set by hand, else the file's
 * tags or name. A value an earlier online match filled in never feeds the next search, so a wrong match cannot
 * confirm itself.
 */
export const buildLocalSongFillSearchTarget = async (
    song: LocalSong,
    assignment?: LocalLibraryAssignment,
): Promise<OnlineMetadataSearchTarget> => {
    const current = assignment ?? await getLocalLibraryAssignment(song.id);
    const artistNames = current && isManualAssignmentOrigin(current.artistOrigin)
        ? await entityNames(current.artistEntityIds)
        : song.importedMetadata.artistNames;
    const albumName = current && isManualAssignmentOrigin(current.albumOrigin)
        ? (await entityNames(current.albumEntityId ? [current.albumEntityId] : []))[0]
        : song.importedMetadata.albumName;
    return {
        title: song.titleOrigin === 'manual-match' ? song.title : song.importedMetadata.title,
        artist: artistNames.join(', '),
        album: albumName || '',
        durationMs: song.duration || 0,
    };
};

const toAutoMatchedOnlineMetadata = (candidate: OnlineMetadataCandidate): AutoMatchedOnlineMetadata => {
    const albumName = cleanLocalLibraryName(candidate.album?.name);
    return {
        source: candidate.source,
        songId: candidate.songId,
        albumId: candidate.album?.id,
        title: cleanLocalLibraryName(candidate.title),
        artists: candidate.artists.filter(artist => cleanLocalLibraryName(artist.name)),
        album: albumName ? { id: candidate.album?.id, name: albumName } : undefined,
        coverUrl: candidate.coverUrl,
    };
};

const nextFailureState = (now: number) => (previous: LocalSongMetadataMatchState | undefined): LocalSongMetadataMatchState => ({
    attemptedAt: now,
    result: 'failed',
    failures: (previous?.result === 'failed' ? previous.failures ?? 1 : 0) + 1,
});

/**
 * Stores a candidate taken for the song (by the strict acceptance, or confirmed by the user) and lets it fill what the
 * field plan allows; the old cached cover is dropped when the match changed the cover. 'skipped' when the song turned
 * out not to be one to match (applyAutoMatchedOnlineMetadata decides on the latest record).
 */
const applyTakenCandidate = async (
    song: LocalSong,
    candidate: OnlineMetadataCandidate,
    signal: AbortSignal | undefined,
    now: () => number,
    fill: LocalSongFillOptions,
): Promise<LocalSongMetadataMatchUpdate> => {
    const applied = await applyAutoMatchedOnlineMetadata(
        song.id,
        toAutoMatchedOnlineMetadata(candidate),
        getLocalSongAutoMatchSettings(),
        now(),
        { signal, searchedSignature: song.fileSignature, replaceLocalCover: fill.replaceLocalCover, allowDifferentAlbum: fill.allowDifferentAlbum },
    );
    if (signal?.aborted) throw abortError();
    if (applied.status === 'skipped') return { songId: song.id, status: 'skipped', candidate };
    // The cached picture is the one shown before: dropped first, so a failed download leaves no stale cover.
    const coverChange = applied.coverChange;
    if (coverChange) await removeCachedCover(getLocalSongCoverCacheKey(song.id));
    if (signal?.aborted) throw abortError();
    const coverToCache = coverChange?.useOnlineCover && coverChange.coverUrl ? coverChange.coverUrl : undefined;
    return { songId: song.id, status: 'matched', candidate, changed: applied.changed, coverToCache };
};

/**
 * Searches one song online and, when a candidate passes the strict acceptance, stores it and lets it fill what the
 * field plan allows. Records 'no-match' or 'failed' on the song. 'skipped' (nothing recorded) when the song must not
 * be matched, every metadata switch is off, or no source can match a local song right now. Once `signal` is aborted
 * nothing more is written (each write checks it inside its transaction); the abort is thrown as an AbortError. Downloads
 * nothing: a cover to download comes back as `coverToCache`. With `replaceLocalCover` the match taken may replace the
 * file's own cover.
 */
export const fillLocalSongMetadataOnline = async (
    song: LocalSong,
    options: { signal?: AbortSignal; now?: () => number } & LocalSongFillOptions = {},
): Promise<LocalSongMetadataMatchUpdate> => {
    const now = options.now ?? Date.now;
    const search = { signal: options.signal, searchedSignature: song.fileSignature };
    const { signal } = options;
    if (isLocalSongExcludedFromAutoMatch(song)) return { songId: song.id, status: 'skipped' };
    if (!isLocalMetadataAutoMatchEnabled()) return { songId: song.id, status: 'skipped' };
    // No source to ask is no answer: left for the next run rather than recorded as a miss.
    if (participants('metadata').ready.length === 0) return { songId: song.id, status: 'skipped' };
    try {
        const target = await buildLocalSongFillSearchTarget(song);
        let nearCandidate: OnlineMetadataCandidate | undefined;
        const candidate = await findAutomaticOnlineMetadataCandidate(song, signal, target, {
            onNear: near => { nearCandidate = near; },
        });
        if (signal?.aborted) throw abortError();
        if (!isLocalMetadataAutoMatchEnabled()) return { songId: song.id, status: 'skipped' };
        if (!candidate) {
            await recordLocalSongMetadataMatchState(song.id, () => ({ attemptedAt: now(), result: 'no-match' }), search);
            if (signal?.aborted) throw abortError();
            return nearCandidate ? { songId: song.id, status: 'no-match', nearCandidate } : { songId: song.id, status: 'no-match' };
        }
        return await applyTakenCandidate(song, candidate, signal, now, options);
    } catch (error) {
        if ((error as Error).name === 'AbortError' || signal?.aborted) throw error;
        const failureRecorded = await recordLocalSongMetadataMatchState(song.id, nextFailureState(now()), search).catch(
            (recordError: unknown) => {
                console.warn('[LocalMusic] Failed to record a failed metadata match:', recordError);
                return false;
            },
        );
        return { songId: song.id, status: 'failed', error, failureRecorded };
    }
};

/**
 * Stores a near candidate (isNearAutomaticMetadataCandidate) the user confirmed in the folder batch, as a strict match
 * would be stored: it fills only what the file lacks, and a restore or a switch turned off takes it back as one.
 * 'skipped' when the song must not be matched or every metadata switch is off. Records no match state when it fails:
 * nothing was searched. Downloads nothing, as fillLocalSongMetadataOnline.
 */
export const applyConfirmedLocalSongMetadataCandidate = async (
    song: LocalSong,
    candidate: OnlineMetadataCandidate,
    options: { signal?: AbortSignal; now?: () => number } & LocalSongFillOptions = {},
): Promise<LocalSongMetadataMatchUpdate> => {
    const { signal } = options;
    if (isLocalSongExcludedFromAutoMatch(song)) return { songId: song.id, status: 'skipped' };
    if (!isLocalMetadataAutoMatchEnabled()) return { songId: song.id, status: 'skipped' };
    if (signal?.aborted) throw abortError();
    try {
        return await applyTakenCandidate(song, candidate, signal, options.now ?? Date.now, options);
    } catch (error) {
        if ((error as Error).name === 'AbortError' || signal?.aborted) throw error;
        return { songId: song.id, status: 'failed', error };
    }
};

/** Tells the batches' requests apart in the cover lane. */
let batchCount = 0;

export interface FolderMetadataBatchOptions extends LocalSongFillOptions {
    signal?: AbortSignal;
    onUpdate?: (update: LocalSongMetadataMatchUpdate) => void;
    concurrency?: number;
}

/**
 * Runs `step` for at most two songs at once. A matched song's cover is downloaded in the cover lane while the next song
 * is taken, and the song is reported once its cover has ended ('matched-cover-failed' when the download failed or was
 * stopped by someone else: a restore, a switch off, a later match). Cancelling drops the covers still to come; songs
 * not reported by then are left out. The batch's covers are its own in the lane (cancelling the background fill leaves
 * them alone, and cancelling the batch leaves a cover the background fill has since asked for the same song alone),
 * and urgent: someone is watching the batch, so they go before the background fill's covers waiting.
 */
async function runFolderMetadataBatch<T extends { song: LocalSong }>(
    items: readonly T[],
    step: (item: T, signal: AbortSignal | undefined) => Promise<LocalSongMetadataMatchUpdate>,
    options: FolderMetadataBatchOptions,
): Promise<BatchLocalSongMetadataMatchResult> {
    const { signal } = options;
    const updates: LocalSongMetadataMatchUpdate[] = [];
    const covers: Array<Promise<void>> = [];
    const coverSongIds: string[] = [];
    let nextIndex = 0;
    const owner = `batch-${++batchCount}`;
    const record = (update: LocalSongMetadataMatchUpdate) => {
        updates.push(update);
        options.onUpdate?.(update);
    };
    const dropCovers = () => autoMatchedCoverLane.drop(coverSongIds, owner);
    signal?.addEventListener('abort', dropCovers, { once: true });
    const worker = async () => {
        while (nextIndex < items.length && !signal?.aborted) {
            const item = items[nextIndex++];
            const { song } = item;
            try {
                const update = await step(item, signal);
                if (!update.coverToCache) {
                    record(update);
                    continue;
                }
                if (signal?.aborted) return;
                const coverUrl = update.coverToCache;
                coverSongIds.push(song.id);
                covers.push(new Promise<void>((resolve) => {
                    autoMatchedCoverLane.submit(song.id, coverUrl, {
                        owner,
                        urgent: true,
                        onEnd: (result) => {
                            // Dropped without the batch being cancelled: the cover it matched was not cached.
                            if (!signal?.aborted) record({ ...update, status: result === 'done' ? 'matched' : 'matched-cover-failed' });
                            resolve();
                        },
                    });
                }));
            } catch (error) {
                if ((error as Error).name === 'AbortError') return;
                record({ songId: song.id, status: 'failed', error });
            }
        }
    };
    const workerCount = Math.max(1, Math.min(options.concurrency ?? 2, 2, items.length || 1));
    try {
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        await Promise.all(covers);
    } finally {
        signal?.removeEventListener('abort', dropCovers);
    }
    return { updates, cancelled: Boolean(signal?.aborted) };
}

/**
 * The folder editor's search: fillLocalSongMetadataOnline for each song, two at once (it may run beside the background
 * fill, which asks the same sources), with the covers as runFolderMetadataBatch says. A song only its artist kept from
 * a match comes back as a 'no-match' with its nearCandidate.
 */
export const batchAutoMatchLocalSongMetadata = (
    songs: readonly LocalSong[],
    options: FolderMetadataBatchOptions = {},
): Promise<BatchLocalSongMetadataMatchResult> => runFolderMetadataBatch(
    songs.map(song => ({ song })),
    ({ song }, signal) => fillLocalSongMetadataOnline(song, {
        signal,
        replaceLocalCover: options.replaceLocalCover,
        allowDifferentAlbum: options.allowDifferentAlbum,
    }),
    options,
);

/**
 * Stores the near candidates the user confirmed in the folder editor (applyConfirmedLocalSongMetadataCandidate), with
 * the covers as runFolderMetadataBatch says. Asks no source.
 */
export const batchApplyConfirmedLocalSongMetadata = (
    confirmed: ReadonlyArray<{ song: LocalSong; candidate: OnlineMetadataCandidate }>,
    options: FolderMetadataBatchOptions = {},
): Promise<BatchLocalSongMetadataMatchResult> => runFolderMetadataBatch(
    confirmed,
    ({ song, candidate }, signal) => applyConfirmedLocalSongMetadataCandidate(song, candidate, {
        signal,
        replaceLocalCover: options.replaceLocalCover,
        allowDifferentAlbum: options.allowDifferentAlbum,
    }),
    options,
);
