import { create } from 'zustand';
import { getStoredBoolean, setStoredBoolean } from './storagePrimitives';
import type { LocalSongAutoMatchSettings } from '../types/localLibrary';

// src/stores/useLocalLibrarySettingsStore.ts
// Local-library behaviour settings: whether the app watches the imported folders and rescans them by
// itself, and which parts of a local song may be filled in from an online match. The watcher runtime
// lives in services/localLibraryAutoScan.ts and the online fill in services/localMetadataFill.ts; both
// subscribe to this store rather than being driven by the settings UI.

export type { LocalSongAutoMatchSettings };

const AUTO_SCAN_STORAGE_KEY = 'local_library_auto_scan';
const AUTO_MATCH_LYRICS_STORAGE_KEY = 'local_library_auto_match_lyrics';
const AUTO_MATCH_TITLE_STORAGE_KEY = 'local_library_auto_match_title';
const AUTO_MATCH_ARTISTS_STORAGE_KEY = 'local_library_auto_match_artists';
const AUTO_MATCH_ALBUM_STORAGE_KEY = 'local_library_auto_match_album';
const AUTO_MATCH_COVER_STORAGE_KEY = 'local_library_auto_match_cover';

export type LocalSongAutoMatchSettingKey = keyof LocalSongAutoMatchSettings;

export type LocalLibrarySettingsState = LocalSongAutoMatchSettings & {
    /** On by default (the maintainer's call, 2026-11-22): new files in the imported folders show up without a manual rescan. A stored choice is kept. */
    autoScanEnabled: boolean;
    setAutoScanEnabled: (enabled: boolean) => void;
    toggleAutoScan: () => void;
    setAutoMatchSetting: (key: LocalSongAutoMatchSettingKey, enabled: boolean) => void;
    toggleAutoMatchSetting: (key: LocalSongAutoMatchSettingKey) => void;
};

const storeAutoMatchSetting = (key: LocalSongAutoMatchSettingKey, enabled: boolean): void => {
    switch (key) {
        case 'autoMatchLyrics': setStoredBoolean(AUTO_MATCH_LYRICS_STORAGE_KEY, enabled); return;
        case 'autoMatchTitle': setStoredBoolean(AUTO_MATCH_TITLE_STORAGE_KEY, enabled); return;
        case 'autoMatchArtists': setStoredBoolean(AUTO_MATCH_ARTISTS_STORAGE_KEY, enabled); return;
        case 'autoMatchAlbum': setStoredBoolean(AUTO_MATCH_ALBUM_STORAGE_KEY, enabled); return;
        case 'autoMatchCover': setStoredBoolean(AUTO_MATCH_COVER_STORAGE_KEY, enabled); return;
    }
};

export const useLocalLibrarySettingsStore = create<LocalLibrarySettingsState>((set, get) => ({
    autoScanEnabled: getStoredBoolean(AUTO_SCAN_STORAGE_KEY, true),
    // All on by default: the library keeps filling in what its files lack; it only no longer overrides them.
    autoMatchLyrics: getStoredBoolean(AUTO_MATCH_LYRICS_STORAGE_KEY, true),
    autoMatchTitle: getStoredBoolean(AUTO_MATCH_TITLE_STORAGE_KEY, true),
    autoMatchArtists: getStoredBoolean(AUTO_MATCH_ARTISTS_STORAGE_KEY, true),
    autoMatchAlbum: getStoredBoolean(AUTO_MATCH_ALBUM_STORAGE_KEY, true),
    autoMatchCover: getStoredBoolean(AUTO_MATCH_COVER_STORAGE_KEY, true),

    setAutoScanEnabled: (enabled) => {
        setStoredBoolean(AUTO_SCAN_STORAGE_KEY, enabled);
        set({ autoScanEnabled: enabled });
    },

    toggleAutoScan: () => get().setAutoScanEnabled(!get().autoScanEnabled),

    setAutoMatchSetting: (key, enabled) => {
        storeAutoMatchSetting(key, enabled);
        set({ [key]: enabled } as Partial<LocalSongAutoMatchSettings>);
    },

    toggleAutoMatchSetting: (key) => get().setAutoMatchSetting(key, !get()[key]),
}));

export const getLocalSongAutoMatchSettings = (): LocalSongAutoMatchSettings => {
    const state = useLocalLibrarySettingsStore.getState();
    return {
        autoMatchLyrics: state.autoMatchLyrics,
        autoMatchTitle: state.autoMatchTitle,
        autoMatchArtists: state.autoMatchArtists,
        autoMatchAlbum: state.autoMatchAlbum,
        autoMatchCover: state.autoMatchCover,
    };
};
