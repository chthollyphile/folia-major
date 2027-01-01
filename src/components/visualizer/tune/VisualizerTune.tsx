import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useVideoLayerSettingsStore } from '../../../stores/useVideoLayerSettingsStore';
import { isMainAppSurface } from '../../../utils/appSurface';
import { useSurfaceShowing } from '../../app/playback/surface/surfaceShowing';
import type { Line } from '../../../types';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../../../utils/fontStacks';
import { getLineRenderEndTime } from '../../../utils/lyrics/renderHints';
import type { VisualizerSharedProps } from '../definition';
import { getLyricsBackgroundVocals } from '../harmonyRuntime';
import { useVisualizerPixiHost } from '../pixi/pixiRuntimeHost';
import { useVisualizerRuntime } from '../runtime';
import { useVisualizerSongCommit } from '../songHandover';
import { resolveSubtitleFontSizes } from '../subtitleFontSizes';
import VisualizerShell from '../VisualizerShell';
import { HarmonyTopContext } from '../VisualizerHarmonyOverlay';
import VisualizerSubtitleOverlay from '../VisualizerSubtitleOverlay';
import type { TuneTuning } from './tuning';
import { createRuntime, type RuntimeProps, type Song } from './runtime';

// Keep the Pixi director mounted across song changes and use Folia's shared subtitle overlay.
const EMPTY_LINES: Line[] = [];

const VisualizerTune: React.FC<VisualizerSharedProps & TuneTuning> = (props) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        audioPower,
        audioBands,
        showText = true,
        lyricsFontScale = 1,
        staticMode = false,
        paused = false,
        seed = 'tune',
        isPlayerChromeHidden = false,
        hideTranslationSubtitle = false,
        subtitleOverlayLayout,
        subtitleTheme,
        subtitleFontScale,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        subtitleUpcomingLyricsBlur,
    } = props;
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const [runtimeFailed, setRuntimeFailed] = useState(false);
    const surface = useSurfaceShowing();
    const video = useVideoLayerSettingsStore(state => state.videoLayerEnabled && state.videoLayerOpacity > 0
        && Boolean(state.localFileUrl ?? state.videoLayerUrl));
    const transparent = !props.isPreviewMode && (!!props.background?.transparent
        || (!staticMode && (surface || (isMainAppSurface && video))));
    // The shared harmony line sits over the top of the stage; banners start below it in songs that have one.
    const harmonyTop = useContext(HarmonyTopContext);
    const hasHarmony = useMemo(() => getLyricsBackgroundVocals(lines).length > 0, [lines]);
    const reserveTop = showText && props.showHarmonySubtitle !== false && hasHarmony
        ? harmonyTop + 64 * (subtitleFontScale ?? 1)
        : 0;
    const latest = useRef<RuntimeProps>({ ...props, transparent, reserveTop });
    latest.current = { ...props, transparent, reserveTop };

    const committedSong = useVisualizerSongCommit({ seed, lines, currentTime, readyGraceMs: 3000 });
    // The incoming clock can reset before its lyrics arrive. Never replay the previous song's opening.
    const waiting = committedSong.seed !== seed;
    // Same-track edits can change only timing or a later line, outside the handover signature.
    const committedLines = waiting || committedSong.isInstrumental || !lines.length ? EMPTY_LINES : lines;

    const { activeLine, recentCompletedLine, nextLines } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const song = useMemo<Song>(() => ({
        seed,
        lines: committedLines,
    }), [committedLines, seed]);

    const runtimeRef = useVisualizerPixiHost<Awaited<ReturnType<typeof createRuntime>>, Song>({
        hostRef,
        label: 'Tune',
        rebuildKey: [],
        song,
        create: (host, initial, signal) => createRuntime(host, initial, signal, () => latest.current),
        swap: (runtime, next) => runtime.swap(next),
        destroy: runtime => runtime.destroy(),
        onFailedChange: setRuntimeFailed,
    });
    useEffect(() => {
        runtimeRef.current?.refresh();
    }, [runtimeRef, paused, staticMode, theme, showText, lyricsFontScale, currentLineIndex,
        props.character, props.scene, props.keywordColors, props.isDaylight, transparent, currentTime, reserveTop]);

    useEffect(() => currentTime.on('change', () => {
        if (paused) runtimeRef.current?.refresh();
    }), [currentTime, paused, runtimeRef]);

    const subtitleFontSizes = resolveSubtitleFontSizes(lyricsFontScale);
    // 运行时建不起来时的退路：直接写当前这一句（还没唱到第一句时 currentLineIndex 是 -1）
    const fallbackText = currentLineIndex >= 0 && currentLineIndex < lines.length ? lines[currentLineIndex].fullText : '';

    return (
        <VisualizerShell
            theme={theme}
            audioPower={audioPower}
            audioBands={audioBands}
            sharedProps={props}
            renderBackground={false}
        >
            <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
                <div ref={hostRef} className="absolute inset-0" aria-hidden="true" />
                {runtimeFailed && (
                    <div
                        className="absolute inset-0 flex items-center justify-center px-10 text-center"
                        style={{
                            color: theme.primaryColor,
                            fontFamily: resolveThemeFontStack(theme),
                            fontWeight: resolveThemeFontWeight(theme, 800),
                            fontSize: `clamp(2rem, ${5.4 * lyricsFontScale}vw, 5.6rem)`,
                        }}
                    >
                        {showText && !waiting && !committedSong.isInstrumental ? (fallbackText || t('ui.waitingForMusic')) : null}
                    </div>
                )}
            </div>

            <VisualizerSubtitleOverlay
                keywordColorsEnabled={props.keywordColors}
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={recentCompletedLine}
                nextLines={nextLines}
                theme={theme}
                subtitleTheme={subtitleTheme}
                translationFontSize={subtitleFontSizes.translationFontSize}
                upcomingFontSize={subtitleFontSizes.upcomingFontSize}
                subtitleFontScale={subtitleFontScale}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                subtitleUpcomingLyricsBlur={subtitleUpcomingLyricsBlur}
                isPlayerChromeHidden={isPlayerChromeHidden}
                hideTranslationSubtitle={hideTranslationSubtitle}
                subtitleOverlayLayout={subtitleOverlayLayout}
            />
        </VisualizerShell>
    );
};

export default VisualizerTune;
