import type { LocalSong } from '../types';
import type { LocalLibraryAssignment, LocalSongMetadataMatchState } from '../types/localLibrary';
import { cleanLocalLibraryName } from '../utils/localLibraryNames';
import { isManualAssignmentOrigin } from '../utils/localSongFieldPlan';
import { getLocalSongAutoMatchSettings } from '../stores/useLocalLibrarySettingsStore';
import { applyLocalSongMatchSelection } from './localSongMatchSelectionService';
import {
    applyAutoMatchedOnlineMetadata,
    recordLocalSongMetadataMatchState,
    type AutoMatchedOnlineMetadata,
} from './localLibraryFieldPlanWrites';
import { getLocalLibraryAssignment, resolveEntityRedirect } from './localLibraryEntityRepository';
import { cacheLocalSongOnlineCover, removeCachedCover } from './coverCache';
import {
    findAutomaticOnlineMetadataCandidate,
    isLocalMetadataAutoMatchEnabled,
    type OnlineMetadataCandidate,
    type OnlineMetadataSearchTarget,
} from './onlineMetadataSearchService';

// src/services/localSongMetadataMatchService.ts
// The automatic metadata fill of one local song (search, strict acceptance, write through the field plan) and the
// cancellable two-worker folder batch built on it; also the metadata dialog's manual writes.

export type LocalSongMetadataMatchStatus = 'matched' | 'matched-cover-failed' | 'no-match' | 'skipped' | 'failed';

export interface LocalSongMetadataMatchUpdate {
    songId: string;
    status: LocalSongMetadataMatchStatus;
    candidate?: OnlineMetadataCandidate;
    error?: unknown;
}

export interface BatchLocalSongMetadataMatchResult {
    updates: LocalSongMetadataMatchUpdate[];
    cancelled: boolean;
}

export interface ApplyOnlineMetadataCandidateOptions {
    useOnlineMetadata?: boolean;
    useOnlineCover?: boolean;
}

// Stores the candidate the user picked in the metadata dialog, with metadata and cover chosen independently.
export const applyOnlineMetadataCandidate = async (
    song: LocalSong,
    candidate: OnlineMetadataCandidate,
    options: ApplyOnlineMetadataCandidateOptions,
): Promise<{ song?: LocalSong; coverAttempted: boolean; coverCached: boolean }> => {
    const useOnlineMetadata = options.useOnlineMetadata ?? true;
    const useOnlineCover = Boolean(options.useOnlineCover && candidate.coverUrl);
    const result = await applyLocalSongMatchSelection({
        songId: song.id,
        candidate,
        metadata: useOnlineMetadata ? 'online' : 'imported',
        cover: useOnlineCover ? 'online' : 'embedded',
        lyrics: 'keep',
        setNoAutoMatch: useOnlineMetadata || useOnlineCover ? false : undefined,
    });
    return { coverAttempted: result.coverAttempted, coverCached: result.coverCached };
};

// Restores the complete imported snapshot and keeps future automatic matching from replacing it.
export const useImportedSnapshotForLocalSong = async (songId: string): Promise<void> => {
    await applyLocalSongMatchSelection({
        songId,
        metadata: 'imported',
        cover: 'embedded',
        lyrics: 'automatic',
        setNoAutoMatch: true,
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
 * Searches one song online and, when a candidate passes the strict acceptance, stores it and lets it fill what the
 * field plan allows. Records 'no-match' or 'failed' on the song. Nothing is written once `signal` is aborted or once
 * every metadata switch is off; an abort is thrown as an AbortError.
 */
export const fillLocalSongMetadataOnline = async (
    song: LocalSong,
    options: { signal?: AbortSignal; now?: () => number } = {},
): Promise<LocalSongMetadataMatchUpdate> => {
    const now = options.now ?? Date.now;
    if (song.noAutoMatch || song.markedPureMusic || song.onlineMetadata?.matchMode === 'manual') {
        return { songId: song.id, status: 'skipped' };
    }
    if (!isLocalMetadataAutoMatchEnabled()) return { songId: song.id, status: 'skipped' };
    try {
        const target = await buildLocalSongFillSearchTarget(song);
        const candidate = await findAutomaticOnlineMetadataCandidate(song, options.signal, target);
        if (options.signal?.aborted) throw abortError();
        if (!isLocalMetadataAutoMatchEnabled()) return { songId: song.id, status: 'skipped' };
        if (!candidate) {
            await recordLocalSongMetadataMatchState(song.id, () => ({ attemptedAt: now(), result: 'no-match' }));
            return { songId: song.id, status: 'no-match' };
        }
        const applied = await applyAutoMatchedOnlineMetadata(
            song.id,
            toAutoMatchedOnlineMetadata(candidate),
            getLocalSongAutoMatchSettings(),
            now(),
        );
        if (applied.status === 'skipped') return { songId: song.id, status: 'skipped', candidate };
        const coverChange = applied.coverChange;
        if (coverChange && !coverChange.useOnlineCover) await removeCachedCover(`cover_local_${song.id}`);
        const coverCached = coverChange?.useOnlineCover && coverChange.coverUrl
            ? await cacheLocalSongOnlineCover(song.id, coverChange.coverUrl)
            : true;
        return { songId: song.id, status: coverCached ? 'matched' : 'matched-cover-failed', candidate };
    } catch (error) {
        if ((error as Error).name === 'AbortError') throw error;
        await recordLocalSongMetadataMatchState(song.id, nextFailureState(now())).catch((recordError: unknown) => {
            console.warn('[LocalMusic] Failed to record a failed metadata match:', recordError);
        });
        return { songId: song.id, status: 'failed', error };
    }
};

// Processes at most two songs concurrently and reports every completed item immediately.
export async function batchAutoMatchLocalSongMetadata(
    songs: LocalSong[],
    options: {
        signal?: AbortSignal;
        onUpdate?: (update: LocalSongMetadataMatchUpdate) => void;
        concurrency?: number;
    } = {},
): Promise<BatchLocalSongMetadataMatchResult> {
    const updates: LocalSongMetadataMatchUpdate[] = [];
    let nextIndex = 0;
    const record = (update: LocalSongMetadataMatchUpdate) => {
        updates.push(update);
        options.onUpdate?.(update);
    };
    const worker = async () => {
        while (nextIndex < songs.length && !options.signal?.aborted) {
            const song = songs[nextIndex++];
            try {
                record(await fillLocalSongMetadataOnline(song, { signal: options.signal }));
            } catch (error) {
                if ((error as Error).name === 'AbortError') return;
                record({ songId: song.id, status: 'failed', error });
            }
        }
    };
    const workerCount = Math.max(1, Math.min(options.concurrency ?? 2, 2, songs.length || 1));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return { updates, cancelled: Boolean(options.signal?.aborted) };
}
