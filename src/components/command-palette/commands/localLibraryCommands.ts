import { Eraser, WandSparkles } from 'lucide-react';
import type { LocalSongAutoMatchSettingKey } from '../../../stores/useLocalLibrarySettingsStore';
import type { CommandPaletteCommand, CommandPaletteContext } from '../types';
import { createSettingsAnchorCommand, createSettingsCommand, createToggleCommand, defineCommand } from '../commandFactories';

// src/components/command-palette/commands/localLibraryCommands.ts
// The 本地曲库 settings page's commands (settings group): opening the page and its folder watch and ignore rule groups,
// the folder auto scan switch, the five online fill switches, "match all missing" (offered on the predicate the page's
// button is enabled on) and "restore all to the file's metadata", which only opens the page's confirm dialog: it cannot
// be undone, so it has no execute key and never runs from here.
// No execute keys at all: the switches have no free prefix of their own, and a search finds them.

/** Folder auto scan: the same runtime check the settings group is drawn on. No context (contract tests) counts as available. */
const canAutoScan = (context?: CommandPaletteContext): boolean => context?.settings.canAutoScanLocalLibrary() ?? true;

const autoMatchToggle = (
    key: LocalSongAutoMatchSettingKey,
    id: string,
    title: string,
    description: string,
    keywords: string[],
): CommandPaletteCommand => createToggleCommand(
    id,
    'settings',
    title,
    description,
    [...keywords, 'local library', 'online fill', '本地曲库', '在线补全'],
    context => context.settings.toggleLocalLibraryAutoMatch(key),
);

export const localLibraryCommands: CommandPaletteCommand[] = [
    createSettingsCommand(
        'settings-local-library',
        'Local library settings',
        'Open the local library settings: online fill, local lyrics priority, folder watch and ignore rules',
        ['local library', 'library settings', 'online fill', 'foliaignore', '本地曲库', '曲库设置', '在线补全', '忽略规则'],
        'options',
        'localLibrary',
    ),
    createSettingsAnchorCommand(
        'settings-local-library-watch',
        'Local folder watch settings',
        'Open the auto scan settings for imported local folders',
        ['local folder watch', 'auto scan', 'watch folder', '本地文件夹监视', '自动扫描'],
        'localLibraryWatch',
        { isAvailable: canAutoScan },
    ),
    createToggleCommand(
        'local-library-auto-scan-toggle',
        'settings',
        'Auto scan local folders',
        'Turn automatic rescanning of imported local folders on or off',
        ['auto scan local', 'watch local folders', 'rescan folders', '自动扫描本地', '监视文件夹'],
        context => context.settings.toggleLocalLibraryAutoScan(),
        { isAvailable: canAutoScan },
    ),
    createSettingsAnchorCommand(
        'settings-local-library-ignore',
        'Local folder ignore rules',
        'View and edit the .foliaignore files of imported folders, and take ignored subfolders back in',
        ['foliaignore', 'ignore rules', 'exclude folder', 'ignored folders', '忽略规则', '排除文件夹', '忽略的文件夹'],
        'localLibraryIgnoreRules',
    ),
    autoMatchToggle(
        'autoMatchLyrics',
        'local-library-auto-match-lyrics-toggle',
        'Fill local song lyrics online',
        'Turn on or off looking for lyrics online when a local song has none',
        ['local lyrics online', 'match lyrics', 'auto match lyrics', '本地歌词', '自动匹配歌词', '在线歌词'],
    ),
    autoMatchToggle(
        'autoMatchTitle',
        'local-library-auto-match-title-toggle',
        'Fill local song titles online',
        'Turn on or off filling in a title the file lacks from an online match',
        ['match title', 'song name', 'auto match title', '歌名', '标题', '自动匹配歌名'],
    ),
    autoMatchToggle(
        'autoMatchArtists',
        'local-library-auto-match-artists-toggle',
        'Fill local song artists online',
        'Turn on or off filling in artists the file lacks from an online match',
        ['match artist', 'singer', 'auto match artist', '歌手', '艺术家', '自动匹配歌手'],
    ),
    autoMatchToggle(
        'autoMatchAlbum',
        'local-library-auto-match-album-toggle',
        'Fill local song albums online',
        'Turn on or off filling in an album the file lacks from an online match',
        ['match album', 'auto match album', '专辑', '自动匹配专辑'],
    ),
    autoMatchToggle(
        'autoMatchCover',
        'local-library-auto-match-cover-toggle',
        'Fill local song covers online',
        'Turn on or off using an online cover for local songs with no cover of their own',
        ['match cover', 'artwork', 'album art', 'auto match cover', '封面', '在线封面', '自动匹配封面'],
    ),
    defineCommand({
        id: 'local-library-fill-missing',
        group: 'settings',
        title: 'Match all missing local metadata',
        description: 'Queue every local song that lacks a title, artist, album or cover whose switch is on',
        keywords: ['match all missing', 'fill missing metadata', 'local library match', 'batch match', '缺失项', '补全缺失', '批量匹配', '本地曲库'],
        icon: WandSparkles,
        // The page's button is enabled on the same predicate.
        isAvailable: context => context?.settings.canFillMissingLocalMetadata() ?? true,
        execute: async (_input, context) => {
            const { setStatusMsg, t } = context.shared;
            const count = await context.settings.fillMissingLocalMetadata();
            setStatusMsg({
                type: count > 0 ? 'success' : 'info',
                text: count > 0
                    ? t('options.localLibraryFillQueued').replace('{{count}}', String(count))
                    : t('options.localLibraryFillNothingMissing'),
            });
            return true;
        },
    }),
    defineCommand({
        id: 'local-library-restore-all',
        group: 'settings',
        title: 'Restore all local songs to file metadata',
        description: 'Open the confirmation to put back what automatic matching changed in titles, artists, albums and covers',
        keywords: ['restore file metadata', 'undo auto match', 'revert metadata', 'local library restore', '还原文件元数据', '全部还原', '撤销自动匹配', '本地曲库'],
        icon: Eraser,
        // Asks, never runs: the restore cannot be undone. No execute key for the same reason.
        execute: (_input, context) => {
            context.settings.requestRestoreLocalMetadata();
            return true;
        },
    }),
];
