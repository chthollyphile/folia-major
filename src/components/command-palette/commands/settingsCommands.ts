import { syncNow } from '../../../services/sync/syncCoordinator';
import { isSyncConfigured } from '../../../services/sync/syncConfig';
import { buildObsCustomCss } from '../../../services/obs/obsCustomCss';
import { hasUploadedObsAsset } from '../../../services/obs/visualSettingsConfig';
import type { CommandPaletteCommand, CommandPaletteContext } from '../types';
import type { GpuPreference, NativeSmtcCoverSize } from '../../../stores/useDesktopSettingsStore';
import { nativeSmtcCoverSizeAvailable } from '../../../stores/useDesktopSettingsStore';
import { createToggleCommand, createAppLanguageCommand, createSettingsCommand, createSettingsAnchorCommand, defineCommand } from '../commandFactories';
import { nowPlayingCardPositionCommand } from './nowPlayingCardPositionCommand';
import { sleepTimerCommand } from './sleepTimerCommand';
import { providerSetupCommand } from './providerSetupCommand';
import { subtitleSettingsCommand } from './subtitleSettingsCommand';
import { lyricExportCommands } from './lyricExportCommands';
import { localLibraryCommands } from './localLibraryCommands';
import { Gauge, Images, Languages, Layers3, Library } from 'lucide-react';
import { latticePosterTintSurface } from '../surfaces/latticePosterTintSurface';
import { gridViewCardsSurface } from '../surfaces/gridViewCardsSurface';
import { reduceMotionSurface } from '../surfaces/reduceMotionSurface';
import { librarySuitePickerSurface } from '../surfaces/librarySuitePickerSurface';
import { libraryWallLookCommands } from './libraryWallLookCommands';
import { getFontStrokesStore } from '../../../services/fontStrokes/fontStrokesStore';
import { openCurrentPagePonder } from '../../../services/ponder/pagePonderTarget';
import { copyText } from '../../../utils/system/clipboard';
import { backgroundLock } from '../../visualizer/songBackground/control';

// src/components/command-palette/commands/settingsCommands.ts
// Commands in the `settings` group: settings subviews, app toggles, theme, sync, and desktop-only switches.

/**
 * Settings only the grid library UI reads (home cards, the card grid, the grid action button): same
 * gate the settings page hides their rows behind. No context (contract tests, the full list) counts as available.
 */
const isGridOnlyCommandAvailable = (context?: CommandPaletteContext): boolean => (
    context ? context.settings.isGridLibraryActive() : true
);
const GRID_ONLY = { isAvailable: isGridOnlyCommandAvailable };

/** One command per render GPU choice (Windows only), hidden while it is the saved one. */
function gpuPreferenceCommand(preference: GpuPreference, title: string, description: string, keywords: string[]): CommandPaletteCommand {
    return defineCommand({
        id: `gpu-preference-${preference}`,
        platform: ['win'],
        isAvailable: context => (context ? context.settings.gpuPreference() !== preference : true),
        group: 'settings',
        title,
        description,
        keywords,
        execute: (_input, context) => {
            if (context.settings.gpuPreference() === preference) return false;
            context.settings.setGpuPreference(preference);
            return true;
        },
    });
}

/**
 * One command per cover size of Folia's own system media controls (Windows only): shown when Settings shows the size
 * (nativeSmtcCoverSizeAvailable: the switch is on), hidden while it is the saved one.
 */
function nativeSmtcCoverSizeCommand(size: NativeSmtcCoverSize, title: string, description: string, keywords: string[]): CommandPaletteCommand {
    return defineCommand({
        id: `native-smtc-cover-size-${size}`,
        platform: ['win'],
        isAvailable: context => (context
            ? nativeSmtcCoverSizeAvailable(context.settings.nativeSmtcEnabled()) && context.settings.nativeSmtcCoverSize() !== size
            : true),
        group: 'settings',
        title,
        description,
        keywords,
        execute: (_input, context) => {
            if (context.settings.nativeSmtcCoverSize() === size) return false;
            context.settings.setNativeSmtcCoverSize(size);
            return true;
        },
    });
}

const SMTC_COVER_KEYWORDS = ['smtc cover', 'system media controls cover', 'wallpaper engine cover', 'media flyout artwork', '系统媒体控制封面', '媒体控制封面', '封面分辨率'];

export const settingsCommands: CommandPaletteCommand[] = [
    createSettingsCommand('settings-help', 'Open Help', 'Open help and shortcuts', ['help', '帮助'], 'help', null, { executeShortcut: 'h' }),
    {
        id: 'ponder-current-page',
        group: 'settings',
        title: 'Ponder this page',
        description: 'Open the interactive guide for the current page',
        keywords: ['ponder', 'guide', 'tutorial', '思索', '页面教程'],
        execute: () => {
            openCurrentPagePonder();
            return true;
        },
    },
    // 清掉盘上的手写笔画结果（services/fontStrokes）：删了不可撤销但会在后台按需重算，不给执行快捷键
    {
        id: 'clear-handwriting-stroke-cache',
        group: 'settings',
        platform: ['electron'],
        title: 'Clear handwriting stroke cache',
        description: 'Delete the stored stroke-order results for fonts; they are recomputed in the background when needed',
        keywords: ['handwriting', 'stroke order', 'stroke cache', 'clear cache', '手写笔画', '笔顺', '清除缓存', '笔画缓存'],
        execute: () => {
            void getFontStrokesStore().clearAll();
            return true;
        },
    },
    sleepTimerCommand,
    nowPlayingCardPositionCommand,
    providerSetupCommand,
    createSettingsCommand('settings-options', 'Open Options', 'Open the options center', ['settings', 'options', '设置', '选项'], 'options', null, { executeShortcut: 'o' }),
    createSettingsCommand('settings-appearance', 'Appearance settings', 'Open visual and appearance settings', ['appearance', 'visual settings', '外观', '视觉'], 'options', 'appearance'),
    createSettingsAnchorCommand('settings-ai-provider', 'AI provider settings', 'Choose an AI provider and model', ['model connection', 'api key', '模型设置', '供应商', '密钥', 'deepseek', 'kimi', 'glm', 'qwen', '通义', '智谱'], 'electronSettings', { platform: ['electron'] }),
    createSettingsAnchorCommand('settings-theme-presets', 'Theme presets', 'Jump to the built-in and saved theme presets', ['preset theme', 'color preset', '预设主题'], 'themePresets'),
    createSettingsAnchorCommand('settings-lyrics-renderer', 'Lyrics renderer', 'Jump to how lyrics are drawn on the player', ['lyric renderer', 'lyric engine', '歌词渲染'], 'lyricsRenderer'),
    createSettingsAnchorCommand('settings-grid-card-style', 'Grid card style', 'Jump to how the home grid draws its cards', ['card style', 'polaroid', 'grid style', '卡片样式'], 'grid3dCardStyle', GRID_ONLY),
    createSettingsCommand('settings-general', 'General settings', 'Open general app preferences', ['general', 'language settings', 'locale', '通用', '语言'], 'options', 'general'),
    createSettingsAnchorCommand('settings-home-tabs', 'Home tab visibility', 'Choose which tabs the home screen shows', ['hide tabs', 'home tabs', '首页标签'], 'homeTabsVisibility'),
    createToggleCommand(
        'home-card-position-toggle',
        'settings',
        'Remember home card position',
        'Toggle restoring each home section to its last card',
        ['restore card', 'tab position', '卡片定位', '返回首页'],
        context => context.settings.toggleRememberHomeCardPosition(),
        GRID_ONLY,
    ),
    createSettingsAnchorCommand('settings-playback-entry-view', 'Play opens', 'Jump to which view pressing play opens', ['entry view', 'open on play', 'default view', '播放进入视图', '默认视图'], 'playbackEntryView'),
    {
        id: 'playback-entry-view-player',
        isAvailable: context => (context ? context.settings.playbackEntryView !== 'player' : true),
        group: 'settings',
        title: 'Play opens: Visualizer',
        description: 'Pressing play opens the player and its visualizer',
        keywords: ['entry view player', 'open player on play', 'visualizer', '播放进入播放器', '播放进入可视化'],
        execute: (_input, context) => {
            if (context.settings.playbackEntryView === 'player') return false;
            context.settings.setPlaybackEntryView('player');
            return true;
        },
    },
    {
        id: 'playback-entry-view-lattice',
        isAvailable: context => (context ? context.settings.playbackEntryView !== 'lattice' : true),
        group: 'settings',
        title: 'Play opens: Lattice',
        description: 'Pressing play opens the queue collage',
        keywords: ['entry view lattice', 'open lattice on play', 'queue collage', '播放进入队列拼贴', '播放进入海报墙'],
        execute: (_input, context) => {
            if (context.settings.playbackEntryView === 'lattice') return false;
            context.settings.setPlaybackEntryView('lattice');
            return true;
        },
    },
    // fb3：第三个值「留在原处」——点播放只开始播放、不跳转（资料库卡片 / 墙上的按钮变成暂停 / 继续）。
    {
        id: 'playback-entry-view-stay',
        isAvailable: context => (context ? context.settings.playbackEntryView !== 'stay' : true),
        group: 'settings',
        title: 'Play opens: Stay here',
        description: 'Pressing play only starts the song and leaves you where you are',
        keywords: ['entry view stay', 'stay on play', 'play in place', 'do not navigate', '播放后留在原处', '原地播放', '不跳转'],
        execute: (_input, context) => {
            if (context.settings.playbackEntryView === 'stay') return false;
            context.settings.setPlaybackEntryView('stay');
            return true;
        },
    },
    // 资料库界面（Library UI suite）：锚点跳到界面设置里的那一节，picker 直接切换。两条都只在可用的 suite 不止一套时出现，
    // 与设置节用同一个判断（hasLibrarySuiteChoice，经 context 透出）。
    createSettingsAnchorCommand(
        'settings-library-suite',
        'Library interface',
        'Jump to which interface the library uses',
        ['library ui', 'library suite', 'library view', '资料库界面', '集合界面', '界面套件'],
        'librarySuite',
        { isAvailable: context => context?.settings.canChooseLibrarySuite() ?? true },
    ),
    defineCommand({
        id: 'library-suite-picker',
        group: 'settings',
        title: 'Pick a library interface',
        description: 'Switch the interface the library is browsed in',
        keywords: ['library ui picker', 'switch library suite', 'library suite', '切换资料库界面', '选择资料库界面'],
        icon: Library,
        isAvailable: context => context?.settings.canChooseLibrarySuite() ?? true,
        requiresInput: true,
        surface: librarySuitePickerSurface,
        placeholder: context => context.shared.t('commandPalette.pickerFilterPlaceholder', 'Type to filter, then click or press Enter'),
        execute: () => false,
    }),
    // bravais 的透光档位与每块窗数：只在生效 suite 是 bravais 时可用（与设置分区同一个谓词）。
    ...libraryWallLookCommands,
    createSettingsAnchorCommand('settings-pinned-commands', 'Pinned command slots', 'Choose the three commands pinned in the palette', ['pinned commands', 'quick slots', '固定命令'], 'pinnedCommands'),
    createSettingsCommand('settings-interaction', 'Interaction settings', 'Open keyboard, shortcut and grid interaction settings', ['interaction', 'keyboard', 'hotkey', '交互', '快捷键设置'], 'options', 'interaction'),
    createSettingsAnchorCommand('settings-global-shortcuts', 'Global shortcuts', 'Jump to the system-wide shortcuts for playback and mod commands', ['global hotkey', 'system shortcut', 'media keys', '全局快捷键', '系统快捷键'], 'globalShortcuts', { platform: ['electron'] }),
    createSettingsAnchorCommand('settings-custom-shortcut', 'Custom shortcuts', 'Jump to the custom keyboard shortcut bindings', ['keybinding', 'rebind', 'hotkey', '自定义快捷键'], 'customShortcut'),
    createSettingsAnchorCommand('settings-grid-action-button', 'Grid action button', 'Jump to what the grid action button slides to', ['grid button', 'action button', '海报墙按钮'], 'gridActionButton', GRID_ONLY),
    createSettingsCommand('settings-playback', 'Playback settings', 'Open playback behavior settings', ['playback', '播放', '播放设置'], 'options', 'playback'),
    createSettingsAnchorCommand('settings-queue-behavior', 'Queue behavior', 'Jump to how the play queue is built and kept', ['queue settings', 'queue behaviour', '队列行为'], 'queueSettings'),
    createSettingsAnchorCommand('settings-netease-scrobble', 'NetEase listening report', 'Jump to whether finished plays are reported to NetEase Cloud Music', ['scrobble', 'netease scrobble', 'listening report', 'play count', '听歌打卡', '打卡', '听歌排行'], 'scrobbleSettings', {
        // The row it lands on is drawn only while a source takes listening reports.
        isAvailable: context => context?.settings.offersPlaybackReport() ?? true,
    }),
    createToggleCommand(
        'netease-scrobble-toggle',
        'settings',
        'NetEase listening report',
        'Turn reporting of finished NetEase plays on or off',
        ['scrobble toggle', 'netease scrobble', 'report plays', '听歌打卡', '打卡', '听歌排行'],
        context => context.settings.togglePlaybackReport(),
        // Same predicate the settings panel greys the toggle out with, and a function because
        // signing out has to close the command off while the palette is already open.
        { isAvailable: context => context?.settings.canReportPlayback() ?? true },
    ),
    createSettingsAnchorCommand('settings-audio-output', 'Audio output', 'Jump to the audio output device and format settings', ['output device', 'audio device', 'sound card', '输出设备'], 'audioOutputSettings'),
    createSettingsAnchorCommand('settings-transition', 'Smart transition', 'Jump to the FOLIA transition settings', ['automix', 'crossfade', 'transition', '智能过渡', '转场'], 'transitionSettings'),
    createSettingsAnchorCommand('settings-local-lyrics-priority', 'Local song lyrics priority', 'Choose whether local songs prefer local or online lyrics', ['local lyrics priority', 'online lyrics first', 'local song lyrics', '本地歌曲歌词优先级', '在线优先', '本地歌词', 'bendigeciyouxianji', 'bdgcyxj'], 'lyrics'),
    createToggleCommand(
        'auto-ai-lyric-segmentation-toggle',
        'settings',
        'Automatic AI lyric segmentation',
        'Turn on or off segmenting each new song’s lyrics into words with AI by itself',
        ['auto segmentation', 'ai word split', 'auto ai segmentation', '自动分词', '自动AI分词', 'AI分词'],
        context => context.settings.toggleAutoAiLyricSegmentation(),
    ),
    createToggleCommand(
        'keep-provider-word-timing-toggle',
        'settings',
        'Keep platform word-timed lyrics',
        'Turn on or off keeping the word-timed lyrics a song’s own platform comes with',
        ['platform lyrics', 'own lyrics', 'word timing', 'lyric source', '自带歌词', '逐字歌词', '歌词源', '平台歌词'],
        context => context.settings.toggleKeepProviderWordTiming(),
    ),
    // 匿名保底的总开关：桌面版是设置 → 音源页「匿名保底」一组的那个开关，网页版（没有音源页）在设置 → 歌词的来源一组。
    createToggleCommand(
        'lyric-fallback-toggle',
        'settings',
        'Anonymous lyric fallback',
        'Turn on or off fetching lyrics, song details and choruses anonymously for a platform whose source is not there',
        ['anonymous fallback', 'lyric fallback', 'fallback lyrics', '匿名保底', '歌词保底', '匿名歌词'],
        context => context.settings.toggleLyricFallback(),
    ),
    createSettingsAnchorCommand('settings-local-lyric-format-order', 'Local lyric file format priority', 'Choose which format wins when a track has several lyric files', ['lyric format priority', 'lyric file order', 'lrc ttml priority', '本地歌词文件格式优先级', '歌词格式', '格式优先级', 'geciwenjiangeshi', 'gcgsyxj'], 'localLyricFormatOrder'),
    createSettingsCommand('settings-integration', 'Integration settings', 'Open Stage, Now Playing, and Navidrome settings', ['integration', 'stage', 'now playing', 'navidrome settings', '集成', '连接'], 'options', 'integration'),
    createSettingsAnchorCommand('settings-navidrome', 'Navidrome server', 'Jump to the Navidrome server connection', ['navidrome', 'subsonic', 'music server', '音乐服务器'], 'navidrome'),
    createSettingsAnchorCommand('settings-stage-mode', 'Stage mode', 'Jump to the Stage external player settings', ['stage', 'external player', '舞台模式'], 'stageMode'),
    {
        id: 'automix-toggle',
        group: 'settings',
        title: 'Smart transition',
        description: 'Turn FOLIA smart transitions on or off',
        keywords: ['automix', 'blend', 'auto mix', 'transition', '智能过渡', '自动混音', '过渡', '开启过渡', 'znguodu'],
        execute: (_input, context) => {
            context.settings.toggleAutomix();
            return true;
        },
    },
    // 分轨调音台（音效窗口里的一节）：开关和三组强度；GPU 分不了的机器上不出现，与窗口置灰同一个判断。
    createToggleCommand(
        'stem-mixer-toggle',
        'settings',
        'Stem mixer',
        'Turn the live four-stem mixer on or off',
        ['stems', 'stem separation', 'demucs', 'remix', '分轨', '调音台', '音轨分离'],
        context => context.settings.toggleStemMixer(),
        { isAvailable: context => (context ? context.settings.canUseStemMixer() : true) },
    ),
    createToggleCommand(
        'stem-mixer-karaoke',
        'settings',
        'Stem mixer: karaoke',
        'Take the vocals out of the playing song',
        ['karaoke', 'instrumental', 'no vocals', 'stem mixer', '伴奏', '去人声', '分轨调音台'],
        context => context.settings.applyStemMixerPreset('karaoke'),
        { isAvailable: context => (context ? context.settings.canUseStemMixer() : true) },
    ),
    createToggleCommand(
        'stem-mixer-vocals',
        'settings',
        'Stem mixer: vocals only',
        'Keep only the vocals of the playing song',
        ['vocals only', 'acapella', 'voice', 'stem mixer', '只听人声', '清唱', '人声', '分轨调音台'],
        context => context.settings.applyStemMixerPreset('vocals'),
        { isAvailable: context => (context ? context.settings.canUseStemMixer() : true) },
    ),
    createToggleCommand(
        'stem-mixer-reset',
        'settings',
        'Stem mixer: as recorded',
        'Put all four stems back to 1.0x',
        ['reset stems', 'as recorded', 'stem mixer', '原样', '复位', '分轨调音台'],
        context => context.settings.applyStemMixerPreset('reset'),
        { isAvailable: context => (context ? context.settings.canUseStemMixer() : true) },
    ),
    {
        id: 'transition-mode-crossfade',
        isAvailable: context => (context ? context.settings.transitionMode !== 'crossfade' : true),
        group: 'settings',
        title: 'Transition mode: Folia Crossfade',
        description: 'Use the simple one-out one-in crossfade',
        keywords: ['crossfade', 'folia crossfade', 'transition mode crossfade', '交叉淡化', '过渡模式交叉淡化', 'gdmscf'],
        execute: (_input, context) => {
            if (context.settings.transitionMode === 'crossfade') return false;
            context.settings.setTransitionMode('crossfade');
            return true;
        },
    },
    {
        id: 'transition-mode-automix',
        isAvailable: context => (context ? context.settings.transitionMode !== 'automix' : true),
        group: 'settings',
        title: 'Transition mode: Folia Automix',
        description: 'Analyse both tracks and mix them automatically',
        keywords: ['automix', 'folia automix', 'transition mode automix', '自动混音', '过渡模式自动混音', 'gdmsauto'],
        execute: (_input, context) => {
            if (context.settings.transitionMode === 'automix') return false;
            context.settings.setTransitionMode('automix');
            return true;
        },
    },
    {
        id: 'transition-performance-toggle',
        platform: ['electron'],
        // Hidden without a stem model, matching the disabled switch in the transition settings.
        // Without this the command could persist `transitionPerformance = true` in a state the
        // settings panel refuses to produce, and the mode would then be silently on the moment a
        // model finished downloading.
        isAvailable: context => (context ? context.settings.canUseTransitionPerformance() : true),
        group: 'settings',
        title: 'Transition performance mode',
        description: 'Toggle the more aggressive transition (needs the stem model)',
        keywords: ['performance mode', 'transition performance', 'aggressive transition', '表现模式', '过渡表现', '性能模式'],
        execute: (_input, context) => {
            context.settings.toggleTransitionPerformance();
            return true;
        },
    },
    createSettingsAnchorCommand('settings-discord-presence', 'Discord playback status', 'Open Discord Rich Presence settings', ['discord', 'rich presence', 'discord presence', 'playing status', '播放状态', 'discord状态', 'discordzhuangtai', 'dc'], 'discordRichPresence'),
    createSettingsAnchorCommand('settings-obs-browser-source', 'OBS browser source', 'Open OBS browser source settings', ['obs', 'browser source', 'live source', '直播源', '浏览器源'], 'obsBrowserSource'),
    createToggleCommand(
        'obs-toggle-keep-main-window-animation',
        'settings',
        'OBS: keep main window animation',
        'Toggle whether the main window keeps its animation while OBS is connected',
        ['obs keep animation', 'obs main window', 'browser source animation', 'obs 保持动画', 'obs 主窗口动画', '浏览器源主窗口动画', 'obs bcdh', 'obszckdh'],
        context => context.settings.toggleObsKeepMainWindowAnimation(),
        { platform: ['electron'] },
    ),
    // Both browser sources draw the card (the local one and the web link), so no platform filter.
    createToggleCommand(
        'obs-toggle-track-card',
        'settings',
        'OBS: show the now playing card',
        'Toggle whether the now playing card is drawn in the OBS browser source',
        ['obs card', 'now playing card', 'browser source card', 'track card', 'obs 卡片', '歌曲信息卡片', '浏览器源卡片', '直播卡片'],
        context => context.settings.toggleTrackCardInObs(),
    ),
    {
        id: 'desktop-toggle-lyric-api',
        platform: ['electron'],
        group: 'settings',
        title: 'Lyrics API',
        description: 'Toggle the local unauthenticated lyrics endpoint',
        keywords: ['lyric endpoint', 'local api', '歌词接口', '本地接口'],
        execute: async (_input, context) => {
            if (!window.electron?.getLyricApiStatus || !window.electron?.setLyricApiEnabled) {
                return false;
            }
            const currentStatus = await window.electron.getLyricApiStatus();
            const nextStatus = await window.electron.setLyricApiEnabled(!currentStatus.enabled);
            context.shared.setStatusMsg({
                type: nextStatus.enabled && !nextStatus.running ? 'error' : 'success',
                text: nextStatus.enabled
                    ? nextStatus.running
                        ? context.shared.t('options.lyricApiEnabledStatus', 'Lyrics API enabled at http://127.0.0.1:32109/v1/lyric')
                        : context.shared.t('options.lyricApiEnableFailed', 'Failed to start the Lyrics API')
                    : context.shared.t('options.lyricApiDisabledStatus', 'Lyrics API disabled'),
            });
            return true;
        },
    },
    {
        id: 'settings-obs-copy-css',
        group: 'settings',
        title: 'Copy OBS CSS',
        description: 'Copy the OBS Browser Source Custom CSS carrying uploaded background / portrait / Cappella assets',
        keywords: ['obs css', 'obs custom css', 'obs assets', 'browser source css', '复制 obs css', 'obs 自定义 css', 'obs 资产', 'fuzhiobscss', 'obszidingyicss', 'obszichan', 'fzobscss', 'obszdycss', 'obszc'],
        execute: async (_input, context) => {
            if (!hasUploadedObsAsset()) {
                context.shared.setStatusMsg({
                    type: 'info',
                    text: context.shared.t('commandPalette.obsCssNoAsset', 'No uploaded OBS assets are in use. Upload a custom background, portrait, emoji, or avatar first.'),
                });
                return true;
            }
            try {
                const result = await buildObsCustomCss();
                if (!result) {
                    context.shared.setStatusMsg({ type: 'error', text: context.shared.t('status.copyFailed', 'Copy failed') });
                    return true;
                }
                await copyText(result.css);
                const hintText = result.degradedGifCount > 0
                    ? context.shared
                        .t('options.obsCssCopiedHintDegraded', 'CSS copied; {{count}} GIF asset(s) copied as static frames due to size. Paste it into OBS Browser Source -> Custom CSS.')
                        .replace('{{count}}', String(result.degradedGifCount))
                    : context.shared.t('options.obsCssCopiedHint', 'CSS copied; paste it into OBS Browser Source -> Custom CSS.');
                context.shared.setStatusMsg({ type: 'info', text: hintText });
            } catch (err) {
                console.error('Failed to copy OBS CSS:', err);
                context.shared.setStatusMsg({ type: 'error', text: context.shared.t('status.copyFailed', 'Copy failed') });
            }
            return true;
        },
    },
    createSettingsCommand('settings-storage', 'Storage settings', 'Open cache and storage settings', ['storage', 'cache', '存储', '缓存'], 'options', 'storage'),
    createSettingsAnchorCommand('settings-media-cache', 'Media cache', 'Jump to the downloaded audio cache', ['audio cache', 'downloads', 'offline songs', '音频缓存'], 'mediaCache'),
    createSettingsAnchorCommand('settings-r2-sync', 'Sync server settings', 'Open sync server settings', ['sync server', 'd1 sync', 'cloud sync', 'sync settings', '同步', '云同步', 'd1同步'], 'r2Sync'),
    // Whole-settings export and import sit beside the visual config code on 存储与备份, not inside it:
    // that shortcode is also the web build's OBS quick import and keeps its shape.
    createSettingsAnchorCommand('settings-all-settings', 'All settings', 'Save every portable setting as one file, or take one', ['export settings', 'import settings', 'settings file', 'backup settings', '导出设置', '导入设置', '设置备份', '全部设置'], 'allSettingsTitle'),
    {
        id: 'sync-now',
        group: 'settings',
        title: 'Sync now',
        description: 'Sync AI themes',
        keywords: ['d1 sync now', 'cloud sync now', '立即同步', '马上同步', 'd1同步'],
        execute: async (_input, context) => {
            if (!isSyncConfigured()) {
                context.shared.setStatusMsg({
                    type: 'info',
                    text: context.shared.t('commandPalette.syncNotConfigured', 'Sync is not enabled. Configure and enable it in Connections settings first.'),
                });
                return true;
            }
            await syncNow({ syncThemes: true, applyRemoteSettings: false, pushSettings: false });
            return true;
        },
    },
    ...lyricExportCommands,
    ...localLibraryCommands,
    createSettingsCommand('settings-desktop', 'Desktop settings', 'Open desktop app settings', ['desktop', 'electron', '桌面', '桌面端'], 'options', 'desktop', { platform: ['electron'] }),
    createSettingsCommand('settings-sources', 'Sources settings', 'Open the online sources: enable each, use it only for matching, or disable it', ['sources', 'online sources', 'providers', 'platforms', 'disable source', 'matching only', '音源', '音源设置', '平台', '停用音源', '只用于匹配'], 'options', 'sources', { platform: ['electron'] }),
    createSettingsCommand('settings-remote', 'Remote Control settings', 'Open the Remote Control window settings: its switches and lyric rows', ['remote control', 'remote window', 'mini player', 'remote lyrics', '遥控窗口', '遥控窗口设置', '妙控窗', '迷你播放器', '遥控歌词'], 'options', 'remote', { platform: ['electron'] }),
    createSettingsAnchorCommand('settings-update-channel', 'Update channel', 'Choose the desktop app release channel', ['release channel', 'realeco', 'limo', 'cielo', '更新通道', '发布通道'], 'updateCheck', { platform: ['electron'] }),
    {
        id: 'desktop-toggle-voice-input-pause',
        platform: ['win'],
        isAvailable: context => context?.settings.voiceInputPauseSupported ?? true,
        group: 'settings',
        title: 'Voice input pause',
        description: 'Toggle pausing playback while system voice input uses the microphone',
        keywords: ['voice input', 'dictation', 'voice typing', 'microphone pause', '语音输入', '语音键入', '语音转文字', '麦克风', 'yyzw'],
        execute: (_input, context) => {
            context.settings.toggleVoiceInputPause();
            return true;
        },
    },
    {
        id: 'desktop-toggle-prevent-display-sleep',
        platform: ['electron'],
        group: 'settings',
        title: 'Prevent display sleep during playback',
        description: 'Toggle keeping the display awake while music is playing',
        keywords: ['prevent display sleep', 'keep display awake', 'keep screen on', '播放时阻止休眠', '保持屏幕唤醒', '屏幕常亮', 'bfzzxm'],
        execute: (_input, context) => {
            context.settings.togglePreventDisplaySleepDuringPlayback();
            return true;
        },
    },
    // 界面缩放（#1264）：开关，和一挡一挡地放大缩小（走到 100% 就是关掉）。
    createSettingsAnchorCommand('settings-ui-zoom', 'Interface zoom settings', 'Jump to the zoom of the whole main window', ['interface zoom', 'ui scale', 'page zoom', 'interface size', '界面缩放', '界面大小', '缩放'], 'uiZoom', { platform: ['electron'] }),
    createToggleCommand(
        'ui-zoom-toggle',
        'settings',
        'Interface zoom',
        'Turn zooming the whole main window to the chosen size on or off',
        ['ui scale', 'page zoom', 'interface size', '界面缩放', '界面大小', '缩放'],
        context => context.settings.toggleUiZoom(),
        { platform: ['electron'] },
    ),
    defineCommand({
        id: 'ui-zoom-in',
        group: 'settings',
        title: 'Zoom interface in',
        description: 'Make the whole main window one step larger',
        keywords: ['zoom in', 'larger interface', 'bigger ui', 'interface zoom', '放大界面', '界面变大', '界面缩放'],
        platform: ['electron'],
        execute: (_input, context) => context.settings.stepUiZoom(1),
    }),
    defineCommand({
        id: 'ui-zoom-out',
        group: 'settings',
        title: 'Zoom interface out',
        description: 'Make the whole main window one step smaller',
        keywords: ['zoom out', 'smaller interface', 'smaller ui', 'interface zoom', '缩小界面', '界面变小', '界面缩放'],
        platform: ['electron'],
        execute: (_input, context) => context.settings.stepUiZoom(-1),
    }),
    createToggleCommand(
        'desktop-toggle-background-throttling',
        'settings',
        'Background throttling',
        'Toggle throttling rendering and holding the lyric animation while Folia is minimised or hidden',
        ['throttle when hidden', 'pause lyrics when minimized', 'stop animation in background', 'power saving', '后台节流', '后台暂停歌词', '最小化停止动画', '省电'],
        context => context.settings.toggleBackgroundThrottling(),
        { platform: ['electron'] },
    ),
    // Folium 2.0: the community mods switch. The main process asks before turning it on, so this only asks it.
    createToggleCommand(
        'desktop-toggle-community-mods',
        'settings',
        'Community mods',
        'Toggle installing and running mods that are not official source mods',
        ['third party mods', 'unofficial mods', 'allow mods', '第三方模组', '非官方模组'],
        context => context.settings.toggleCommunityMods(),
        { platform: ['electron'], isAvailable: context => context?.settings.modSystemEnabled ?? true },
    ),
    createSettingsCommand('settings-wallpaper-mode', 'Wallpaper mode settings', 'Open wallpaper mode settings', ['wallpaper mode', 'desktop wallpaper', 'lyrics wallpaper', '壁纸模式', '桌面壁纸', '歌词壁纸'], 'options', 'desktop', { platform: ['linux', 'win', 'mac'] }),
    {
        id: 'desktop-toggle-wallpaper-mode',
        platform: ['linux', 'win', 'mac'],
        group: 'settings',
        title: 'Toggle wallpaper mode',
        description: 'Turn the app into a desktop lyrics wallpaper',
        keywords: ['wallpaper mode', 'desktop wallpaper', 'lyrics wallpaper', '壁纸模式', '桌面壁纸', '歌词壁纸'],
        execute: (_input, context) => {
            context.settings.toggleWallpaperMode();
            return true;
        },
    },
    {
        // macOS-only functional desktop toggle; same store/IPC path as the settings row.
        id: 'desktop-toggle-wallpaper-dock-autohide',
        platform: ['mac'],
        group: 'settings',
        title: 'Toggle Dock auto-hide in wallpaper mode',
        description: 'Auto-hide the Dock while Mac wallpaper mode is active (bottom Dock only)',
        keywords: ['dock autohide', 'dock auto-hide', 'auto-hide the dock', 'hide the dock', '自动隐藏Dock', 'Dock自动隐藏', '隐藏Dock'],
        execute: (_input, context) => {
            context.settings.toggleWallpaperMacAutohideDock();
            return true;
        },
    },
    createToggleCommand(
        'desktop-toggle-close-to-tray',
        'settings',
        'Close window to tray',
        'Keep the app running in the tray when the main window is closed',
        ['close to tray', 'hide on close', 'minimize on close', 'tray on close', 'quit on close', '关闭到托盘', '关闭窗口隐藏到托盘', '关闭按钮', '退出到托盘'],
        context => context.settings.toggleCloseToTray(),
        { platform: ['electron'] },
    ),
    createToggleCommand(
        'desktop-toggle-remote-control-hide-titlebar',
        'settings',
        'Remote control: hide top floating bar',
        'Toggle the remote control window top floating window-control bar',
        ['remote control titlebar', 'remote window titlebar', 'hide remote titlebar', '遥控窗口悬浮栏', '隐藏遥控悬浮栏', '隐藏顶部悬浮栏'],
        context => context.settings.toggleHideRemoteControlTitlebar(),
        { platform: ['electron'] },
    ),
    createToggleCommand(
        'desktop-toggle-remote-control-expand-cover',
        'settings',
        'Remote control: expand cover',
        'Toggle whether the remote control window expands the cover into a large image when idle',
        ['remote control cover', 'remote window cover', 'expand cover', 'album sleeve', 'large cover', '遥控窗口封面', '展开封面', '封面大图'],
        context => context.settings.toggleRemoteControlExpandCover(),
        { platform: ['electron'] },
    ),
    createToggleCommand(
        'desktop-toggle-remote-control-text-shade',
        'settings',
        'Remote control: text shade',
        'Toggle the soft dark shade under idle text on the transparent background of the remote control window',
        ['remote control text shade', 'remote window shade', 'text backdrop', 'transparent background readability', '遥控窗口文字黑底', '文字黑底', '透明背景黑底'],
        context => context.settings.toggleRemoteControlTextShade(),
        { platform: ['electron'] },
    ),
    createToggleCommand(
        'desktop-toggle-remote-control-lyric-pairs',
        'settings',
        'Remote control: two lyric pairs',
        'Toggle whether the remote control window also shows the next line at the bottom right when idle',
        ['remote control lyrics', 'remote window lyrics', 'two lyric pairs', 'next line', 'four rows', '遥控窗口歌词', '两对歌词', '下一句', '四行歌词'],
        context => context.settings.toggleRemoteLyricPairs(),
        { platform: ['electron'] },
    ),
    {
        // Pairs with the remote control click-through switch: while the window ignores the mouse this is the way back in.
        id: 'desktop-unlock-remote-control',
        platform: ['electron'],
        group: 'settings',
        title: 'Unlock remote control window',
        description: 'Turn off remote control click-through so the window can be used and moved again',
        keywords: ['unlock remote control', 'remote click through', 'remote window click-through', '解锁远程控制', '解锁遥控窗口', '遥控窗口点击穿透', '取消点击穿透'],
        execute: (_input, context) => {
            context.settings.unlockRemoteControl();
            return true;
        },
    },
    createSettingsCommand('settings-graphics', 'Graphics settings', 'Open static mode, frame rate cap, Linux glow fix and reduced motion', ['graphics', 'performance', 'frame rate', 'fps', 'rendering', '图形', '图形设置', '性能', '帧率', '渲染'], 'options', 'graphics'),
    createSettingsAnchorCommand('settings-lyric-render-quality', 'Lyric canvas resolution and anti-aliasing', 'Jump to the resolution and anti-aliasing every canvas / WebGL lyric style follows by default', ['render quality', 'resolution', 'supersampling', 'anti-aliasing', 'msaa', 'dpr', 'pixel ratio', '分辨率', '超采样', '抗锯齿', '渲染倍率', '画质'], 'lyricRenderScale'),
    createSettingsAnchorCommand('settings-gpu-preference', 'Render GPU settings', 'Jump to the choice of graphics card the app renders on', ['render gpu', 'graphics card', 'discrete gpu', 'integrated gpu', 'dual gpu', '渲染显卡', '显卡', '独显', '核显', '双显卡'], 'gpuPreference', { platform: ['win'] }),
    gpuPreferenceCommand('auto', 'Render GPU: Auto', 'Let Windows choose the graphics card; applies after a restart', ['render gpu auto', 'default gpu', '渲染显卡自动', '显卡自动']),
    gpuPreferenceCommand('high-performance', 'Render GPU: High performance', 'Render on the discrete GPU; applies after a restart', ['render gpu high performance', 'discrete gpu', 'dedicated gpu', 'dgpu', 'nvidia', '渲染显卡高性能', '独显', '独立显卡']),
    gpuPreferenceCommand('low-power', 'Render GPU: Power saving', 'Render on the integrated GPU; applies after a restart', ['render gpu power saving', 'integrated gpu', 'igpu', 'battery', '渲染显卡省电', '核显', '集成显卡']),
    createSettingsAnchorCommand('settings-native-smtc', 'System media controls settings', 'Jump to Folia\'s own Windows system media controls and their cover size', ['system media controls', 'smtc', 'media keys', 'media flyout', 'cover resolution', '系统媒体控制', '媒体键', '封面分辨率'], 'systemMediaControls', { platform: ['win'] }),
    createToggleCommand(
        'desktop-toggle-native-smtc',
        'settings',
        'Folia\'s own system media controls',
        'Toggle Folia registering the Windows system media controls itself instead of Chromium; applies after a restart',
        ['system media controls', 'smtc', 'native smtc', 'high resolution cover', 'wallpaper engine', '系统媒体控制', '自己登记', '高清封面'],
        context => context.settings.toggleNativeSmtc(),
        { platform: ['win'] },
    ),
    nativeSmtcCoverSizeCommand('original', 'System media controls cover: Original', 'Hand the original cover to the system media controls', [...SMTC_COVER_KEYWORDS, 'original size', '原图']),
    nativeSmtcCoverSizeCommand(1024, 'System media controls cover: 1024 px', 'Hand a cover of at most 1024 pixels to the system media controls', [...SMTC_COVER_KEYWORDS, '1024']),
    nativeSmtcCoverSizeCommand(512, 'System media controls cover: 512 px', 'Hand a cover of at most 512 pixels to the system media controls', [...SMTC_COVER_KEYWORDS, '512']),
    nativeSmtcCoverSizeCommand(300, 'System media controls cover: 300 px', 'Hand a cover of at most 300 pixels to the system media controls', [...SMTC_COVER_KEYWORDS, '300']),
    createSettingsCommand('settings-mods', 'Mod settings', 'Open the mod system switch and the installed mods', ['mod manager', 'mod system', 'plugins', '模组设置', '模组系统', '插件'], 'options', 'mods', { platform: ['electron'] }),
    // The lab category is gone; its largest group, the player page switches, keeps the command.
    createSettingsAnchorCommand('settings-lab', 'Player page interface', 'Jump to the switches that hide or pin parts of the player page', ['player interface', 'hide player controls', 'lab', 'experimental', '播放页界面', '实验', '实验室'], 'labPlayerUi'),
    createSettingsAnchorCommand(
        'settings-ponder-hints',
        'Ponder tutorial hints',
        'Choose when the hold-G tutorial hint appears',
        ['ponder', 'tutorial hint', '思索', '教程提示'],
        'ponderHints',
    ),
    // 三档设置照 playback-entry-view-* 的先例：一值一条命令，isAvailable 把当前值那条藏掉。
    // createToggleCommand 只能表达两态，套不上。
    defineCommand({
        id: 'ponder-hints-always',
        group: 'settings',
        title: 'Ponder hints: always show',
        description: 'Show the hold-G hint on every teachable control',
        keywords: ['ponder hints always', '思索提示 始终显示'],
        isAvailable: context => (context ? context.settings.ponderHintVisibility !== 'always' : true),
        execute: (_input, context) => {
            if (context.settings.ponderHintVisibility === 'always') return false;
            context.settings.setPonderHintVisibility('always');
            return true;
        },
    }),
    defineCommand({
        id: 'ponder-hints-unseen',
        group: 'settings',
        title: 'Ponder hints: only where I have not looked',
        description: 'Stop hinting a control once its tutorial has been watched',
        keywords: ['ponder hints unseen', '思索提示 仅未看过'],
        isAvailable: context => (context ? context.settings.ponderHintVisibility !== 'unseen' : true),
        execute: (_input, context) => {
            if (context.settings.ponderHintVisibility === 'unseen') return false;
            context.settings.setPonderHintVisibility('unseen');
            return true;
        },
    }),
    createToggleCommand(
        'ponder-touch-button-toggle',
        'settings',
        'Ponder button on touch',
        'Show or hide the lightbulb in the top-right corner on touch devices',
        ['ponder touch button', 'lightbulb', '触屏思索按钮', '灯泡按钮'],
        context => context.settings.togglePonderTouchButton(),
    ),
    defineCommand({
        id: 'ponder-hints-off',
        group: 'settings',
        title: 'Ponder hints: off',
        description: 'Never show the hold-G hint',
        keywords: ['ponder hints off', '思索提示 关闭'],
        isAvailable: context => (context ? context.settings.ponderHintVisibility !== 'off' : true),
        execute: (_input, context) => {
            if (context.settings.ponderHintVisibility === 'off') return false;
            context.settings.setPonderHintVisibility('off');
            return true;
        },
    }),
    {
        id: 'settings-player-bottom-bar-position',
        group: 'settings',
        title: 'Reposition bottom bar',
        description: 'Drag the player bottom bar, song card and panel button to a new height',
        keywords: [
            'bottom bar height', 'move progress bar', 'player bar position',
            '底部控制条位置', '进度条高度', '调整底部高度', '移动进度条',
        ],
        isAvailable: context => (context ? context.settings.canStartPlayerBottomBarPositioning : true),
        execute: (_input, context) => {
            context.settings.startPlayerBottomBarPositioning();
            return true;
        },
    },
    // 用 anchor 版而不是 createSettingsCommand：后者只认页面，落在「通用」页顶部，
    // 而槽位选择器在这一页的底部界面那一节里，跳过去等于没跳。
    // The transparent export's ffmpeg (found, chosen by hand, or none) sits at the bottom of the Remote Control page.
    createSettingsAnchorCommand(
        'settings-alpha-video-export',
        'Transparent video export',
        'Choose the ffmpeg the transparent video export uses and see which formats it can write',
        ['ffmpeg', 'transparent video', 'alpha', 'prores', 'vp9', 'export video', '透明视频导出', '透明导出', '选择 ffmpeg', '带透明通道'],
        'alphaVideoExport',
        { platform: ['electron'] },
    ),
    createSettingsAnchorCommand(
        'settings-player-control-slots',
        'Player button slots',
        'Arrange the two buttons beside the progress bar and the button island',
        [
            'progress bar buttons', 'customize player buttons',
            '进度条按钮', '播放按钮自定义', '按钮槽位',
        ],
        'bottomUiSettings',
    ),
    defineCommand({
        id: 'settings-visualizer-background',
        group: 'settings',
        title: 'Background settings',
        description: 'Open the background page of the lyric style window: the background type and its effect settings',
        keywords: ['background effect', 'wallpaper settings', '背景效果', '漫游背景设置', '字符画设置'],
        settingsTarget: { subview: 'visualizer' },
        execute: (_input, context) => {
            context.settings.openSettings('options', 'visualizer', 'background');
            return true;
        },
    }),
    createSettingsCommand('settings-visualizer', 'Visualizer settings', 'Open lyrics animation workbench', ['visualizer workbench', '可视化', '歌词动画', 'donghua'], 'options', 'visualizer'),
    createSettingsCommand('settings-theme-park', 'Color', 'Open theme editor', ['theme park', 'theme', '配色', '主题', '主题公园', '主题乐园'], 'options', 'themePark', { executeShortcut: 't' }),
    createSettingsCommand('settings-global-lyric-offset', 'Global timing offset', 'Calibrate lyric timing against Bluetooth or device audio latency', ['lyric delay', 'audio latency', 'bluetooth delay', 'sync lyrics', '全局时间偏移', '歌词延迟', '音画同步', '蓝牙延迟'], 'options', 'globalLyricOffset'),
    createSettingsCommand('settings-lyric-filter', 'Lyric filter', 'Open lyric filter settings', ['lyrics filter', '歌词过滤', '过滤'], 'options', 'lyricFilter'),
    {
        id: 'lyric-staff-policy-cycle',
        group: 'settings',
        title: 'Opening credits handling',
        description: 'Cycle how the credit block at the start of the lyrics is handled',
        keywords: ['opening credits', 'staff credits', 'lyric credits', 'credits', '制作人员', '署名', '开头署名', '前奏署名'],
        execute: (_input, context) => {
            context.settings.cycleLyricStaffPolicy();
            return true;
        },
    },
    {
        id: 'lyric-staff-absorb-cycle',
        // 与设置面板同一个判断：吸收只在 smart 下有意义，hide 不吸收、keep 不处理。
        isAvailable: context => (context ? context.settings.lyricStaffPolicy === 'smart' : true),
        group: 'settings',
        title: 'Opening credits absorb mode',
        description: 'Cycle whether neighbouring lines are folded into the opening credit block',
        keywords: ['absorb', 'absorb neighbouring lines', 'lyric credits absorb', '吸收相邻行', '吸收', '署名吸收', '前奏吸收', 'xsh'],
        execute: (_input, context) => {
            context.settings.cycleLyricStaffAbsorbMode();
            return true;
        },
    },
    {
        id: 'theme-generate-current',
        isAvailable: context => (context ? context.settings.canGenerateAITheme && !context.settings.isGeneratingTheme : true),
        group: 'settings',
        title: 'Generate AI theme',
        description: 'Generate an AI theme for the current song',
        keywords: ['ai theme', 'theme generation', 'generate theme', '生成AI主题', '生成主题', '主题生成', 'aizhuti', 'aizt'],
        execute: (_input, context) => {
            if (!context.settings.canGenerateAITheme || context.settings.isGeneratingTheme) {
                return false;
            }
            context.settings.generateAITheme();
            return true;
        },
    },
    {
        id: 'theme-source-ai',
        isAvailable: context => (context ? context.settings.themeGenerationSource !== 'ai' : true),
        group: 'settings',
        title: 'Theme source: AI inference',
        description: 'Generate song themes by having AI read the lyrics',
        keywords: ['theme source ai', 'ai theme source', 'theme generation source', '主题来源AI', '主题生成来源', 'AI推断', 'aituiduan', 'ztsclly', 'aitd'],
        execute: (_input, context) => {
            if (context.settings.themeGenerationSource === 'ai') {
                return false;
            }
            context.settings.setThemeGenerationSource('ai');
            return true;
        },
    },
    {
        id: 'theme-source-cover',
        isAvailable: context => (context ? context.settings.themeGenerationSource !== 'cover' : true),
        group: 'settings',
        title: 'Theme source: cover colors',
        description: 'Generate song themes from the cover artwork palette',
        keywords: ['theme source cover', 'cover theme source', 'cover colors', 'theme generation source', '主题来源封面', '封面取色', '主题生成来源', 'fengmianqvse', 'zhutilaiyuan'],
        execute: (_input, context) => {
            if (context.settings.themeGenerationSource === 'cover') {
                return false;
            }
            context.settings.setThemeGenerationSource('cover');
            return true;
        },
    },
    {
        id: 'theme-quick-editor',
        isAvailable: context => context?.settings.canOpenThemeQuickEditor ?? true,
        group: 'settings',
        title: 'Quick theme editor',
        description: 'Quickly edit the current AI or custom theme',
        keywords: ['theme editor', 'ai theme editor', 'custom theme editor', '快速主题编辑器', '主题编辑器', '自定义主题编辑器'],
        execute: (_input, context) => {
            if (!context.settings.canOpenThemeQuickEditor) {
                return false;
            }
            context.settings.openThemeQuickEditor();
            return true;
        },
    },
    createToggleCommand('settings-toggle-transparent', 'settings', 'Toggle transparency', 'Toggle transparent player background', ['transparent', 'transparency', '透明', '透明化'], context => context.settings.toggleTransparentBackground()),
    createToggleCommand('settings-toggle-daylight', 'settings', 'Toggle light/dark', 'Toggle theme daylight/midnight mode', ['daylight', 'midnight', 'light', 'dark', '明暗', '切换明暗', '日夜', '日间', '夜间'], context => context.settings.toggleDaylightMode(), { executeShortcut: 'd' }),
    createToggleCommand('settings-toggle-player-back-button', 'settings', 'Always show player back button', 'Toggle whether the player page back button stays visible', ['always show back button', 'player back button', 'back button', '返回按钮', '始终显示返回按钮', '播放页返回按钮', 'fanhui annniu', 'bofangye fanhui annniu', 'fh', 'bfyfh'], context => context.settings.toggleAlwaysShowPlayerBackButton()),
    createToggleCommand('settings-toggle-lattice-wall-form', 'settings', 'Lattice radio wall', 'Switch the queue collage (Lattice) between the poster wall and the radio wall; Personal FM always uses the radio wall', ['lattice', 'radio wall', 'poster wall', 'lattice radio', 'wall form', 'queue collage', 'card ring', '电台墙', '海报墙', '墙面形态', '队列拼贴', '卡牌', '切换墙面'], context => context.settings.toggleLatticeWallForm()),
    createToggleCommand('settings-toggle-lattice-radio-hide-upcoming', 'settings', 'Radio wall question marks', 'Show the songs not played yet on the radio wall of a plain queue face down, as question marks; Personal FM always does', ['lattice', 'radio wall', 'question mark', 'hide upcoming', 'face down', 'card back', 'queue collage', '电台墙', '问号', '问号卡', '隐藏接下来', '背面朝上', '翻牌', '队列拼贴'], context => context.settings.toggleLatticeRadioHideUpcoming()),
    createToggleCommand('settings-toggle-lattice-vignette', 'settings', 'Poster wall vignette', 'Turn the edge vignette on the queue collage (Lattice) and the library wall on or off', ['lattice', 'vignette', 'lattice vignette', 'queue collage vignette', 'collage vignette', 'library wall vignette', 'tile wall appearance', 'bravais', '暗角', '边缘暗角', '队列拼贴', '队列拼贴暗角', '拼贴暗角', '资料库墙', '海报墙暗角', '拼贴墙外观'], context => context.settings.toggleLatticeVignette()),
    createToggleCommand('settings-toggle-lattice-badge-current-only', 'settings', 'Number only the playing song', 'Hide the corner numbers on the song cards of the queue collage (Lattice) and the Bravais wall except the playing one', ['lattice', 'bravais', 'badge', 'number badge', 'track number', 'now playing badge', 'hide numbers', 'queue collage', 'library wall', 'tile wall appearance', '序号', '角标', '序号角标', '正在播放', '只显示正在播放', '隐藏序号', '队列拼贴', '资料库墙', '拼贴墙外观'], context => context.settings.toggleLatticeBadgeCurrentOnly()),
    createToggleCommand('settings-toggle-lattice-auto-focus', 'settings', 'Lattice auto-focus', 'Toggle whether the queue collage follows the playing song when tracks change', ['lattice', 'lattice auto focus', 'queue collage', 'follow playing song', 'follow track changes', 'poster wall follow', '队列拼贴', '切歌自动聚焦', '自动聚焦当前歌曲', '海报墙跟随'], context => context.settings.toggleLatticeAutoFocusOnSongChange()),
    defineCommand({
        id: 'settings-gridview-cards',
        group: 'settings',
        title: 'Grid card look',
        description: 'Adjust full-bleed covers and how far grid cards shrink and fade with distance',
        keywords: ['grid cards', 'folia grid', 'card cover', 'card falloff', 'card size', 'card opacity', '网格卡片', '卡片封面', '卡片衰减'],
        icon: Images,
        requiresInput: true,
        surface: gridViewCardsSurface,
        placeholder: context => context.shared.t('commandPalette.gridViewCardsPlaceholder', 'Adjust the controls below'),
        ...GRID_ONLY,
        execute: () => false,
    }),
    createToggleCommand('settings-toggle-gridview-full-bleed-cover', 'settings', 'Full-bleed grid covers', 'Toggle whether grid card artwork fills the whole card', ['full bleed cover', 'edge to edge cover', 'grid cover art', 'cover fills card', '全画幅封面', '封面铺满', '网格卡片封面'], context => context.settings.toggleGridViewFullBleedCover(), GRID_ONLY),
    createToggleCommand(
        'settings-toggle-gridview-square-cards',
        'settings',
        'Square grid cards',
        'Toggle whether full-bleed grid cards are square instead of poster-shaped',
        ['square cards', 'square grid card', 'uncropped cover', 'card aspect ratio', '正方形卡片', '方形卡片', '卡片比例'],
        context => context.settings.toggleGridViewSquareCards(),
        // Same gate the settings panel hides the row behind: squaring the card only means anything
        // once the artwork owns it. A getter, because the parent toggle flips without a re-render.
        { isAvailable: context => (context ? context.settings.isGridLibraryActive() && context.settings.canUseGridViewSquareCards() : false) },
    ),
    defineCommand({
        id: 'lattice-poster-tint',
        group: 'settings',
        title: 'Poster wall tint',
        description: 'Adjust the overlay that quiets posters outside the focus on the queue collage (Lattice) and the library wall',
        keywords: ['lattice', 'lattice tint', 'lattice poster tint', 'poster overlay', 'focus tint', 'queue collage', 'queue collage tint', 'library wall tint', 'tile wall appearance', 'bravais', '队列拼贴', '海报叠色', '聚焦叠层', '队列拼贴叠层', '资料库墙', '海报墙叠色', '拼贴墙外观'],
        icon: Layers3,
        requiresInput: true,
        surface: latticePosterTintSurface,
        placeholder: context => context.shared.t('commandPalette.latticePosterTintPlaceholder', 'Adjust the controls below'),
        execute: () => false,
    }),
    defineCommand({
        id: 'settings-reduce-motion',
        group: 'settings',
        title: 'Reduce motion',
        description: 'Turn down the animation on each surface that has one, or follow the system setting',
        keywords: ['reduced motion', 'animation', 'disable animation', 'motion', 'accessibility motion',
            '降低动态效果', '减少动画', '关闭动画', '动效', '动画效果', '动态效果'],
        icon: Gauge,
        requiresInput: true,
        surface: reduceMotionSurface,
        placeholder: context => context.shared.t('commandPalette.reduceMotionPlaceholder', 'Adjust the controls below'),
        execute: () => false,
    }),
    // The queue collage is the surface #370 was filed about, so it gets a direct toggle as well as
    // a row on the panel above: the listener who lost its animation should not have to find it.
    createToggleCommand('settings-toggle-reduce-lattice-motion', 'settings', 'Reduce queue collage motion', 'Turn the queue collage expansion, camera flight and entrance wave down to instant', ['reduce lattice motion', 'lattice animation', 'queue collage animation', 'collage motion', 'poster wall animation', '队列拼贴动画', '拼贴动效', '降低拼贴动态效果', '海报墙动画'], context => context.settings.toggleReduceLatticeMotion()),
    createToggleCommand('settings-toggle-follow-system-reduced-motion', 'settings', 'Follow system reduced motion', 'Toggle whether the system animation setting is allowed to reduce motion in the app', ['system animation setting', 'os reduced motion', 'system motion preference', '跟随系统动画设置', '跟随系统减少动画', '系统动效偏好'], context => context.settings.toggleFollowSystemReducedMotion()),
    createToggleCommand('settings-toggle-track-switch-buttons', 'settings', 'Always show track switch arrows', 'Toggle whether the progress bar track switch arrows stay visible beside the title', ['track switch buttons', 'previous next arrows', 'progress bar arrows', 'song switch buttons', '切歌箭头', '切换箭头', '始终显示切歌按钮', '进度条切歌按钮', '上一首下一首按钮', 'jinduting qiege', 'sysqgan'], context => context.settings.toggleAlwaysShowTrackSwitchButtons()),
    createToggleCommand('settings-toggle-main-window-titlebar', 'settings', 'Always show window control buttons', 'Toggle whether the main window control buttons stay visible', ['always show window controls', 'window control buttons', 'always show titlebar', 'main window titlebar', 'titlebar', '标题栏', '控制按钮', '始终显示标题栏', '始终显示控制按钮', '主窗口标题栏', 'kongzhi annniu', 'bt', 'zckbt'], context => context.settings.toggleAlwaysShowMainWindowTitlebar()),
    createToggleCommand('settings-toggle-timeline-timestamps', 'settings', 'Timeline timestamps', 'Show or hide time labels in the lyrics timeline', ['lyric time', 'timestamp', 'cue time', '时间戳', '歌词时间线', '时间标签'], () => window.electron?.lyricTimeline?.toggleTimestamps(), { platform: ['electron'] }),
    createToggleCommand('settings-toggle-song-background', 'settings', 'Lock song style', 'Save or unlock the lyric style for this song', ['style', 'background', 'lock', 'vj', '锁定本曲样式', '锁定本曲背景', '解锁'], () => backgroundLock.toggle(), { platform: ['electron'], isAvailable: () => backgroundLock.available() }),
    createToggleCommand('settings-toggle-projection', 'settings', 'Second display presentation', 'Start or stop lyrics and visuals on another display. Preview on a single display.', ['projector', 'presentation', 'vj', '放映', '投屏', '第二屏', '投影', '副屏'], () => window.electron?.toggleProjection?.(), { platform: ['electron'] }),
    createToggleCommand('settings-toggle-projection-black', 'settings', 'Black out presentation', 'Hide or restore the picture while playback continues', ['blackout', '黑屏', '恢复画面'], () => window.electron?.toggleProjection?.('black'), { platform: ['electron'], isAvailable: () => globalThis.window?.electron?.canControlProjection?.() ?? false }),
    createToggleCommand('settings-toggle-projection-fullscreen', 'settings', 'Full screen presentation', 'Toggle full screen for the audience window', ['fullscreen', '放映全屏', '窗口化'], () => window.electron?.toggleProjection?.('fullscreen'), { platform: ['electron'], isAvailable: () => globalThis.window?.electron?.canControlProjection?.() ?? false }),
    createToggleCommand('settings-toggle-projection-choose', 'settings', 'Choose presentation display', 'Move the presentation to another display', ['monitor', '选择放映屏幕', '显示器'], () => window.electron?.toggleProjection?.('choose'), { platform: ['electron'], isAvailable: () => globalThis.window?.electron?.canControlProjection?.('choose') ?? false }),
    createToggleCommand('settings-toggle-progress-chorus-marker', 'settings', 'Chorus marker on progress bar', 'Toggle the small tick on the progress bar where the chorus starts, shown when the lyric source marks the chorus', ['chorus marker', 'progress bar chorus', 'chorus start', 'highlight marker', 'seek bar tick', '副歌标记', '进度条副歌', '副歌起点', '高潮标记', '进度条标记'], context => context.settings.toggleProgressBarChorusMarker()),
    createToggleCommand('settings-toggle-player-header-blur', 'settings', 'Blurred player header', 'Toggle a frosted bar behind the window titlebar on the player page so its buttons stay readable', ['player header blur', 'titlebar blur', 'frosted titlebar', 'header background', 'window controls visibility', '播放页顶栏模糊背景', '顶栏模糊', '标题栏模糊', '标题栏背景', '磨砂标题栏'], context => context.settings.togglePlayerHeaderBlur(), { platform: ['electron'] }),
    createToggleCommand('settings-toggle-titlebar-side', 'settings', 'Switch window controls side', 'Move window controls between left and right', ['window buttons placement', 'titlebar side', '窗口按钮位置', '左右切换'], context => context.settings.toggleTitlebarSide(), { platform: ['electron'] }),
    createToggleCommand('settings-toggle-fullscreen-titlebar-button', 'settings', 'Toggle fullscreen button visibility', 'Show or hide the fullscreen button in the desktop window controls', ['fullscreen button', 'titlebar fullscreen', 'window fullscreen button', 'show fullscreen control', 'hide fullscreen button', 'fullscreen button visibility', '全屏按钮', '标题栏全屏按钮', '显示全屏按钮', '隐藏全屏按钮', '窗口全屏控制', 'quanping annniu', 'biaotilan quanping'], context => context.settings.toggleHideFullscreenButton(), { platform: ['electron'] }),
    createToggleCommand('settings-toggle-native-mac-traffic-lights', 'settings', 'Native macOS traffic lights', 'Toggle the system traffic lights in place of the drawn minimize, maximize and close buttons (after a restart)', ['mac window control', 'traffic lights', 'window buttons', 'macOS 红绿灯', '原生红绿灯', '窗口按钮'], context => context.settings.toggleNativeMacTrafficLights(), { platform: ['mac'] }),
    createToggleCommand('settings-toggle-native-mac-fullscreen-button', 'settings', 'Native macOS fullscreen button', 'Toggle whether the macOS window control enters native fullscreen instead of maximizing', ['mac window control', 'native fullscreen', 'maximize button', 'macOS 全屏', '原生全屏', '窗口按钮'], context => context.settings.toggleNativeMacFullscreenButton(), { platform: ['mac'] }),
    createToggleCommand('settings-toggle-cursor-auto-hide', 'settings', 'Hide cursor with player controls', 'Toggle whether the mouse pointer disappears together with the auto-hidden player controls', ['cursor', 'mouse pointer', 'hide cursor', 'hide mouse', 'pointer', '鼠标', '鼠标指针', '隐藏鼠标', '隐藏指针', '指针自动隐藏'], context => context.settings.toggleAutoHideCursorWithPlayerChrome()),
    createToggleCommand('settings-toggle-cursor-idle-hide', 'settings', 'Hide cursor when idle', 'Toggle hiding the mouse pointer after a pause while the player controls stay visible', ['idle cursor', 'auto hide cursor', 'hide mouse pointer', 'cursor idle', '鼠标空闲隐藏', '空闲隐藏鼠标', '单独隐藏鼠标', '自动隐藏鼠标'], context => context.settings.toggleHideCursorWhenIdle()),
    createToggleCommand('settings-toggle-auto-play-on-launch', 'settings', 'Auto-play on launch', 'Toggle whether opening the app resumes the last session by itself', ['autoplay', 'auto play', 'resume on open', 'play on startup', '自动播放', '启动自动播放', '进入应用自动播放', '续播'], context => context.settings.toggleAutoPlayOnLaunch()),
    createToggleCommand('settings-toggle-transcode-fallback', 'settings', 'Transcode unsupported audio', 'Toggle Electron recovery for local and Navidrome audio Chromium cannot decode', ['ffmpeg', 'unsupported audio', 'decode fallback', '无法解码', '转码恢复'], context => context.settings.toggleTranscodeFallback(), { platform: ['electron'] }),
    createToggleCommand('settings-toggle-playback-fade', 'settings', 'Fade on pause and resume', 'Toggle the short fade when pausing and resuming playback', ['fade', 'fade in', 'fade out', 'pause fade', 'smooth pause', 'crossfade pause', '淡入淡出', '暂停淡出', '播放淡入', '渐入渐出'], context => context.settings.togglePlaybackFade()),
    createToggleCommand('settings-toggle-auto-skip-unplayable', 'settings', 'Skip unplayable songs', 'Toggle counting down to a skip when a song is restricted or fails for an unknown reason', ['auto skip', 'skip unavailable', 'skip restricted songs', 'cannot play', 'unplayable', 'vip only', '自动跳过', '跳过无法播放', '无法播放', '跳过会员歌曲', '跳过灰色歌曲', '播放失败跳过'], context => context.settings.toggleAutoSkipUnplayable()),
    createToggleCommand('settings-toggle-shuffle-round-no-repeat', 'settings', 'Shuffle in rounds', 'Toggle keeping songs heard this round after the rest when shuffling, and reshuffling a finished round under list loop', ['shuffle round', 'no repeat', 'shuffle without repeats', '一轮不重复', '洗牌不重复', '随机不重复', '打乱不重复'], context => context.settings.toggleShuffleRoundNoRepeat()),
    createToggleCommand('settings-toggle-track-click-filtered-queue', 'settings', 'Clicked song plays filtered results only', 'Toggle whether clicking a song in a filtered playlist queues only the filtered songs instead of the whole playlist', ['filtered queue', 'click song queue', 'play filtered only', 'whole playlist', '只播放筛选结果', '点歌队列', '筛选后播放', '整张歌单', '过滤播放'], context => context.settings.toggleTrackClickFilteredQueue()),
    createToggleCommand('settings-toggle-bottom-subtitle-overlay', 'settings', 'Toggle bottom subtitle overlay', 'Show or hide the whole bottom subtitle overlay', [
        'bottom subtitle overlay',
        'subtitle overlay',
        'hide subtitle overlay',
        'show subtitle overlay',
        'bottom subtitles',
        'hide bottom subtitles',
        '底部字幕层',
        '隐藏底部字幕层',
        '显示底部字幕层',
        '底部字幕',
        '隐藏底部字幕',
        '显示底部字幕',
        'zimu ceng',
    ], context => context.settings.toggleBottomSubtitleOverlay()),
    createToggleCommand('settings-cycle-subtitle-content-mode', 'settings', 'Cycle subtitle content mode', 'Cycle subtitle content between translation, romanization, and romanization plus translation', [
        'subtitle translation',
        'translation subtitle',
        'show subtitle translation',
        'lyrics translation',
        'caption translation',
        'subtitle romanization',
        'romanized lyrics',
        'romaji',
        'dual subtitle',
        'bilingual subtitle',
        '字幕翻译',
        '显示翻译',
        '翻译字幕',
        '歌词翻译',
        '切换翻译字幕',
        '罗马音',
        '罗马字',
        '双行字幕',
        '副字幕',
    ], context => context.settings.cycleSubtitleContentMode(), { icon: Languages }),
    // 字幕的完整调节（行数、每行内容、背景、副字幕）；浮在进度条上方的字幕按钮也是它。
    subtitleSettingsCommand,
    createToggleCommand('settings-toggle-subtitle-background', 'settings', 'Toggle subtitle background', 'Show or hide the readability background behind visualizer subtitles', [
        'subtitle background',
        'subtitle readability background',
        'caption background',
        'show subtitle background',
        'hide subtitle background',
        '字幕背景',
        '切换字幕背景',
        '显示字幕背景',
        '隐藏字幕背景',
        '字幕底色',
    ], context => context.settings.toggleSubtitleOverlayBackground()),
    createAppLanguageCommand('settings-language-system', 'system', 'Follow system language', 'Use the browser or system language', ['system language', 'follow system', 'auto language', '跟随系统', '系统语言']),
    createAppLanguageCommand('settings-language-zh-CN', 'zh-CN', 'Switch language to Simplified Chinese', 'Use Simplified Chinese in the interface', ['chinese', 'simplified chinese', '中文', '简体中文']),
    createAppLanguageCommand('settings-language-zh-TW', 'zh-TW', 'Switch language to Traditional Chinese', 'Use Traditional Chinese in the interface', ['traditional chinese', 'taiwan region', 'chinese traditional', '繁體中文', '繁体中文', '正體中文']),
    createAppLanguageCommand('settings-language-en', 'en', 'Switch language to English', 'Use English in the interface', ['english', 'interface english', '英文']),
    createAppLanguageCommand('settings-language-in', 'in', 'Switch language to Indonesian', 'Use Bahasa Indonesia in the interface', ['indonesian', 'bahasa indonesia', 'indonesia', '印尼语', 'bhs']),
    createAppLanguageCommand('settings-language-vi', 'vi', 'Switch language to Vietnamese', 'Use Vietnamese in the interface', ['vietnamese', 'tieng viet', 'tiếng việt', 'viet nam', 'việt nam', '越南语'])
];
