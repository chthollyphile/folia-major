import { describe, expect, it, vi } from 'vitest';
import { createLocalSongRebuilder } from '@/components/app/playback/start/localSongRebuild';
import type { LocalSong, SongResult } from '@/types';
import type { LocalLibraryEntity } from '@/types/localLibrary';
import { buildLocalLibraryIndex } from '@/utils/localLibraryIndex';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';
import type * as LocalLibraryIndexModule from '@/utils/localLibraryIndex';

// test/unit/playback/localSongRebuild.test.ts
// Rebuilding the shown song and the queue after the library was read again: every local entry from its latest record
// and the catalog, with the catalog indexed once for the whole queue (not once per entry: a long queue over a large
// library blocked the main thread for about a second).

vi.mock('@/utils/localLibraryIndex', async (importOriginal) => {
    const actual = await importOriginal<typeof LocalLibraryIndexModule>();
    return { ...actual, buildLocalLibraryIndex: vi.fn(actual.buildLocalLibraryIndex) };
});

const record = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    title: `Title ${id}`,
    titleOrigin: 'import',
    importedMetadata: { title: `Title ${id}`, titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded' },
    duration: 1,
    fileSize: 1,
    fileSignature: 'sig',
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const shown = (songId: string): SongResult => ({
    id: songId, name: 'stale', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId }, sourceRef: { kind: 'local', mediaId: songId },
} as SongResult);

const online: SongResult = {
    id: 'o', name: 'Online', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'o' },
};

const artist: LocalLibraryEntity = {
    id: 'artist-1', kind: 'artist', displayName: 'Catalog Artist', normalizedAliases: ['catalog artist'],
    createdAt: 1, updatedAt: 1,
} as LocalLibraryEntity;

describe('createLocalSongRebuilder', () => {
    it('indexes the catalog once for the whole queue', () => {
        vi.mocked(buildLocalLibraryIndex).mockClear();
        const catalog = {
            entities: [artist],
            assignments: ['a', 'b', 'c'].map(songId => ({ songId, artistEntityIds: ['artist-1'], artistOrigin: 'import' as const, albumOrigin: 'import' as const, updatedAt: 1 })),
        };
        const rebuild = createLocalSongRebuilder([record('a'), record('b'), record('c')], catalog);

        const queue = [shown('a'), online, shown('b'), shown('c')].map(rebuild);

        expect(buildLocalLibraryIndex).toHaveBeenCalledTimes(1);
        expect(queue.map(song => song?.name)).toEqual(['Title a', 'Online', 'Title b', 'Title c']);
        expect(queue[0]?.artists.map(entry => entry.name)).toEqual(['Catalog Artist']);
        expect(queue[1]).toBe(online);
    });

    it('drops a local entry whose file left the library', () => {
        const rebuild = createLocalSongRebuilder([record('a')], { entities: [], assignments: [] });
        expect(rebuild(shown('gone'))).toBeNull();
    });
});
