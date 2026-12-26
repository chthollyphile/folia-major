import React, { useEffect, useMemo, useRef } from 'react';
import { resolveThemeFontStack, resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../../../utils/fontStacks';
import { resolveLyricPixelRatio } from '../../../utils/lyricRenderQuality';
import { resolveLyricSubtitleTracks, resolveSubtitleContentMode } from '../../../utils/lyrics/alternateText';
import MiroSnowNight from './MiroSnowNight';
import { miroTiming, readableMiroText, swapMiroLine } from './miroTiming';
import type { VisualizerSharedProps } from '../definition';
import { drawStrokeWriteGlyph, placeLeftMiddleGlyph } from '../fontStrokes/strokeWriteCanvas';
import { resolveSourceGlyphState } from '../fontStrokes/strokeWriteSource';
import { useStrokeWriteSource } from '../fontStrokes/useStrokeWriteSource';
import { useLyricRenderQuality } from '../renderQuality/useLyricRenderQuality';
import VisualizerShell from '../VisualizerShell';
import type { MiroTuning } from './tuning';
import { drawMiroPaper, miroPalette } from './miroPaper';

// 米偌把一句歌词当成一页，纸面、字和题注都用同一个播放时钟。
const VisualizerMiro: React.FC<VisualizerSharedProps & { tuning: MiroTuning }> = props => {
    const { currentTime, lines: original, theme, subtitleTheme = theme, audioPower, audioPowerMax, audioBands,
        showText = true, isDaylight = false, lyricsFontScale = 1, subtitleFontScale = 1, hideTranslationSubtitle,
        subtitleContentMode, showSubtitleTranslation, songTitle, songArtist, staticMode, backgroundStaticMode, isPreviewMode } = props;
    const { transparent: hidePaper, swapTranslation, keywordColors, themeColorMix } = props.tuning;
    const desktop = !isPreviewMode && Boolean(props.background?.transparent);
    const snowNight = props.tuning.snowNight && !desktop;
    const transparent = hidePaper || desktop || snowNight;
    const lines = useMemo(() => swapTranslation
        ? original.map((item, i) => swapMiroLine(item, original[i + 1]?.startTime))
        : original, [original, swapTranslation]);
    const ref = useRef<HTMLCanvasElement>(null);
    const paperTheme = useMemo(() => theme.fontFamily?.trim() ? theme : { ...theme, fontFamily: snowNight ? 'KaiTi' : 'SimSun' }, [theme, snowNight]);
    const weight = resolveThemeFontWeight(paperTheme, 400);
    const source = useStrokeWriteSource(showText, paperTheme, weight, lines);
    const quality = useLyricRenderQuality();
    const scale = isPreviewMode ? 1 : quality.scale;
    const currentLineIndex = showText ? props.currentLineIndex : -1;
    const line = currentLineIndex >= 0 && currentLineIndex < lines.length ? lines[currentLineIndex] : null;

    const next = line && currentLineIndex + 1 < lines.length ? lines[currentLineIndex + 1].startTime : Infinity;
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const timeline = line && showText ? miroTiming(line, next, keywordColors ? paperTheme.wordColors : undefined) : [];
        const family = resolveThemeFontStack(paperTheme);
        const subFamily = subtitleTheme.fontFamily ? resolveThemeTranslationFontStack(subtitleTheme) : 'Georgia, serif';
        const mode = resolveSubtitleContentMode(subtitleContentMode, showSubtitleTranslation);
        const tracks = resolveLyricSubtitleTracks(line, hideTranslationSubtitle ? 'none' : mode, readableMiroText);
        const subWeight = resolveThemeFontWeight(subtitleTheme, 400);
        const palette = miroPalette(paperTheme, subtitleTheme, isDaylight, themeColorMix);
        const color = snowNight ? '#fff9ee' : palette.ink;
        const frozen = staticMode || backgroundStaticMode;
        let width = 0, height = 0, fontPx = 0, margin = 0;
        let glyphs: (typeof timeline[number] & { x: number; key: string })[] = [];

        const draw = () => {
            if (!width || !height) return;
            const t = currentTime.get();
            ctx.save();
            ctx.scale(canvas.width / 1600, canvas.height / 900);
            if (transparent) ctx.clearRect(0, 0, 1600, 900);
            else drawMiroPaper(ctx, frozen ? 74 : t, frozen ? 0 : audioPower.get(), isDaylight, audioPowerMax, palette);
            ctx.restore();
            if (!showText) return;
            ctx.save();
            ctx.scale(canvas.width / width, canvas.height / height);
            ctx.textBaseline = 'middle';
            ctx.fillStyle = color;
            const small = Math.min(width / 85, height / 46);
            if (snowNight) {
                ctx.textAlign = 'center';
                ctx.font = `italic ${subWeight} ${small * 1.55}px Georgia, serif`;
                ctx.fillText(songTitle || '', width / 2, height * 0.936, width * 0.8);
                ctx.textAlign = 'left';
            } else {
                ctx.font = `500 ${small}px sans-serif`;
                ctx.letterSpacing = `${small * 0.15}px`;
                ctx.fillText('FOLIA   /   MIRO', margin, height * 0.076, width * 0.36);
                ctx.textAlign = 'right';
                ctx.fillText(songTitle || '', width - margin, height * 0.076, width * 0.48);
                ctx.letterSpacing = '0px';
                ctx.globalAlpha = 0.2;
                ctx.fillRect(margin, height * 0.122, width - margin * 2, 1);
                ctx.globalAlpha = 1;
                ctx.textAlign = 'left';
                ctx.font = `italic ${small * 1.3}px Georgia, serif`;
                ctx.fillText(String(Math.max(0, currentLineIndex + 1)).padStart(2, '0'), margin, height * 0.92);
                ctx.fillRect(margin + small * 4, height * 0.92, small * 4, 1);
                ctx.font = `${small * 1.15}px sans-serif`;
                ctx.fillText(songArtist || '', margin + small * 10, height * 0.92, width * 0.64);
            }
            if (line && source && t >= line.startTime) {
                const elapsed = t - line.startTime;
                const duration = Math.max(0.1, line.endTime - line.startTime);
                const zoom = staticMode ? 1 : 0.94 + 0.1 * Math.min(1, elapsed / duration);
                ctx.translate(width / 2, height * (tracks.length ? (snowNight ? 0.45 : 0.475) : 0.5));
                ctx.scale(zoom, zoom);
                const font = `${weight} ${fontPx}px ${family}`;
                ctx.font = font;
                for (const glyph of glyphs) {
                    const { char, startTime, endTime, x, key } = glyph;
                    if (t < startTime) continue;
                    ctx.globalAlpha = 1;
                    const progress = resolveSourceGlyphState(source, key, char, startTime + (t - startTime) * glyph.speed, startTime, endTime);
                    if (progress === 'hidden') continue;
                    const ink = glyph.color ?? color;
                    ctx.fillStyle = ink;
                    const strokes = typeof progress === 'number' ? source.getStrokes(char) : null;
                    if (strokes && typeof progress === 'number' && drawStrokeWriteGlyph(ctx, strokes, progress,
                        placeLeftMiddleGlyph(ctx, char, x, 0, fontPx), target => {
                            target.font = font;
                            target.textAlign = 'left';
                            target.textBaseline = 'middle';
                            target.fillStyle = ink;
                            target.fillText(char, x, 0);
                        })) continue;
                    ctx.globalAlpha = Math.min(1, (t - startTime) / Math.min(0.12, glyph.duration));
                    ctx.fillText(char, x, 0);
                }
                if (tracks.length) {
                    ctx.globalAlpha = Math.min(1, elapsed * 6);
                    ctx.fillStyle = snowNight ? '#ffdda6' : palette.caption;
                    ctx.textAlign = 'center';
                    const size = Math.min(height * 0.07, small * (snowNight ? 2.1 : 1.85) * subtitleFontScale);
                    ctx.font = `italic ${subWeight} ${size}px ${subFamily}`;
                    tracks.forEach(({ text }, i) => {
                        ctx.fillText(text, 0, Math.max(fontPx * 0.85, height * (snowNight ? 0.165 : 0.15)) + i * size * 1.25, width * 0.82);
                    });
                }
            }
            ctx.restore();
        };
        const layout = () => {
            width = canvas.clientWidth;
            height = canvas.clientHeight;
            if (!width || !height) return;
            const ratio = resolveLyricPixelRatio(Math.min(2, window.devicePixelRatio || 1), scale);
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            margin = width * 0.054;
            ctx.font = `${weight} 100px ${family}`;
            const advances = timeline.map(g => ctx.measureText(g.char).width / 100 + 0.065);
            const total = advances.reduce((sum, v) => sum + v, 0);
            fontPx = Math.min(height * 0.23, height * (snowNight ? 0.108 : 0.136) * lyricsFontScale, width * 0.84 / Math.max(1, total));
            let x = -total * fontPx / 2;
            glyphs = timeline.map((g, i) => {
                const placed = { ...g, x, key: `${currentLineIndex}/${i}` };
                x += advances[i] * fontPx;
                return placed;
            });
            draw();
        };
        const observer = new ResizeObserver(layout);
        observer.observe(canvas);
        document.fonts.addEventListener('loadingdone', layout);
        layout();
        const stop = showText || (!transparent && !frozen) ? currentTime.on('change', draw) : undefined;
        return () => {
            stop?.();
            observer.disconnect();
            document.fonts.removeEventListener('loadingdone', layout);
        };
    }, [currentTime, currentLineIndex, line, next, snowNight, transparent, keywordColors, themeColorMix, showSubtitleTranslation, paperTheme, weight, source, audioPower, audioPowerMax, isDaylight, showText, scale,
        lyricsFontScale, subtitleFontScale, subtitleTheme, hideTranslationSubtitle, subtitleContentMode, songTitle, songArtist, staticMode, backgroundStaticMode]);

    return (
        <VisualizerShell theme={theme} audioPower={audioPower} audioBands={audioBands} sharedProps={props} renderBackground={hidePaper}>
            {snowNight && <MiroSnowNight theme={theme} currentTime={currentTime} frozen={Boolean(staticMode || backgroundStaticMode)} />}
            <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" />
        </VisualizerShell>
    );
};

export default VisualizerMiro;
