import {
    SETTING_DESTINATIONS,
    SETTINGS_GROUPS,
    type SettingsGroupId,
    type SettingsValueType,
} from './settingDestinations';

// src/services/settingsTransfer/settingsCatalog.ts
// What a whole-settings bundle carries: the keys settingDestinations.ts sends to the bundle, with
// their group and type, in the table's order. Which keys those are is decided there, one line per
// key; this file only reads that table for the bundle and the import plan.

export { SETTINGS_GROUPS, type SettingsGroupId, type SettingsValueType };

export type SettingsCatalogEntry = {
    /** The localStorage key, written and read verbatim: published keys are never renamed. */
    key: string;
    group: SettingsGroupId;
    type: SettingsValueType;
    /** For a key whose meaning needs a word: what it holds. */
    note?: string;
};

/** Every key the bundle carries, in the order settingDestinations.ts lists them. */
export const SETTINGS_CATALOG: SettingsCatalogEntry[] = Object.entries(SETTING_DESTINATIONS).flatMap(
    ([key, destination]) => (destination.to === 'bundle'
        ? [{
            key,
            group: destination.group,
            type: destination.type,
            ...(destination.note === undefined ? {} : { note: destination.note }),
        }]
        : []),
);

const CATALOG_BY_KEY = new Map(SETTINGS_CATALOG.map(item => [item.key, item]));

export const settingsCatalogEntry = (key: string): SettingsCatalogEntry | undefined => CATALOG_BY_KEY.get(key);

/** The catalog's entries of one group, in catalog order. */
export const settingsCatalogGroup = (group: SettingsGroupId): SettingsCatalogEntry[] => (
    SETTINGS_CATALOG.filter(item => item.group === group)
);
