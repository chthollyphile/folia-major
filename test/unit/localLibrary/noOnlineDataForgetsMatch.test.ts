// @builtin-sources
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs, patchLocalSongLyricMatch } from '../../../src/services/localLibraryCatalogService';
import { applyAutoMatchedOnlineMetadata } from '../../../src/services/localLibraryFieldPlanWrites';
import { enqueueLocalMetadataFill, resetLocalMetadataFill } from '../../../src/services/localMetadataFill';
import { applyOnlineMetadataCandidate, useImportedSnapshotForLocalSong } from '../../../src/services/localSongMetadataMatchService';
import type { OnlineMetadataCandidate } from '../../../src/services/onlineMetadataSearchService';
import { localSongLyricMatchInfo, saveLocalSongNoMatch } from '../../../src/components/modal/lyric-match/localSongMatch';
import { loadLocalSongShownMetadata } from '../../../src/services/localSongShownMetadata';
import { getLocalCoverUrl } from '../../../src/library/core/home/localHomeModel';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import { shouldRunLocalSongAutomaticMatch } from '../../../src/utils/lyrics/localSongMatchContext';
import type { LocalSong } from '../../../src/types';

// test/unit/localLibrary/noOnlineDataForgetsMatch.test.ts
// "Don't use online data" (the lyric window's saveLocalSongNoMatch, the metadata dialog's useImportedSnapshotForLocalSong)
// against a real (fake-indexeddb) library: the stored online match is forgotten whichever way it was taken, so its
// identity no longer drives the lyric match and the home grid no longer falls back to its cover. The lyric match stays,
// and the lyric match window, opened again, searches the file's values (localSongLyricMatchInfo, as the window reads it).

vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({
    cacheLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn(),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn().mockResolvedValue(undefined),
}));
// Every platform takes part: a stored identity would then drive the lyric match despite noAutoMatch.
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: ['qq'], skipped: [] }),
    isParticipantReady: () => true,
    participantSkipReason: () => undefined,
}));

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };
const COVER = 'https://example.test/cover.jpg';

const fromFileName = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: 'Name Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    duration: 200000,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const candidate: OnlineMetadataCandidate = {
    source: 'qq',
    songId: 'picked',
    title: 'Picked Title',
    artists: [{ name: 'Picked Artist' }],
    album: { id: 'album', name: 'Picked Album' },
    coverUrl: COVER,
    durationMs: 200000,
    score: 95,
    titleMatched: true,
    artistMatched: true,
    albumMatched: true,
    durationMatched: true,
    raw: { id: 'picked', name: 'Picked Title', artists: [], album: { id: 0, name: '' }, durationMs: 200000 },
};

/** A strict match filled the song, as the background fill does. */
const matchAutomatically = (songId: string) => applyAutoMatchedOnlineMetadata(songId, {
    source: 'qq', songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' }, coverUrl: COVER,
}, ALL_ON);

const read = async (songId: string) => (await appDatabase.local_music.get(songId))!;

describe('"don\'t use online data"', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        await resetLocalMetadataFill();
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    it.each([
        ['the lyric window, over an automatic match', matchAutomatically, saveLocalSongNoMatch],
        ['the lyric window, over a match picked by hand', async (songId: string) => {
            await applyOnlineMetadataCandidate(await read(songId), candidate, { useOnlineMetadata: true, useOnlineCover: true });
        }, saveLocalSongNoMatch],
        ['the metadata dialog, over an automatic match', matchAutomatically, useImportedSnapshotForLocalSong],
        ['the metadata dialog, over a match picked by hand', async (songId: string) => {
            await applyOnlineMetadataCandidate(await read(songId), candidate, { useOnlineMetadata: true, useOnlineCover: true });
        }, useImportedSnapshotForLocalSong],
    ])('forgets the stored match: %s', async (_name, match, noOnlineData) => {
        await assignImportedSongs([fromFileName('song')]);
        await match('song');
        await patchLocalSongLyricMatch('song', {
            matchedLyrics: { lines: [], isWordByWord: false }, matchedLyricsSongId: 'lyric', matchedLyricsSource: 'qq',
        });
        const matched = await read('song');
        expect(matched.onlineMetadata?.coverUrl).toBe(COVER);
        expect(shouldRunLocalSongAutomaticMatch({ ...matched, noAutoMatch: true })).toBe(true);
        // Before, the window searched what the match had put in place of the file's names.
        expect(localSongLyricMatchInfo(matched, await loadLocalSongShownMetadata(matched)).title).not.toBe('Name Title');

        await noOnlineData('song');

        const song = await read('song');
        expect(song).toMatchObject({
            title: 'Name Title', titleOrigin: 'import', noAutoMatch: true, useOnlineCover: false,
            metadataMatchState: { result: 'restored' },
            matchedLyricsSongId: 'lyric',
        });
        expect(song.onlineMetadata).toBeUndefined();
        // Playing it no longer matches lyrics by the online identity.
        expect(shouldRunLocalSongAutomaticMatch(song)).toBe(false);
        // The home grid has no online cover to fall back to: the song has no picture of its own.
        expect(getLocalCoverUrl([song], () => null)).toBeUndefined();
        // The lyric match window searches what the file says, not what the match had.
        expect(localSongLyricMatchInfo(song, await loadLocalSongShownMetadata(song))).toEqual({
            title: 'Name Title', artist: 'Name Artist', album: '', durationMs: 200000,
        });
        // Nor is it searched again ("match all missing" included: the user asked for the file's own data).
        await expect(enqueueLocalMetadataFill('all', { force: true })).resolves.toBe(0);
    });
});
