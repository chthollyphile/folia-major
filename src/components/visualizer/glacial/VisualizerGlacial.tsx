import React, { useLayoutEffect, useRef, useState } from 'react';
import { getLineRenderEndTime } from '../../../utils/lyrics/renderHints';
import type { VisualizerSharedProps } from '../definition';
import { useLyricRenderQuality } from '../renderQuality/useLyricRenderQuality';
import { useVisualizerRuntime } from '../runtime';
import { useFirstFrameDrawn } from '../styleTransition/firstFrame';
import { resolveSubtitleFontSizes } from '../subtitleFontSizes';
import VisualizerShell from '../VisualizerShell';
import VisualizerStill from '../still/VisualizerStill';
import VisualizerSubtitleOverlay from '../VisualizerSubtitleOverlay';
import { createScene } from './scene';
import type { GlacialTuning } from './types';

// The shared shell owns subtitles and player chrome. Only the WebGL scene subscribes to the clock.
const VisualizerGlacial: React.FC<VisualizerSharedProps & { tuning: GlacialTuning }> = props => {
    const { currentTime, currentLineIndex, lines, theme, audioPower, audioBands, showText = true } = props;
    const host = useRef<HTMLDivElement>(null);
    const scene = useRef<ReturnType<typeof createScene> | null>(null);
    const firstFrame = useFirstFrameDrawn();
    const [failed, setFailed] = useState(false);
    const { activeLine, recentCompletedLine, nextLines } = useVisualizerRuntime({
        currentLineIndex, currentTime, lines, getLineEndTime: getLineRenderEndTime,
    });
    const quality = useLyricRenderQuality(props.tuning.render);
    const renderScale = props.isPreviewMode ? 1 : quality.scale;
    const latest = useRef({ ...props, renderScale });
    useLayoutEffect(() => {
        latest.current = { ...props, renderScale };
        scene.current?.update(latest.current);
    }, [props, renderScale]);

    useLayoutEffect(() => {
        if (!host.current) return;
        try {
            scene.current = createScene(host.current, latest.current);
        } catch (error) {
            console.warn('[Glacial] WebGL unavailable', error);
            setFailed(true);
        }
        firstFrame();
        return () => {
            scene.current?.destroy();
            scene.current = null;
        };
    }, [currentTime, firstFrame]);

    if (failed) return <VisualizerStill {...props} />;
    return (
        <VisualizerShell theme={theme} audioPower={audioPower} audioBands={audioBands} sharedProps={props} renderBackground={props.tuning.transparent}>
            <div className="absolute inset-0 pointer-events-none overflow-hidden" ref={host} aria-hidden="true" />
            <VisualizerSubtitleOverlay
                {...props}
                {...resolveSubtitleFontSizes(props.lyricsFontScale ?? 1)}
                keywordColorsEnabled={props.tuning.keywordColors}
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={recentCompletedLine}
                nextLines={nextLines}
            />
        </VisualizerShell>
    );
};

export default VisualizerGlacial;
