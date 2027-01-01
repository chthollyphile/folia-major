import { describe, expect, it } from 'vitest';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '@/types/localLibrary';
import { getLocalLibraryIndex } from '@/utils/localLibraryIndex';

// test/unit/localLibrary/localLibraryIndexCache.test.ts
// A catalog read once is indexed once (a play, every song of a restored queue and a page of search results ask for its
// index; #1507 performance): the same arrays give the same index, other arrays or arrays that grew give a new one.

const album = (id: string): LocalLibraryEntity => ({
    id, kind: 'album', displayName: id, aliases: [id], normalizedAliases: [id], createdAt: 1, updatedAt: 1,
});
const assigned = (songId: string, albumEntityId: string): LocalLibraryAssignment => ({
    songId, artistEntityIds: [], artistOrigin: 'import', albumEntityId, albumOrigin: 'import', updatedAt: 1,
});

describe('getLocalLibraryIndex', () => {
    it('indexes the same catalog arrays once', () => {
        const entities = [album('al-1')];
        const assignments = [assigned('a', 'al-1')];
        const index = getLocalLibraryIndex(entities, assignments);
        expect(getLocalLibraryIndex(entities, assignments)).toBe(index);
        expect(index.assignmentsBySongId.get('a')?.albumEntityId).toBe('al-1');
    });

    it('indexes again for another read of the catalog, or for arrays that grew since', () => {
        const entities = [album('al-1')];
        const assignments = [assigned('a', 'al-1')];
        const index = getLocalLibraryIndex(entities, assignments);
        expect(getLocalLibraryIndex([...entities], assignments)).not.toBe(index);
        expect(getLocalLibraryIndex(entities, [...assignments])).not.toBe(index);

        const grown = getLocalLibraryIndex(entities, assignments);
        assignments.push(assigned('b', 'al-1'));
        const regrown = getLocalLibraryIndex(entities, assignments);
        expect(regrown).not.toBe(grown);
        expect(regrown.assignmentsBySongId.get('b')?.albumEntityId).toBe('al-1');
        entities.push(album('al-2'));
        expect(getLocalLibraryIndex(entities, assignments).entitiesById.has('al-2')).toBe(true);
    });
});
