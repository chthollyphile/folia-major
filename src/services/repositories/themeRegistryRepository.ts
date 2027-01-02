import { appDatabase, type ThemeRegistryRecord } from '../appDatabase';

// src/services/repositories/themeRegistryRepository.ts
// Encapsulates the dedicated theme sync registry table.

// Only a full library sync needs every record. Playback looks up one song's primary keys.
export const readThemeRegistryEntries = async <T>(fingerprints?: string[]): Promise<T[]> => {
    const table = appDatabase.theme_registry;
    if (!fingerprints) return await table.toArray() as T[];
    return (await table.bulkGet(fingerprints)).filter(entry => entry !== undefined) as T[];
};

export const writeThemeRegistryEntries = async <T extends ThemeRegistryRecord>(entries: T[]): Promise<void> => {
  if (entries.length > 0) {
    await appDatabase.theme_registry.bulkPut(entries);
  }
};

