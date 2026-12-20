import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import { findAutomaticOnlineMetadataCandidate } from '@/services/onlineMetadataSearchService';
import { applyLocalSongMatchSelection } from '@/services/localSongMatchSelectionService';
import type * as MatchSelection from '@/services/localSongMatchSelectionService';
import { applyAutoMatchedOnlineMetadata, recordLocalSongMetadataMatchState } from '@/services/localLibraryFieldPlanWrites';
import { getLocalLibraryAssignment, resolveEntityRedirect } from '@/services/localLibraryEntityRepository';
import { fetchCoverBlob, storeLocalSongOnlineCover } from '@/services/coverCache';
import { appDatabase } from '@/services/appDatabase';
import {
    applyOnlineMetadataCandidate,
    batchApplyConfirmedLocalSongMetadata,
    batchAutoMatchLocalSongMetadata,
    useImportedSnapshotForLocalSong,
} from '@/services/localSongMetadataMatchService';

// test/unit/localLibrary/localSongMetadataMatchService.test.ts
// Covers manual-command routing, the automatic fill's write path and search target, cancellation, the two-worker limit,
// that the folder batch searches on while matched covers download in the cover lane, and the near candidates the batch
// reports and stores once the user confirms them.

vi.mock('@/services/localSongMatchSelectionService', async (importOriginal) => ({
    ...await importOriginal<typeof MatchSelection>(),
    applyLocalSongMatchSelection: vi.fn(),
}));
vi.mock('@/services/onlineMetadataSearchService', () => ({
    findAutomaticOnlineMetadataCandidate: vi.fn(),
    isLocalMetadataAutoMatchEnabled: () => true,
}));
vi.mock('@/services/localLibraryFieldPlanWrites', () => ({
    applyAutoMatchedOnlineMetadata: vi.fn(),
    recordLocalSongMetadataMatchState: vi.fn(),
}));
vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryAssignment: vi.fn(),
    resolveEntityRedirect: vi.fn(),
}));
vi.mock('@/services/coverCache', () => ({
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn(),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn(),
}));
vi.mock('@/services/appDatabase', () => ({ appDatabase: { local_music: { get: vi.fn() } } }));
vi.mock('@/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));

const song = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'filename', artistNames: [] },
    duration: 1,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});

const candidate = {
    source: 'qq' as const,
    songId: 'qq-mid',
    title: 'Song',
    artists: [{ name: 'Artist' }],
    album: { id: 'album-id', name: 'Album' },
    coverUrl: 'https://example.test/cover.jpg',
    durationMs: 1,
    score: 90,
    titleMatched: true,
    artistMatched: true,
    albumMatched: true,
    durationMatched: true,
    raw: {
        id: 1,
        name: 'Song',
        artists: [{ id: 2, name: 'Artist' }],
        album: { id: 3, name: 'Album' },
        durationMs: 1,
    },
};

describe('localSongMetadataMatchService', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(applyLocalSongMatchSelection).mockResolvedValue({
            coverAttempted: true,
            coverCached: true,
            lyricsApplied: true,
            partialLyricsFailure: false,
        });
        vi.mocked(applyAutoMatchedOnlineMetadata).mockResolvedValue({ status: 'applied', changed: true });
        vi.mocked(getLocalLibraryAssignment).mockResolvedValue(undefined);
    });

    it('routes manual metadata and cover selection through the shared command', async () => {
        await applyOnlineMetadataCandidate(song('manual'), candidate, {
            useOnlineMetadata: true,
            useOnlineCover: true,
        });
        expect(applyLocalSongMatchSelection).toHaveBeenCalledWith({
            songId: 'manual',
            candidate,
            metadata: 'online',
            cover: 'online',
            lyrics: 'keep',
            setNoAutoMatch: false,
        });
    });

    it('stores an automatic match through the field plan, never through the manual selection command', async () => {
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate);
        await batchAutoMatchLocalSongMetadata([song('auto')]);
        expect(applyLocalSongMatchSelection).not.toHaveBeenCalled();
        expect(applyAutoMatchedOnlineMetadata).toHaveBeenCalledWith('auto', expect.objectContaining({
            source: 'qq',
            songId: 'qq-mid',
            title: 'Song',
            album: { id: 'album-id', name: 'Album' },
        }), expect.any(Object), expect.any(Number), { signal: undefined });
    });

    it('caches the online cover only when the fill switched the song to it', async () => {
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate);
        vi.mocked(applyAutoMatchedOnlineMetadata).mockResolvedValue({
            status: 'applied', changed: true, coverChange: { songId: 'cover', useOnlineCover: true, coverUrl: candidate.coverUrl },
        });
        vi.mocked(fetchCoverBlob).mockResolvedValue(new Blob(['cover']));
        vi.mocked(appDatabase.local_music.get).mockResolvedValue({
            ...song('cover'), useOnlineCover: true, onlineMetadata: { source: 'qq', artists: [], coverUrl: candidate.coverUrl, matchMode: 'strict', matchedAt: 1 },
        });
        vi.mocked(storeLocalSongOnlineCover).mockResolvedValue(false);
        const result = await batchAutoMatchLocalSongMetadata([song('cover')]);
        expect(fetchCoverBlob).toHaveBeenCalledWith(candidate.coverUrl, expect.any(AbortSignal));
        expect(storeLocalSongOnlineCover).toHaveBeenCalledWith('cover', expect.any(Blob));
        expect(result.updates[0].status).toBe('matched-cover-failed');
    });

    it('searches the next songs while a matched cover is still downloading, and reports each song once its cover is in', async () => {
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate);
        vi.mocked(applyAutoMatchedOnlineMetadata).mockImplementation(async songId => ({
            status: 'applied', changed: true, coverChange: { songId, useOnlineCover: true, coverUrl: candidate.coverUrl },
        }));
        vi.mocked(appDatabase.local_music.get).mockResolvedValue({
            ...song('shown'), useOnlineCover: true, onlineMetadata: { source: 'qq', artists: [], coverUrl: candidate.coverUrl, matchMode: 'strict', matchedAt: 1 },
        });
        const downloads: Array<() => void> = [];
        vi.mocked(fetchCoverBlob).mockImplementation(() => new Promise((resolve) => { downloads.push(() => resolve(new Blob(['cover']))); }));
        vi.mocked(storeLocalSongOnlineCover).mockResolvedValue(true);
        const reported: string[] = [];

        const running = batchAutoMatchLocalSongMetadata([song('one'), song('two'), song('three'), song('four')], {
            onUpdate: update => reported.push(update.songId),
        });

        // Two search slots, yet all four searched while no cover has come in.
        await vi.waitFor(() => expect(findAutomaticOnlineMetadataCandidate).toHaveBeenCalledTimes(4));
        expect(reported).toEqual([]);
        for (let done = 0; done < 4; done += 1) {
            await vi.waitFor(() => expect(downloads.length).toBeGreaterThan(done));
            downloads[done]();
        }
        const result = await running;
        expect(result.updates.map(update => update.status)).toEqual(['matched', 'matched', 'matched', 'matched']);
        expect(reported.sort()).toEqual(['four', 'one', 'three', 'two']);
    });

    it('searches by the file\'s own values and the user\'s manual ones, not by an earlier online match', async () => {
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(null);
        vi.mocked(getLocalLibraryAssignment).mockResolvedValue({
            songId: 'target', artistEntityIds: ['manual-artist'], artistOrigin: 'manual', albumEntityId: 'auto-album', albumOrigin: 'auto-match', updatedAt: 1,
        });
        vi.mocked(resolveEntityRedirect).mockResolvedValue({
            id: 'manual-artist', kind: 'artist', displayName: 'Hand Artist', aliases: [], normalizedAliases: [], createdAt: 1, updatedAt: 1,
        });
        await batchAutoMatchLocalSongMetadata([song('target', {
            title: 'Online Title',
            titleOrigin: 'auto-match',
            importedMetadata: { title: 'File Title', titleSource: 'filename', artistNames: ['File Artist'], albumName: 'File Album' },
            duration: 200000,
        })]);
        expect(vi.mocked(findAutomaticOnlineMetadataCandidate).mock.calls[0][2]).toEqual({
            title: 'File Title', artist: 'Hand Artist', album: 'File Album', durationMs: 200000,
        });
        expect(recordLocalSongMetadataMatchState).toHaveBeenCalledOnce();
    });

    it('counts failures on from the stored state', async () => {
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockRejectedValue(new Error('network'));
        await batchAutoMatchLocalSongMetadata([song('failing')]);
        const next = vi.mocked(recordLocalSongMetadataMatchState).mock.calls[0][1];
        expect(next({ attemptedAt: 1, result: 'failed', failures: 2 })).toMatchObject({ result: 'failed', failures: 3 });
        expect(next({ attemptedAt: 1, result: 'no-match' })).toMatchObject({ result: 'failed', failures: 1 });
    });

    it('restores imported metadata while allowing an independently selected online cover', async () => {
        await applyOnlineMetadataCandidate(song('cover-only'), candidate, {
            useOnlineMetadata: false,
            useOnlineCover: true,
        });
        expect(applyLocalSongMatchSelection).toHaveBeenCalledWith(expect.objectContaining({
            metadata: 'imported',
            cover: 'online',
            lyrics: 'keep',
        }));
    });

    it('restores local info, forgets the stored match and disables future automatic matching', async () => {
        await useImportedSnapshotForLocalSong('local-info');
        expect(applyLocalSongMatchSelection).toHaveBeenCalledWith({
            songId: 'local-info',
            metadata: 'imported',
            cover: 'embedded',
            lyrics: 'automatic',
            setNoAutoMatch: true,
            forgetOnlineMatch: true,
        });
    });

    it('skips noAutoMatch songs and never exceeds two searches', async () => {
        let active = 0;
        let maxActive = 0;
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockImplementation(async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise(resolve => setTimeout(resolve, 5));
            active -= 1;
            return candidate;
        });
        const result = await batchAutoMatchLocalSongMetadata([
            song('skip', { noAutoMatch: true }), song('one'), song('two'), song('three'),
        ]);
        expect(maxActive).toBe(2);
        expect(result.updates.find(update => update.songId === 'skip')?.status).toBe('skipped');
        expect(findAutomaticOnlineMetadataCandidate).toHaveBeenCalledTimes(3);
    });

    it('stops before applying an in-flight result after cancellation', async () => {
        const controller = new AbortController();
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockImplementation(async () => {
            controller.abort();
            return candidate;
        });
        const result = await batchAutoMatchLocalSongMetadata([song('cancelled')], { signal: controller.signal });
        expect(result.cancelled).toBe(true);
        expect(applyAutoMatchedOnlineMetadata).not.toHaveBeenCalled();
        expect(recordLocalSongMetadataMatchState).not.toHaveBeenCalled();
    });

    describe('near candidates', () => {
        const near = { ...candidate, songId: 'near-mid', artists: [{ name: 'Composer' }], artistMatched: false, score: 72 };

        it('reports the near candidate with the no-match it records, and stores nothing of it', async () => {
            vi.mocked(findAutomaticOnlineMetadataCandidate).mockImplementation(async (_song, _signal, _target, options) => {
                options?.onNear?.(near);
                return null;
            });
            const result = await batchAutoMatchLocalSongMetadata([song('ost')]);
            expect(result.updates).toEqual([{ songId: 'ost', status: 'no-match', nearCandidate: near }]);
            expect(recordLocalSongMetadataMatchState).toHaveBeenCalledOnce();
            expect(applyAutoMatchedOnlineMetadata).not.toHaveBeenCalled();
        });

        it('stores a confirmed one through the field plan, without searching', async () => {
            const result = await batchApplyConfirmedLocalSongMetadata([{ song: song('ost'), candidate: near }]);
            expect(findAutomaticOnlineMetadataCandidate).not.toHaveBeenCalled();
            expect(applyLocalSongMatchSelection).not.toHaveBeenCalled();
            expect(applyAutoMatchedOnlineMetadata).toHaveBeenCalledWith('ost', expect.objectContaining({
                source: 'qq', songId: 'near-mid', artists: [{ name: 'Composer' }],
            }), expect.any(Object), expect.any(Number), { signal: undefined });
            expect(result.updates).toEqual([expect.objectContaining({ songId: 'ost', status: 'matched', changed: true, candidate: near })]);
        });

        it('stores none for a song that must not be matched, and records no failure when the write fails', async () => {
            vi.mocked(applyAutoMatchedOnlineMetadata).mockRejectedValue(new Error('database'));
            const result = await batchApplyConfirmedLocalSongMetadata([
                { song: song('local-info', { noAutoMatch: true }), candidate: near },
                { song: song('broken'), candidate: near },
            ], { concurrency: 1 });
            expect(result.updates.map(update => [update.songId, update.status])).toEqual([['local-info', 'skipped'], ['broken', 'failed']]);
            expect(applyAutoMatchedOnlineMetadata).toHaveBeenCalledTimes(1);
            expect(recordLocalSongMetadataMatchState).not.toHaveBeenCalled();
        });

        it('stores nothing once cancelled', async () => {
            const controller = new AbortController();
            controller.abort();
            const result = await batchApplyConfirmedLocalSongMetadata([{ song: song('ost'), candidate: near }], { signal: controller.signal });
            expect(result).toEqual({ updates: [], cancelled: true });
            expect(applyAutoMatchedOnlineMetadata).not.toHaveBeenCalled();
        });
    });
});
