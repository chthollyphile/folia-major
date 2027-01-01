import React, { useEffect, useMemo, useRef } from 'react';
import { useVideoLayerSettingsStore } from '../../../stores/useVideoLayerSettingsStore';
import { isMainAppSurface } from '../../../utils/appSurface';
import { useSurfaceShowing } from '../../app/playback/surface/surfaceShowing';
import { BUILTIN_FONT_STACKS, resolveThemeFontWeight } from '../../../utils/fontStacks';
import type { VisualizerSharedProps } from '../definition';
import { useLyricRenderQuality } from '../renderQuality/useLyricRenderQuality';
import { useFirstFrameDrawn } from '../styleTransition/firstFrame';
import VisualizerShell from '../VisualizerShell';
import { ensureBitFontSheets, resolveBitFontStacks } from './bitFonts';
import { BIT_PALETTES } from './bitPalette';
import { BIT_OS_SCREEN_TEXT } from './bitTerminalText';
import { createBitRuntime, type BitRuntime, type BitRuntimeProps } from './createBitRuntime';
import { normalizeBitTuning } from './tuning';
import type { BitTuning } from './types';
import './bitTerminal.css';

// src/components/visualizer/bit/VisualizerBit.tsx
// 比特（Bit）的 React 外壳：8bit 黑客终端铺满全屏、半透明，后面透出 WebGL 的「码城」（代码楼群、PCB 电路地面、
// 字符流星雨、追逐的像素光团）和一队 8bit 滑冰小人。三层都由 createBitRuntime 的循环推；这里只挂节点、
// 把最新 props 放进 ref，换歌（seed）时让运行时重建城市。场景以后会有多个，「码城」是第一个。
// tuning（版式、动效、字体、磷光色、滑杆）也走 ref：改了不重建运行时，颜色、遮罩、辉光、字体写成 .bit-stage 上的 CSS 变量。

type VisualizerBitProps = VisualizerSharedProps & { bitTuning: BitTuning };

const VisualizerBit: React.FC<VisualizerBitProps> = ({
    bitTuning: rawTuning,
    currentTime,
    currentLineIndex,
    lines,
    theme,
    subtitleTheme,
    audioPower,
    audioBands,
    duration = 0,
    showText = true,
    paused = false,
    staticMode = false,
    isPreviewMode = false,
    hideTranslationSubtitle = false,
    lyricsFontScale = 1,
    subtitleFontScale = 1,
    seed = 'bit',
    songTitle,
    songArtist,
    isDaylight = false,
    ...sharedProps
}) => {
    // OBS 链接可携带手写的部分配置，不一定经过设置仓库。
    const bitTuning = useMemo(() => normalizeBitTuning(rawTuning), [rawTuning]);
    const surface = useSurfaceShowing();
    const video = useVideoLayerSettingsStore(state => state.videoLayerEnabled && state.videoLayerOpacity > 0
        && Boolean(state.localFileUrl ?? state.videoLayerUrl));
    const transparent = !isPreviewMode && (Boolean(sharedProps.background?.transparent)
        || (!staticMode && (surface || (isMainAppSurface && video))));
    const stageRef = useRef<HTMLDivElement>(null);
    const glCanvasRef = useRef<HTMLCanvasElement>(null);
    const spriteCanvasRef = useRef<HTMLCanvasElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const clockRef = useRef<HTMLSpanElement>(null);
    const progressRef = useRef<HTMLSpanElement>(null);
    const runtimeRef = useRef<BitRuntime | null>(null);
    const firstFrameDrawn = useFirstFrameDrawn();
    // 「动画与性能」的分辨率挡位；预览的小图保持原来的像素密度
    const renderQuality = useLyricRenderQuality();

    const monoFontStack = BUILTIN_FONT_STACKS.mono;
    const runtimeProps: BitRuntimeProps = {
        lines,
        currentLineIndex,
        currentTime,
        duration,
        paused,
        staticMode,
        showText,
        showTranslation: !hideTranslationSubtitle,
        isPreviewMode,
        renderScale: isPreviewMode ? 1 : renderQuality.scale,
        monoFontStack,
        tuning: bitTuning,
        audioBands,
    };
    // 运行时每帧从这个 ref 读最新 props（渲染后写入，不在渲染中改 ref）
    const propsRef = useRef(runtimeProps);
    // 循环停着时（暂停、静态）props 变了要叫醒它画一帧
    useEffect(() => {
        propsRef.current = runtimeProps;
        runtimeRef.current?.wake();
    });
    // 暂停时拖进度：时间变了也叫醒
    useEffect(() => currentTime.on('change', () => runtimeRef.current?.wake()), [currentTime]);

    // 运行时建时用最近一次的种子（lastSeedRef，下面的 effect 维护）；之后种子变了走 setSeed
    const lastSeedRef = useRef(seed);
    useEffect(() => {
        const stage = stageRef.current;
        const glCanvas = glCanvasRef.current;
        const spriteCanvas = spriteCanvasRef.current;
        const body = bodyRef.current;
        const clock = clockRef.current;
        const progress = progressRef.current;
        if (!stage || (!transparent && !glCanvas) || !spriteCanvas || !body || !clock || !progress) return undefined;
        const runtime = createBitRuntime({
            stage,
            glCanvas,
            spriteCanvas,
            terminal: { body, clock, progress },
            seed: lastSeedRef.current,
            getProps: () => propsRef.current,
            onFirstFrame: firstFrameDrawn,
        });
        runtimeRef.current = runtime;
        return () => {
            runtime.dispose();
            runtimeRef.current = null;
        };
    }, [firstFrameDrawn, transparent]);

    useEffect(() => {
        if (lastSeedRef.current === seed) return;
        lastSeedRef.current = seed;
        runtimeRef.current?.setSeed(seed);
    }, [seed]);

    // 像素 / CRT 字体的样式表只在选了它们时才挂（挂一次留着）
    useEffect(() => {
        ensureBitFontSheets(bitTuning.font);
    }, [bitTuning.font]);

    const fonts = resolveBitFontStacks(bitTuning.font, theme, subtitleTheme ?? theme);
    const palette = BIT_PALETTES[bitTuning.phosphor];
    const stageStyle = {
        backgroundColor: transparent ? 'transparent' : '#020a09',
        '--bit-accent': palette.accent,
        '--bit-core': palette.core,
        '--bit-dim': palette.dim,
        '--bit-soft': palette.soft,
        '--bit-glow': palette.glow,
        '--bit-glow-wide': palette.glowWide,
        '--bit-screen-rgb': palette.screenRgb,
        '--bit-mask': bitTuning.mask,
        '--bit-bloom': bitTuning.bloom,
        '--bit-mono': monoFontStack,
        '--bit-lyric-font': fonts.lyric,
        '--bit-translation-font': fonts.translation,
        // 用户设了字重就照用户的；没设时点阵字体用它唯一的 400（bitFonts.ts），别的字体当前行 700、其余 500
        '--bit-lyric-weight': resolveThemeFontWeight(theme, fonts.bitmap ? 400 : 700),
        '--bit-lyric-weight-dim': resolveThemeFontWeight(theme, fonts.bitmap ? 400 : 500),
        '--bit-translation-weight': resolveThemeFontWeight(subtitleTheme ?? theme, fonts.bitmap ? 400 : 500),
        '--bit-lyrics-scale': lyricsFontScale,
        '--bit-subtitle-scale': subtitleFontScale,
    } as React.CSSProperties;

    const marqueeText = [songTitle, songArtist, ...BIT_OS_SCREEN_TEXT.marqueeTail]
        .filter(Boolean)
        .join('  ·  ');

    return (
        <VisualizerShell
            theme={theme}
            audioPower={audioPower}
            audioBands={audioBands}
            sharedProps={{ ...sharedProps, seed, paused, staticMode, isPreviewMode, isDaylight }}
            renderBackground={false}
            className="visualizer-bit"
        >
            <div ref={stageRef} className="bit-stage absolute inset-0 overflow-hidden pointer-events-none" style={stageStyle}>
                {!transparent && <canvas ref={glCanvasRef} className="bit-canvas" />}
                <canvas ref={spriteCanvasRef} className="bit-canvas" />
                <div className="bit-screen">
                    <div className="bit-screen-glass" />
                    <div className="bit-inner">
                        <div className="bit-os-header">
                            <div className="bit-os-left">
                                <span className="bit-os-dot" />
                                <span>{BIT_OS_SCREEN_TEXT.title}</span>
                            </div>
                            <div className="bit-os-right">
                                <span>{BIT_OS_SCREEN_TEXT.scene}</span>
                                <span ref={clockRef} />
                                <span>{BIT_OS_SCREEN_TEXT.depth}</span>
                            </div>
                        </div>
                        <div ref={bodyRef} className="bit-body" />
                        <div className="bit-os-footer">
                            <span ref={progressRef} />
                            <div className="bit-marquee">
                                <span className="bit-marquee-track">
                                    {`>> ${marqueeText}  ·  >> ${marqueeText}  ·  `}
                                </span>
                            </div>
                        </div>
                    </div>
                    <div className="bit-screen-vignette" />
                    <div className="bit-screen-scanlines" />
                    <div className="bit-screen-sweep" />
                </div>
            </div>
        </VisualizerShell>
    );
};

export default VisualizerBit;
