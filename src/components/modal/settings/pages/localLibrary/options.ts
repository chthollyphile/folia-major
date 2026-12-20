import { isLocalLibraryAutoScanSupported } from '../../../../../services/localLibraryAutoScan';
import { option, type SettingsGroupDef } from '../../kit';

// src/components/modal/settings/pages/localLibrary/options.ts
// The groups and options of the 本地曲库 page, declared apart from the page so the files that draw its groups name
// the same ones. The group ids are places other code opens the settings on (settingsAnchorModel.ts).

export const FILL: SettingsGroupDef = { id: 'localLibraryOnlineFill', titleKey: 'options.localLibraryOnlineFill' };
export const LYRICS: SettingsGroupDef = { id: 'localLibraryLyrics', titleKey: 'options.localLibraryLyrics' };
// Drawn only where the browser can watch a folder (FolderWatchGroup).
export const WATCH: SettingsGroupDef = { id: 'localLibraryWatch', titleKey: 'options.localLibraryWatch', available: isLocalLibraryAutoScanSupported };
export const IGNORE: SettingsGroupDef = { id: 'localLibraryIgnoreRules', titleKey: 'options.localLibraryIgnoreRules' };

export const O = {
    autoMatchLyrics: option(FILL, 'localLibraryAutoMatchLyrics', 'options.localLibraryAutoMatchLyrics'),
    autoMatchTitle: option(FILL, 'localLibraryAutoMatchTitle', 'options.localLibraryAutoMatchTitle'),
    autoMatchArtists: option(FILL, 'localLibraryAutoMatchArtists', 'options.localLibraryAutoMatchArtists'),
    autoMatchAlbum: option(FILL, 'localLibraryAutoMatchAlbum', 'options.localLibraryAutoMatchAlbum'),
    autoMatchCover: option(FILL, 'localLibraryAutoMatchCover', 'options.localLibraryAutoMatchCover'),
    fillMissing: option(FILL, 'localLibraryFillMissing', 'options.localLibraryFillMissing'),
    restoreAll: option(FILL, 'localLibraryRestoreAll', 'options.localLibraryRestoreAll'),
    localPriority: option(LYRICS, 'localLyricsPriority', 'options.localLyricsPriority'),
    autoScan: option(WATCH, 'localLibraryAutoScan', 'options.localLibraryAutoScan'),
    ignoreFiles: option(IGNORE, 'localLibraryIgnoreFiles', 'options.localLibraryIgnoreFiles'),
    ignoredFolders: option(IGNORE, 'localLibraryIgnoredFolders', 'options.localLibraryIgnoredFolders'),
};
