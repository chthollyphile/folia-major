import type { ModExternalSource, ModRuntimeInfo, ModSourceStateRow } from '../../mods/types';
import type { ExternalSourceTarget } from './externalSourceInstall';

// src/components/external-sources/externalSourceHolders.ts
// Whether a mod holds a source Folia no longer ships (the trusted table's external rows, `externalSources` of the source
// states answer): one judgment for the external sources notice and "Settings → Sources". Held means a source row has
// its id (a mod that took it over, or one installed and waiting for its confirmation), or an installed mod replaces
// it: one claiming its id, or the Awesome-Folia entry's own mod (on but running under its own id, kept off by the
// community mods switch, or not run because this start skipped mods; "Settings → Sources" and the mods page say what
// each of those needs).

/** A source row has the id. */
export const heldByRow = (rows: readonly Pick<ModSourceStateRow, 'sourceId'>[], sourceId: string): boolean => (
    rows.some((row) => row.sourceId === sourceId)
);

/**
 * An installed mod replaces `sourceId`: it claims that id, or it is the Awesome-Folia entry `awesome`. Its claim is
 * listed only while it runs, so the entry's own id also finds one that this start did not run.
 */
export const replacementInstalled = (mods: readonly ModRuntimeInfo[], sourceId: string, awesome: string): boolean => mods.some((mod) => (
    mod.id === awesome || (mod.sources ?? []).some((source) => source.claims === sourceId)
));

/** The external sources that name an Awesome-Folia entry and that nothing holds, in the answer's order. */
export const unheldExternalSources = (
    externalSources: Readonly<Record<string, ModExternalSource>>,
    rows: readonly Pick<ModSourceStateRow, 'sourceId'>[],
    mods: readonly ModRuntimeInfo[],
): ExternalSourceTarget[] => Object.entries(externalSources).flatMap(([sourceId, external]) => (
    external.awesome && !heldByRow(rows, sourceId) && !replacementInstalled(mods, sourceId, external.awesome)
        ? [{ sourceId, awesome: external.awesome }]
        : []
));

/**
 * The unheld external sources "Settings → Sources" lists: none before the mod list was read (a replacement installed
 * but holding no row is not known yet), nor while the mod system's master switch is off (the user's mods are not
 * discovered then, so who holds a source is not known, and nothing could be installed).
 */
export const listedUnheldExternalSources = (
    known: { modSystemEnabled: boolean; modsRead: boolean },
    externalSources: Readonly<Record<string, ModExternalSource>>,
    rows: readonly Pick<ModSourceStateRow, 'sourceId'>[],
    mods: readonly ModRuntimeInfo[],
): ExternalSourceTarget[] => (
    known.modSystemEnabled && known.modsRead ? unheldExternalSources(externalSources, rows, mods) : []
);
