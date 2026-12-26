import { defineCommand } from '../commandFactories';
import { openPerfCheck } from '../../perfCheck/openPerfCheck';
import { backgroundPickerSurface, visualizerPickerSurface } from '../surfaces/pickerSurface';
import { Camera, LayoutGrid, Wallpaper } from 'lucide-react';
import type { CommandPaletteCommand } from '../types';
import { createBackgroundCommand, createToggleCommand, createVisualizerCommand } from '../commandFactories';
import { lyricSegmentationCommand } from './lyricSegmentationCommand';
import { NOMAND_EFFECT_COMMANDS } from './nomandEffectCommands';
import { VISUALIZER_REGISTRY } from '../../visualizer/registry';
import { VISUALIZER_BACKGROUND_REGISTRY } from '../../visualizer/backgrounds/registry';
import { isMachiCameraBarOpen, toggleMachiCameraBar } from '../../visualizer/machi/cameraBar';

// src/components/command-palette/commands/visualizerCommands.ts
// Commands in the `visualizer` group: switching lyric animation modes and background layouts.
//
// The command that switches to a lyric style or to a background is written in that mode's own
// entry.tsx (`command`) and listed here in registry order, so a new mode adds no line to this file.
// A mod's mode has no command of its own; the two pickers list it.

// Latent's three display variants. They are listed right after Latent's own switch command.
const LATENT_VARIANT_COMMANDS: CommandPaletteCommand[] = [
    {
        id: 'background-latent-dithering',
        group: 'visualizer',
        title: 'Latent: Pixel',
        description: 'Show only the Dithering layer in Latent background',
        keywords: ['latent dithering', '隐现像素', '像素层'],
        execute: (_input, context) => {
            context.visualizer.setVisualizerBackgroundMode('latent');
            context.visualizer.setLatentBackgroundTuning({ displayMode: 'dithering' });
            return true;
        },
    },
    {
        id: 'background-latent-mesh',
        group: 'visualizer',
        title: 'Latent: Fluid',
        description: 'Show only the MeshGradient layer in Latent background',
        keywords: ['latent mesh', 'mesh gradient', '隐现流体', '流体层'],
        execute: (_input, context) => {
            context.visualizer.setVisualizerBackgroundMode('latent');
            context.visualizer.setLatentBackgroundTuning({ displayMode: 'mesh' });
            return true;
        },
    },
    {
        id: 'background-latent-both',
        group: 'visualizer',
        title: 'Latent: Mixed',
        description: 'Show both shader layers in Latent background',
        keywords: ['latent both', '隐现混合', '双层背景'],
        execute: (_input, context) => {
            context.visualizer.setVisualizerBackgroundMode('latent');
            context.visualizer.setLatentBackgroundTuning({ displayMode: 'both' });
            return true;
        },
    },
];

// What finds any of 智能动感模式's three commands (Sonnet and Diorama on the beats, Pendolo on the drums).
const SMART_BEAT_KEYWORDS = ['smart beat', 'beat fx', 'beat this', 'sonnet beat', 'diorama beat', 'pendolo drums', '智能动感模式', '动感', '节拍', '鼓点', '推镜裂光', '水镜涟漪', '仿真鼓面', '商籁动感', '镜台涟漪', '时计'];

export const visualizerCommands: CommandPaletteCommand[] = [
    lyricSegmentationCommand,
    defineCommand({
        id: 'visualizer-picker',
        executeShortcut: 'm',
        group: 'visualizer',
        title: 'Pick a visualizer',
        description: 'Browse lyric animation modes and click one to switch',
        keywords: ['visualizer picker', 'pick visualizer', 'browse visualizers', '可视化选择器', '选择可视化', '歌词动画选择'],
        icon: LayoutGrid,
        requiresInput: true,
        surface: visualizerPickerSurface,
        placeholder: context => context.shared.t('commandPalette.pickerFilterPlaceholder', 'Type to filter, then click or press Enter'),
        execute: () => false,
    }),
    defineCommand({
        id: 'background-picker',
        executeShortcut: 'g',
        group: 'visualizer',
        title: 'Pick a background',
        description: 'Browse background layouts and click one to switch',
        keywords: ['background picker', 'pick background', 'browse backgrounds', '背景选择器', '选择背景'],
        icon: Wallpaper,
        requiresInput: true,
        surface: backgroundPickerSurface,
        placeholder: context => context.shared.t('commandPalette.pickerFilterPlaceholder', 'Type to filter, then click or press Enter'),
        execute: () => false,
    }),
    // 智能动感模式's on / off toggle, as v0.7.21 shipped it (from the PR #750 review): kept, and visible,
    // so the shortcuts and pinned slots bound to its id keep working (pinned slots only resolve visible commands).
    createToggleCommand('smart-beat-toggle', 'visualizer', 'Smart beat mode on / off', 'Turn the beat effects (Sonnet and Diorama on the beats, Pendolo on the drums) on or off', SMART_BEAT_KEYWORDS, context => context.visualizer.toggleSmartBeat()),
    // 智能动感模式, one command per mode (SmartBeatMode), listed off -> stored only -> on as in its settings.
    createToggleCommand('smart-beat-off', 'visualizer', 'Smart beat mode: Off', 'Turn the beat effects off; every picture as it was', [...SMART_BEAT_KEYWORDS, 'off', '关闭', '关'], context => context.visualizer.setSmartBeatMode('off')),
    createToggleCommand('smart-beat-cached', 'visualizer', 'Smart beat mode: Analysed only', 'Play the beat effects from tracks already analysed only; smart beat itself analyses nothing new and leaves the GPU alone (automix is not affected)', [...SMART_BEAT_KEYWORDS, 'cached', 'cache only', 'analysed only', '只用已分析', '缓存', '半开'], context => context.visualizer.setSmartBeatMode('cached')),
    createToggleCommand('smart-beat-on', 'visualizer', 'Smart beat mode: On', 'Play the beat effects, analysing a track not analysed yet on the GPU', [...SMART_BEAT_KEYWORDS, 'on', '开启', '开', '全开'], context => context.visualizer.setSmartBeatMode('on')),
    ...VISUALIZER_REGISTRY.flatMap(({ mode, command }) => (
        command ? [createVisualizerCommand(mode, command.title, command.description, command.keywords)] : []
    )),
    // 町景的取景控制条（machi/MachiCameraBar.tsx）：只在播放页、正在画町景时有；打开时收起侧边面板，让出画面。
    defineCommand({
        id: 'visualizer-machi-camera-bar',
        group: 'visualizer',
        title: 'Machi: Viewfinder',
        description: "Show or hide Machi's viewfinder bar on the player page to set the view, focus, aperture and drift",
        keywords: ['viewfinder', 'photo mode', 'camera', 'aperture', 'bokeh', 'depth of field', 'focus', 'machi camera', '取景', '取景控制条', '拍照模式', '摄影机', '镜头', '光圈', '景深', '对焦', '町景'],
        icon: Camera,
        isAvailable: context => (context ? context.scope.view === 'player' && context.visualizer.visualizerMode === 'machi' : false),
        execute: (_input, context) => {
            toggleMachiCameraBar();
            if (isMachiCameraBarOpen()) context.panel.setIsPanelOpen(false);
            return true;
        },
    }),
    // 雾笺的窗外和前面的玻璃：只在正在画雾笺时有，换完在状态栏报一声换成了哪个
    defineCommand({
        id: 'visualizer-nebbia-behind-cycle',
        group: 'visualizer',
        title: 'Nebbia: Switch window scene',
        description: "Switch what is outside Nebbia's window: night street, Dream Sea Glow or the background; the front glass stays as it is",
        keywords: ['nebbia scene', 'window scene', 'outside the window', 'aquarium', 'night street', 'dream sea glow', '雾笺', '窗外', '切换窗外', '背景样式', '梦海流萤', '雨夜街景', '水族箱'],
        icon: Wallpaper,
        isAvailable: context => (context ? context.visualizer.visualizerMode === 'nebbia' : false),
        execute: (_input, context) => {
            const { t } = context.shared;
            const behind = context.visualizer.cycleNebbiaBehind();
            context.shared.setStatusMsg({ type: 'success', text: `${t('options.nebbiaBehind', 'Outside the window')}: ${t(`options.nebbiaBehind_${behind}`, behind)}`, channel: 'setting:nebbia_tuning:behind' });
            return true;
        },
    }),
    defineCommand({
        id: 'visualizer-nebbia-glass-cycle',
        group: 'visualizer',
        title: 'Nebbia: Switch front glass',
        description: "Switch the glass in front of Nebbia's window between rain and dew",
        keywords: ['nebbia glass', 'front glass', 'glass style', 'rain glass', 'dew', 'condensation', '雾笺', '玻璃', '切换玻璃', '玻璃样式', '雨窗', '凝露'],
        icon: Wallpaper,
        isAvailable: context => (context ? context.visualizer.visualizerMode === 'nebbia' : false),
        execute: (_input, context) => {
            const { t } = context.shared;
            const glass = context.visualizer.cycleNebbiaGlass();
            context.shared.setStatusMsg({ type: 'success', text: `${t('options.nebbiaGlass', 'Front glass')}: ${t(`options.nebbiaGlass_${glass}`, glass)}`, channel: 'setting:nebbia_tuning:glass' });
            return true;
        },
    }),
    createToggleCommand('visualizer-nebbia-direct-write', 'visualizer', 'Nebbia: Direct handwriting', 'Write lyrics without fogged glass', ['nebbia', 'handwriting', '雾笺', '直接手写'], context => context.visualizer.toggleNebbiaDirectWrite(), {
        isAvailable: context => context?.visualizer.visualizerMode === 'nebbia',
    }),
    createToggleCommand('video-layer-toggle', 'visualizer', 'Video layer behind lyrics', 'Show or hide the muted video layer behind the lyrics', ['video layer', 'background video', 'video behind lyrics', '视频层', '背景视频', '歌词后方视频'], context => context.visualizer.toggleVideoLayer()),
    defineCommand({
        id: 'video-layer-pick',
        group: 'visualizer',
        title: 'Video layer: pick a local video',
        description: 'Choose a local video to play behind the lyrics',
        keywords: ['pick video', 'local video', 'video layer', 'mv', '选择视频', '本地视频', '视频层', '背景视频'],
        execute: (_input, context) => {
            void context.visualizer.pickVideoLayerFile().catch((error) => {
                console.error('[VideoLayer] Failed to pick a video:', error);
            });
            return true;
        },
    }),
    createToggleCommand(
        'visualizer-toggle-glow-blur-quantize',
        'visualizer',
        'Fix lyric animation freeze on Linux',
        'Change how some lyric animations draw their glow, fixing occasional freezes after long playback on Linux',
        ['lyric freeze', 'freeze fix', 'linux', 'glow', 'fd leak', 'stepped glow', '歌词卡死', '动画卡死', '画面定格', '发光半径分档', '发光', 'faguangbanjing', 'fgbj'],
        context => context.visualizer.toggleGlowBlurQuantize(),
    ),
    defineCommand({
        id: 'perf-check-run',
        group: 'visualizer',
        title: 'Run the performance check',
        description: 'Measure the frame rate of a lyric style with the analysis running, and try the frame-rate cap, canvas resolution and anti-aliasing',
        keywords: ['performance check', 'benchmark', 'fps', 'frame rate', 'lag', 'stutter', '性能检测', '跑分', '帧率', '卡顿', '测试性能'],
        platform: ['electron'],
        execute: () => openPerfCheck(),
    }),
    createToggleCommand('visualizer-toggle-random-per-song', 'visualizer', 'Random visualizer for every song', 'Toggle a random lyric animation mode whenever the song changes', ['random visualizer', 'random animation', 'per song', '随机歌词动画', '每首歌随机动画'], context => context.visualizer.toggleRandomVisualizerModePerSong()),
    {
        id: 'background-monet-full-overlay',
        group: 'visualizer',
        title: 'Background: Monet Full Screen Overlay',
        description: 'Switch background to Monet full screen overlay layout',
        keywords: ['monet full screen', 'monet full', 'overlay', '莫奈全屏叠色', '全屏叠色', '莫奈', '背景切换到 莫奈: 全屏叠色', '背景切换到莫奈全屏叠色'],
        execute: (_input, context) => {
            context.visualizer.setVisualizerBackgroundMode('monet');
            context.visualizer.setMonetBackgroundTuning({ backgroundLayout: 'full-overlay' });
            return true;
        },
    },
    {
        id: 'background-monet-half-gradient',
        group: 'visualizer',
        title: 'Background: Monet Half Screen Gradient',
        description: 'Switch background to Monet half screen gradient layout',
        keywords: ['monet half screen', 'monet half', 'gradient', '莫奈半屏渐变', '半屏渐变', '莫奈', '背景切换到 莫奈: 半屏渐变', '背景切换到莫奈半屏渐变'],
        execute: (_input, context) => {
            context.visualizer.setVisualizerBackgroundMode('monet');
            context.visualizer.setMonetBackgroundTuning({ backgroundLayout: 'half-pane-gradient' });
            return true;
        },
    },
    // Monet has no plain switch command (the two above pick a layout); Latent's and Nomand's variants follow their own.
    ...VISUALIZER_BACKGROUND_REGISTRY.flatMap(({ mode, command }) => [
        ...(command ? [createBackgroundCommand(mode, command.title, command.description, command.keywords)] : []),
        ...(mode === 'latent' ? LATENT_VARIANT_COMMANDS : []),
        ...(mode === 'nomand' ? NOMAND_EFFECT_COMMANDS : []),
    ]),
];
