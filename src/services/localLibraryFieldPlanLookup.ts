import type { LocalLibraryEntity, LocalLibraryEntityKind } from '../types/localLibrary';
import type { LocalLibraryIndex } from '../utils/localLibraryIndex';
import { cleanLocalLibraryName, normalizeLocalLibraryName } from '../utils/localLibraryNames';
import { resolveLocalLibraryEntity } from '../utils/localLibraryResolver';
import { appDatabase } from './appDatabase';
import { createLocalLibraryEntityId } from './localLibraryCatalogInternals';

// src/services/localLibraryFieldPlanLookup.ts
// The entities one batch of field-plan writes needs (localLibraryFieldPlanWrites.ts), read by index inside the
// batch's transaction: those carrying one of the batch's names, and those its current assignments point at, with
// their redirect chains. The index is built once per batch and kept up to date as names create new entities, so
// resolving costs nothing per entity of the library (the way localLibraryImportLookup.ts does it for imports).
//
// Call inside a Dexie read-write transaction over local_library_entities. Only Dexie requests are awaited here:
// awaiting a promise that settles without one inside the transaction commits it early (see that file's header).

export interface FieldPlanEntityNeeds {
    names: Array<{ kind: LocalLibraryEntityKind; name: string }>;
    /** Ids the current assignments hold: resolving prefers them, so they and their redirects must be known. */
    entityIds: string[];
}

export interface FieldPlanEntityLookup {
    /** Ids of the entities the names resolve to, creating (and indexing) new ones where none fits. */
    resolve: (kind: LocalLibraryEntityKind, names: readonly string[], preferredEntityIds: readonly string[]) => string[];
    /** The entities created by resolve, to be written with the batch. */
    created: LocalLibraryEntity[];
}

const aliasKey = (kind: LocalLibraryEntityKind, normalized: string) => `${kind}:${normalized}`;

const normalizedName = (name: string): string | undefined => {
    const cleaned = cleanLocalLibraryName(name);
    return cleaned ? normalizeLocalLibraryName(cleaned) : undefined;
};

const indexEntity = (index: LocalLibraryIndex, entity: LocalLibraryEntity) => {
    index.entitiesById.set(entity.id, entity);
    entity.normalizedAliases.forEach(alias => {
        const key = aliasKey(entity.kind, alias);
        const ids = index.entityIdsByAlias.get(key) ?? [];
        if (!ids.includes(entity.id)) index.entityIdsByAlias.set(key, [...ids, entity.id]);
    });
};

const createLookup = (index: LocalLibraryIndex): FieldPlanEntityLookup => {
    const created: LocalLibraryEntity[] = [];
    return {
        created,
        resolve: (kind, names, preferredEntityIds) => {
            const ids: string[] = [];
            names.forEach(name => {
                const resolved = resolveLocalLibraryEntity({
                    entities: [],
                    index,
                    kind,
                    name,
                    preferredEntityIds: [...preferredEntityIds],
                    createId: createLocalLibraryEntityId,
                });
                if (!resolved) return;
                if (resolved.created) {
                    created.push(resolved.entity);
                    indexEntity(index, resolved.entity);
                }
                ids.push(resolved.entity.id);
            });
            return Array.from(new Set(ids));
        },
    };
};

/** A lookup that reads nothing, for a batch that resolves no names. */
export const emptyFieldPlanEntityLookup = (): FieldPlanEntityLookup => createLookup({
    entitiesById: new Map(),
    entityIdsByAlias: new Map(),
    assignmentsBySongId: new Map(),
});

/** Whether prefetchFieldPlanEntityLookup has anything to read (await it only then). */
export const fieldPlanEntityNeedsReads = (needs: FieldPlanEntityNeeds): boolean => (
    needs.entityIds.length > 0 || needs.names.some(({ name }) => normalizedName(name) !== undefined)
);

/** Reads what `needs` names; call only when fieldPlanEntityNeedsReads(needs). */
export const prefetchFieldPlanEntityLookup = async (needs: FieldPlanEntityNeeds): Promise<FieldPlanEntityLookup> => {
    const index: LocalLibraryIndex = { entitiesById: new Map(), entityIdsByAlias: new Map(), assignmentsBySongId: new Map() };
    const wanted = new Set(needs.names.flatMap(({ kind, name }) => {
        const normalized = normalizedName(name);
        return normalized ? [aliasKey(kind, normalized)] : [];
    }));
    const aliases = Array.from(new Set(Array.from(wanted, key => key.slice(key.indexOf(':') + 1))));
    const aliasRows = aliases.length > 0
        ? await appDatabase.local_library_entities.where('normalizedAliases').anyOf(aliases).toArray()
        : [];
    aliasRows.forEach(entity => indexEntity(index, entity));

    // Redirect chains and the assignments' own entities, step by step; nothing is awaited once nothing is missing.
    const missing = new Set<string>();
    const pendingOf = (ids: Iterable<string>) => Array.from(new Set(ids)).filter(id => !index.entitiesById.has(id) && !missing.has(id));
    let pending = pendingOf([
        ...needs.entityIds,
        ...aliasRows.flatMap(entity => (entity.mergedInto ? [entity.mergedInto] : [])),
    ]);
    while (pending.length > 0) {
        const requested = pending;
        const rows = await appDatabase.local_library_entities.bulkGet(requested);
        requested.forEach((id, position) => {
            const entity = rows[position];
            if (entity) indexEntity(index, entity);
            else missing.add(id);
        });
        pending = pendingOf(rows.flatMap(entity => (entity?.mergedInto ? [entity.mergedInto] : [])));
    }
    return createLookup(index);
};
