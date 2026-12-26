import { PlayerState } from '../../../types';
import { Heart, ListX, Pause, Pencil, Piano, Play, Repeat, Search, Shuffle, SkipBack, SkipForward, Star, Undo2, Volume1, Volume2, VolumeX } from 'lucide-react';
import { executeModeCommand } from './executeModeCommand';
import { queueCommand } from './queueCommand';
import { volumeCommand } from './volumeCommand';
import { isHifiVolumeFixed, tellHifiVolumeFixed } from '../surfaces/volumeSurface';
import { fmModeCommand } from './fmModeCommand';
import { stationModeCommand } from './stationModeCommand';
import { recommendationPreferencesCommand } from './recommendationPreferencesCommand';
import type { CommandPaletteCommand, CommandPaletteContext } from '../types';
import { createToggleCommand, createReplayGainCommand, createSoundPresetCommand, defineCommand } from '../commandFactories';
import { canShuffleQueue } from '../../../utils/playbackNeighbors';
import { undoFoliumQueueReplace, useFoliumQueueUndoStore } from '../../../mods/runtime/queue/queueReplaceUndo';

// src/components/command-palette/commands/playbackCommands.ts
// Commands in the `playback` group: transport, queue, volume, Personal FM mode, ReplayGain, and
// sound presets.

/** One press of volume up or down, as a fraction of full volume. */
const VOLUME_STEP = 0.05;

/** Volume up and down: on HiFi without software volume the DAC or amplifier sets the level, so they say so instead. */
const stepVolumeUnlessFixed = (context: CommandPaletteContext, delta: number) => {
    if (isHifiVolumeFixed(context)) {
        tellHifiVolumeFixed(context);
        return;
    }
    context.playback.stepVolume(delta);
};

export const playbackCommands: CommandPaletteCommand[] = [
    executeModeCommand,
    queueCommand,
    createToggleCommand(
        'queue-keep-open',
        'playback',
        'Keep queue palette open',
        'Toggle keeping the command palette open after choosing a queue song',
        ['stay open', 'keep queue open', '切歌不关闭', '队列保持打开'],
        context => context.playback.setQueuePaletteKeepOpen(!context.playback.queuePaletteKeepOpen),
    ),
    createToggleCommand(
        'player-gestures',
        'playback',
        'Player page gestures',
        'Toggle double-tap play/pause and swipe to change track on the player page',
        ['player gestures', 'gesture control', 'swipe', 'double tap', '播放页手势', '滑动切歌', '双击暂停'],
        context => context.playback.setPlayerGesturesEnabled(!context.playback.playerGesturesEnabled),
    ),
    volumeCommand,
    fmModeCommand,
    stationModeCommand,
    recommendationPreferencesCommand,
    createReplayGainCommand('off', 'Disable ReplayGain', 'Play audio without ReplayGain adjustment', ['replaygain off', 'audio gain off', '关闭音频增益', '关闭 replaygain', 'gbyyzy']),
    createReplayGainCommand('track', 'ReplayGain: Track mode', 'Apply per-track ReplayGain adjustment', ['replaygain track', 'track gain', 'single track gain', '单曲增益', '单曲 replaygain']),
    createReplayGainCommand('album', 'ReplayGain: Album mode', 'Apply album ReplayGain adjustment', ['replaygain album', 'album gain', '专辑增益', '专辑 replaygain']),
    createReplayGainCommand('auto', 'ReplayGain: Smart balance', 'Measure each song’s loudness and turn the loud ones down to match', ['volume balance', 'loudness normalization', 'replaygain auto', '智能平衡', '音量平衡', '响度平衡']),
    {
        id: 'playback-equalizer',
        // It opens the controls panel tab to reach the equalizer, so it needs the player surface.
        scope: 'player-surface',
        executeShortcut: 'e',
        group: 'playback',
        title: 'Audio effects',
        description: 'Open the equalizer and effect chain',
        keywords: ['equalizer', 'audio equalizer', 'eq', '10 band eq', 'effect chain', '均衡器', '音频均衡器', '十段均衡器', '音效', '效果器', 'jhh', 'ypjhh'],
        execute: (_input, context) => {
            context.panel.setPanelTab('controls');
            context.panel.setIsPanelOpen(true);
            context.playback.openAudioEqualizer();
            return true;
        },
    },
    createSoundPresetCommand('flat', 'Sound: Level', 'Clear the equalizer and every effect', ['flat', 'reset audio effects', '水平', '关闭音效']),
    createSoundPresetCommand('lofi', 'Sound: Lo-Fi', 'Filtered, crushed and wobbly with vinyl noise', ['lofi', 'lo-fi', 'low fidelity', '低保真']),
    createSoundPresetCommand('radio', 'Sound: Radio', 'Narrow band, nearly mono broadcast tone', ['radio', 'am radio', 'telephone', '收音机', '广播']),
    createSoundPresetCommand('hall', 'Sound: Hall', 'Wide stereo image with reverb space', ['hall', 'reverb', 'space', '大厅', '混响', '空间', 'daating']),
    createSoundPresetCommand('vocal', 'Sound: Vocal', 'Lift the voice range and tighten dynamics', ['vocal', 'voice', '人声']),
    createSoundPresetCommand('bass', 'Sound: Bass boost', 'Heavier low end with extra punch', ['bass boost', 'bass', '低音增强', '重低音']),
    createSoundPresetCommand('custom1', 'Sound: Custom 1', 'Apply the first saved custom sound', ['custom 1', 'custom sound 1', '自定义 1', '自定义音效1', 'zidingyi1', 'zdy1']),
    createSoundPresetCommand('custom2', 'Sound: Custom 2', 'Apply the second saved custom sound', ['custom 2', 'custom sound 2', '自定义 2', '自定义音效2', 'zidingyi2', 'zdy2']),
    // Folium 1.7: offered only while a mod's equalizer curve is kept, playing or on hold.
    defineCommand({
        id: 'playback-sound-mod-curve-release',
        group: 'playback',
        title: 'Sound: Back to my own',
        description: 'Take off the equalizer curve a mod put in place',
        keywords: ['mod curve', 'restore sound', 'my sound', '模组曲线', '换回音效', '我的音效'],
        isAvailable: context => context?.playback.hasModEqualizerCurve() ?? false,
        execute: (_input, context) => {
            context.playback.releaseModEqualizerCurve();
            return true;
        },
    }),
    {
        id: 'playback-play',
        group: 'playback',
        title: 'Play',
        description: 'Start playback when paused',
        keywords: ['播放'],
        icon: Play,
        execute: (_input, context) => {
            if (context.shared.playerState !== PlayerState.PLAYING) {
                context.playback.togglePlay();
            }
            return true;
        },
    },
    {
        id: 'playback-pause',
        group: 'playback',
        title: 'Pause',
        description: 'Pause current playback',
        keywords: ['暂停'],
        icon: Pause,
        execute: (_input, context) => {
            if (context.shared.playerState === PlayerState.PLAYING) {
                context.playback.togglePlay();
            }
            return true;
        },
    },
    createToggleCommand(
        'playback-toggle',
        'playback',
        'Play / Pause',
        'Pause when playing, play when paused',
        ['play pause', 'toggle playback', 'resume', '播放暂停', '暂停播放', '继续播放'],
        context => context.playback.togglePlay(),
        { icon: Play },
    ),
    createToggleCommand('playback-next', 'playback', 'Next track', 'Play the next track', ['next', '下一首'], context => context.playback.next(), { icon: SkipForward, executeShortcut: 'n' }),
    createToggleCommand('playback-prev', 'playback', 'Previous track', 'Play the previous track', ['prev', 'previous', '上一首'], context => context.playback.prev(), { icon: SkipBack, executeShortcut: 'b' }),
    createToggleCommand('playback-loop', 'playback', 'Toggle loop', 'Change loop mode', ['loop', '循环'], context => context.playback.toggleLoop(), { icon: Repeat, executeShortcut: 'l' }),
    createToggleCommand(
        'playback-like',
        'playback',
        'Like current song',
        'Add the current song to your favourites, or take it back out',
        ['like', 'unlike', 'favourite', 'favorite', 'star', '喜欢', '收藏', '取消收藏'],
        context => { void context.playback.toggleSongLike(); },
        {
            icon: Heart,
            // Whether it likes or unlikes is the one thing the static title cannot say.
            isAvailable: context => (context ? Boolean(context.shared.currentSong) : true),
        },
    ),
    createToggleCommand(
        'playback-add-to-playlist',
        'playback',
        'Add to a playlist',
        'Put the current song in one of your playlists',
        ['add to playlist', 'playlist', 'collect', '添加到歌单', '收藏到歌单', '加入歌单'],
        context => context.playback.openAddToPlaylist(),
        {
            icon: Star,
            isAvailable: context => (context ? context.playback.canAddCurrentSongToPlaylist : true),
        },
    ),
    createToggleCommand(
        'playback-mute',
        'playback',
        'Mute',
        'Silence playback, or bring the sound back',
        ['unmute', 'silence', '静音', '取消静音'],
        context => context.playback.toggleMute(),
        { icon: VolumeX },
    ),
    createToggleCommand(
        'playback-volume-up',
        'playback',
        'Volume up',
        'Raise the volume by 5%',
        ['louder', 'increase volume', '音量加', '调大音量', '大声'],
        context => stepVolumeUnlessFixed(context, VOLUME_STEP),
        { icon: Volume2 },
    ),
    createToggleCommand(
        'playback-volume-down',
        'playback',
        'Volume down',
        'Lower the volume by 5%',
        ['quieter', 'decrease volume', '音量减', '调小音量', '小声'],
        context => stepVolumeUnlessFixed(context, -VOLUME_STEP),
        { icon: Volume1 },
    ),
    createToggleCommand('playback-shuffle', 'playback', 'Shuffle queue', 'Shuffle current play queue', ['shuffle', '打乱', '打乱队列'], context => context.playback.shuffleQueue(), {
        icon: Shuffle,
        executeShortcut: 'r',
        // The palette's context does not say whether the stage is playing, so that part is false.
        isAvailable: context => (context ? canShuffleQueue(context.playback.queue.length, context.playback.isFmMode, false) : true),
    }),
    {
        id: 'playback-clear-queue',
        isAvailable: context => (context ? !context.playback.isFmMode && context.playback.queue.length > 0 : true),
        group: 'playback',
        title: 'Clear queue',
        description: 'Remove all songs from the current play queue',
        keywords: ['empty queue', 'clear playlist', 'remove all songs', '清空队列', '清空播放队列', '清除队列'],
        icon: ListX,
        execute: (_input, context) => {
            if (context.playback.queue.length === 0) {
                return false;
            }
            context.playback.clearQueue();
            return true;
        },
    },
    {
        // Folium 1.7: the lasting way back from a mod's replaceQueue, for when its notice was pushed off the toast.
        id: 'playback-undo-queue-replace',
        isAvailable: () => useFoliumQueueUndoStore.getState().modId !== null,
        group: 'playback',
        title: 'Undo mod queue replacement',
        description: 'Bring back the play queue from before a mod replaced it',
        keywords: ['undo queue', 'restore queue', '撤销替换', '恢复队列', '撤销队列'],
        icon: Undo2,
        execute: () => undoFoliumQueueReplace(),
    },
    {
        id: 'playback-auto-match-best-lyric',
        executeShortcut: 'a',
        group: 'playback',
        // 「自动」写进标题，和打开匹配窗口的「为当前歌曲匹配歌词」分开。
        title: 'Auto-match best lyrics',
        description: 'Run automatic best lyric matching for the current song',
        keywords: ['best lyrics', 'auto match lyrics', '最佳歌词', '匹配最佳歌词', '自动匹配最佳歌词', '自动匹配歌词'],
        execute: (_input, context) => context.playback.runAutoMatchBestLyric(),
    },
    {
        id: 'playback-toggle-pure-music',
        // 只对本地歌曲有意义，与两个歌词匹配窗口里的「标记为纯音乐」是同一个开关。
        isAvailable: context => (context ? context.playback.canToggleCurrentSongPureMusicMark : true),
        group: 'playback',
        title: 'Mark or unmark as instrumental',
        description: 'Mark the current local song as instrumental so its lyrics are no longer matched automatically; run again to unmark',
        keywords: ['instrumental', 'pure music', 'no lyrics', '纯音乐', '标记纯音乐', '取消纯音乐', '无歌词'],
        icon: Piano,
        execute: (_input, context) => context.playback.toggleCurrentSongPureMusicMark(),
    },
    defineCommand({
        id: 'playback-match-lyrics',
        // 与播放面板来源页的「匹配歌词」按钮打开同一个窗口、问同一个问题（openLyricMatch 自己也按它拦）。
        // 不给 executeShortcut：它只是打开一个要接着操作的窗口，搜到再回车就够了。
        isAvailable: context => (context ? context.playback.canOpenLyricMatch : true),
        group: 'playback',
        title: 'Match lyrics for current song',
        description: 'Open the lyric match window of the current song to search each lyric source and save the one you pick',
        keywords: ['match lyrics', 'search lyrics', 'lyric match window', '匹配歌词', '搜索歌词', '换歌词', '歌词匹配窗口'],
        icon: Search,
        execute: (_input, context) => context.playback.openLyricMatch(),
    }),
    defineCommand({
        id: 'playback-edit-local-song-info',
        // 与播放面板封面页的铅笔、本地页的「匹配元数据」同一个窗口、同一个判断（getEditableLocalSongId）。标题跟窗口
        // 叫「匹配元数据」，关键词留着「编辑歌曲信息」，按旧叫法也搜得到。
        isAvailable: context => (context ? context.playback.canEditCurrentLocalSong : true),
        group: 'playback',
        title: 'Match metadata for current song',
        description: 'Open the metadata match window of the current local song to change its title, artists, album or cover',
        keywords: ['edit song info', 'edit metadata', 'match metadata', '编辑歌曲信息', '修改元数据', '匹配元数据'],
        icon: Pencil,
        execute: (_input, context) => context.playback.openCurrentLocalSongEditor(),
    }),
    defineCommand({
        id: 'playback-restore-file-metadata',
        // 与本地文件页的「还原为文件元数据」按钮读同一个答案（localSongEdit.ts 的小 store：正在放的本地歌有没有
        // 可还原的字段），按下时现读，不用建上下文时的快照。不弹确认：只撤自动匹配写的字段，手动改的不动，
        // 想要回来可以再匹配。也不给 executeShortcut：改的是曲库数据，误按一个前缀键不该悄悄改掉。
        isAvailable: context => (context ? context.playback.canRestoreCurrentLocalSong() : true),
        group: 'playback',
        title: 'Restore current song to file metadata',
        description: 'Put back the title, artists, album and cover from the file where automatic matching changed them; manual edits stay',
        keywords: ['restore metadata', 'file metadata', 'undo auto match', 'file tags', '还原元数据', '文件元数据', '撤销自动匹配', '文件标签'],
        icon: Undo2,
        execute: (_input, context) => context.playback.restoreCurrentLocalSongToFileMetadata(),
    }),
];
