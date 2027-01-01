import type { LocalLibraryAssignment, LocalLibraryEntity, LocalLibraryEntityKind } from '../types/localLibrary';

// src/utils/localLibraryIndex.ts
// Builds reusable alias and assignment indexes for resolver and GridView adapters.

export interface LocalLibraryIndex {
  entitiesById: Map<string, LocalLibraryEntity>;
  entityIdsByAlias: Map<string, string[]>;
  assignmentsBySongId: Map<string, LocalLibraryAssignment>;
}

export const buildLocalLibraryIndex = (
  entities: LocalLibraryEntity[],
  assignments: LocalLibraryAssignment[] = [],
): LocalLibraryIndex => {
  const entityIdsByAlias = new Map<string, string[]>();
  entities.forEach(entity => {
    entity.normalizedAliases.forEach(alias => {
      const key = `${entity.kind}:${alias}`;
      entityIdsByAlias.set(key, [...(entityIdsByAlias.get(key) || []), entity.id]);
    });
  });
  return {
    entitiesById: new Map(entities.map(entity => [entity.id, entity])),
    entityIdsByAlias,
    assignmentsBySongId: new Map(assignments.map(assignment => [assignment.songId, assignment])),
  };
};

const cachedIndexes = new WeakMap<readonly LocalLibraryAssignment[], {
  entities: readonly LocalLibraryEntity[];
  entityCount: number;
  assignmentCount: number;
  index: LocalLibraryIndex;
}>();

/**
 * The index of a catalog read once and then only read (getLocalLibraryCatalogSnapshot, the useLocalLibraryCatalog
 * state): built on the first ask and kept with the catalog's arrays, so the display paths that each ask for it (a play,
 * every song of a restored queue, a page of search results) index a large library once and not once per song. Arrays
 * that grew or shrank since are indexed again; a catalog built up in place (an import, a migration) uses
 * buildLocalLibraryIndex.
 */
export const getLocalLibraryIndex = (
  entities: LocalLibraryEntity[],
  assignments: LocalLibraryAssignment[],
): LocalLibraryIndex => {
  const cached = cachedIndexes.get(assignments);
  if (
    cached
    && cached.entities === entities
    && cached.entityCount === entities.length
    && cached.assignmentCount === assignments.length
  ) {
    return cached.index;
  }
  const index = buildLocalLibraryIndex(entities, assignments);
  cachedIndexes.set(assignments, { entities, entityCount: entities.length, assignmentCount: assignments.length, index });
  return index;
};

export const followEntityRedirect = (
  entityId: string,
  entitiesById: Map<string, LocalLibraryEntity>,
): string | undefined => {
  let current = entitiesById.get(entityId);
  const visited = new Set<string>();
  while (current?.mergedInto && !visited.has(current.id)) {
    visited.add(current.id);
    current = entitiesById.get(current.mergedInto);
  }
  return current?.id;
};

export const getActiveEntities = (
  entities: LocalLibraryEntity[],
  kind?: LocalLibraryEntityKind,
) => entities.filter(entity => !entity.mergedInto && (!kind || entity.kind === kind));

