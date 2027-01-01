import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETTING_DESTINATIONS, SETTINGS_GROUPS } from '../../../src/services/settingsTransfer/settingDestinations';
import { SETTINGS_CATALOG } from '../../../src/services/settingsTransfer/settingsCatalog';
import { rendererKeysInUse, storeFilesOf, storeKeysOf } from '../dedicatus/contracts/rendererKeysInUse';

// test/unit/settingsTransfer/settingsCatalogCoverage.test.ts
// A setting reaches another machine only if settingDestinations.ts says where it goes. One that is
// in the table nowhere does not fail anything by itself: the export keeps working and quietly leaves
// that setting behind. D507 already fails on a renderer key the table does not name; this adds the
// keys only the stores' own scan sees (written through a helper the D507 scan cannot follow), and
// checks what the bundle reads out of the table.

const REPO_ROOT = path.resolve(__dirname, '../../..');
const storeKeys = storeKeysOf(REPO_ROOT);
const destinations = new Map(Object.entries(SETTING_DESTINATIONS));

describe('settings catalog coverage', () => {
    it('reads some keys from the stores, so a broken scan is not a silent pass', () => {
        expect(storeFilesOf(REPO_ROOT).length).toBeGreaterThan(20);
        expect(storeKeys.size).toBeGreaterThan(100);
    });

    it('says where every key the stores store goes', () => {
        const unaccounted = [...storeKeys].filter(key => !destinations.has(key)).sort();
        expect(
            unaccounted,
            'A setting the stores store is not in settingDestinations.ts: it would be silently left out '
            + 'of an exported bundle. Add a line there: bundle(group, type), config(field), or local(why).',
        ).toEqual([]);
    });

    it('names no key that nothing stores any more', () => {
        const inUse = rendererKeysInUse(REPO_ROOT);
        expect([...destinations.keys()].filter(key => !inUse.has(key)).sort()).toEqual([]);
    }, 30_000);

    it('carries every bundle key, and only those, in a group the export dialog lists', () => {
        const bundleKeys = [...destinations].filter(([, destination]) => destination.to === 'bundle').map(([key]) => key);
        expect(SETTINGS_CATALOG.map(entry => entry.key)).toEqual(bundleKeys);
        expect(SETTINGS_CATALOG.filter(entry => !SETTINGS_GROUPS.includes(entry.group))).toEqual([]);
    });
});
