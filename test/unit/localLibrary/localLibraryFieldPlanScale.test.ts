import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import { FIELD_PLAN_BATCH_SIZE, reconcileLocalSongFieldPlans, restoreAutoMatchedFieldPlans } from '../../../src/services/localLibraryFieldPlanWrites';
import { buildLocalLibraryIndex } from '../../../src/utils/localLibraryIndex';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';
import type { LocalLibraryEntity } from '../../../src/types/localLibrary';
import type * as LocalLibraryIndexModule from '../../../src/utils/localLibraryIndex';

// test/unit/localLibrary/localLibraryFieldPlanScale.test.ts
// Library-wide field-plan writes (a switch turned on or off, "restore all") on a library with many entities: the
// entities are read by the batch's names, never all of them, and no index is rebuilt per song, so the work does not
// grow with entities × songs (#1217 did the same for imports). Counts reads, not time.

vi.mock('../../../src/utils/localLibraryIndex', async (importOriginal) => {
    const real = await importOriginal<typeof LocalLibraryIndexModule>();
    return { ...real, buildLocalLibraryIndex: vi.fn(real.buildLocalLibraryIndex) };
});

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };
const SONGS = FIELD_PLAN_BATCH_SIZE * 2 + 13;
const UNRELATED_ENTITIES = 3000;
const ALBUMS = 20;

const song = (index: number): LocalSong => ({
    id: `song-${String(index).padStart(4, '0')}`,
    fileName: `${index}.flac`,
    filePath: `Library/${index}.flac`,
    folderName: 'Library',
    title: `Name ${index}`,
    titleOrigin: 'import',
    importedMetadata: { title: `Name ${index}`, titleSource: 'filename', artistNames: [], artistSource: 'none' },
    onlineMetadata: {
        source: 'qq',
        songId: `mid-${index}`,
        title: `Online ${index}`,
        artists: [{ name: `Online Artist ${index % ALBUMS}` }],
        album: { name: `Online Album ${index % ALBUMS}` },
        matchMode: 'strict',
        matchedAt: 1,
        fileSignature: `sig-${index}`,
    },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${index}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const unrelated = (index: number): LocalLibraryEntity => ({
    id: `unrelated-${index}`,
    kind: index % 2 === 0 ? 'artist' : 'album',
    displayName: `Unrelated ${index}`,
    aliases: [`Unrelated ${index}`],
    normalizedAliases: [`unrelated ${index}`],
    createdAt: 1,
    updatedAt: 1,
});

describe('library-wide field-plan writes at scale', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        await appDatabase.local_library_entities.bulkPut(Array.from({ length: UNRELATED_ENTITIES }, (_, index) => unrelated(index)));
        // Imported: every field from the file, the stored strict matches not shown yet; the fill below has all to do.
        await assignImportedSongs(Array.from({ length: SONGS }, (_, index) => song(index)));
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('fills and restores the whole library without reading every entity or indexing per song', async () => {
        const readAllEntities = vi.spyOn(appDatabase.local_library_entities, 'toArray');
        vi.mocked(buildLocalLibraryIndex).mockClear();

        const filled = await reconcileLocalSongFieldPlans('all', ALL_ON, undefined, { mode: 'fill' });
        const transactions = vi.spyOn(appDatabase, 'transaction');
        const songWrites = vi.spyOn(appDatabase.local_music, 'bulkPut');
        const restored = await restoreAutoMatchedFieldPlans('all');

        expect(filled.changedSongIds).toHaveLength(SONGS);
        expect(restored.changedSongIds).toHaveLength(SONGS);
        // Still in batches: one transaction and one write of the songs each, the forgotten matches in the same write.
        const batches = Math.ceil(SONGS / FIELD_PLAN_BATCH_SIZE);
        expect(transactions).toHaveBeenCalledTimes(batches);
        expect(songWrites).toHaveBeenCalledTimes(batches);
        expect(songWrites.mock.calls.map(([songs]) => songs.length)).toEqual([FIELD_PLAN_BATCH_SIZE, FIELD_PLAN_BATCH_SIZE, 13]);
        const songs = await appDatabase.local_music.toArray();
        expect(songs.filter(song => song.onlineMetadata !== undefined)).toHaveLength(0);
        expect(songs.filter(song => song.metadataMatchState?.result === 'restored')).toHaveLength(SONGS);
        expect(readAllEntities).not.toHaveBeenCalled();
        expect(buildLocalLibraryIndex).not.toHaveBeenCalled();

        // One entity per distinct name, shared across batches: the index is kept up to date as entities are made.
        const entities = await appDatabase.local_library_entities.toArray();
        expect(entities.filter(entity => entity.displayName.startsWith('Online Album'))).toHaveLength(ALBUMS);
        expect(entities.filter(entity => entity.displayName.startsWith('Online Artist'))).toHaveLength(ALBUMS);
    }, 30_000);
});
