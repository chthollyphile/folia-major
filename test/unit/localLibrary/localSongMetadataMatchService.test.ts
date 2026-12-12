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
    batchAutoMatchLocalSongMetadata,
    useImportedSnapshotForLocalSong,
} from '@/services/localSongMetadataMatchService';

// test/unit/localLibrary/localSongMetadataMatchService.test.ts
// Covers manual-command routing, the automatic fill's write path and search target, cancellation, and the two-worker limit.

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
        expect(fetchCoverBlob).toHaveBeenCalledWith(candidate.coverUrl, undefined);
        expect(storeLocalSongOnlineCover).toHaveBeenCalledWith('cover', expect.any(Blob));
        expect(result.updates[0].status).toBe('matched-cover-failed');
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

    it('restores local info and disables future automatic matching', async () => {
        await useImportedSnapshotForLocalSong('local-info');
        expect(applyLocalSongMatchSelection).toHaveBeenCalledWith({
            songId: 'local-info',
            metadata: 'imported',
            cover: 'embedded',
            lyrics: 'automatic',
            setNoAutoMatch: true,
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
});
