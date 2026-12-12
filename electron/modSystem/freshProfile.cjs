'use strict';

// electron/modSystem/freshProfile.cjs
// Whether this start is a fresh profile's: the one judgment main.cjs makes once, before anything writes either store,
// for the two things a fresh profile gets — the community mods switch recorded as on (communityMods.cjs) and the start
// prompt's sources page owed (modSystem.cjs). Both are wrong for a profile that only lost its config store: an
// upgraded listener's mod-system store still holds which mods they enabled and trusted, and turning community mods on
// there would run those again without asking. So fresh means both stores are empty; a store that cannot be read
// counts as not empty (fail closed: an upgraded profile keeps its switches).

/** The mod-system store's name (electron-store `name`): enable records, trust digests, source states. */
const MOD_SYSTEM_STORE_NAME = 'mod-system';

// Entries a store holds (electron-store `size`); null when it cannot be read.
const entryCount = (readStore) => {
    try {
        const size = readStore()?.size;
        return typeof size === 'number' ? size : null;
    } catch {
        return null;
    }
};

/**
 * `readConfigStore` and `readModSystemStore` hand back the main config store and the mod-system store (each with
 * electron-store's `size`). Fresh only when both read and both are empty.
 */
const isFreshProfile = ({ readConfigStore, readModSystemStore }) => (
    entryCount(readConfigStore) === 0 && entryCount(readModSystemStore) === 0
);

module.exports = { MOD_SYSTEM_STORE_NAME, isFreshProfile };
