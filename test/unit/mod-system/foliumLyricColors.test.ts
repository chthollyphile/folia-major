// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { buildLyricColors, lyricSwatches, mapLyricOffsets, type LyricColors } from '@/components/visualizer/lyricColors';
import { packLyricPalette } from '@/services/localTheme/lyricPalette';
import { useFoliumLyricColors, useFoliumStageContext, type FoliumStageInputs } from '@/mods/folium/registries/stageContext';
import { toFoliumTheme } from '@/mods/folium/dto';
import type { Line } from '@/types';

// The host's current background can differ from the lyric theme during a handoff.
it('computes direct preview and export colors and respects the renderer map during a handoff', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const lines = [{ fullText: '月', startTime: 0, endTime: 1, words: [] }];
    const theme = toFoliumTheme(null, false);
    const held = { ...theme, wordColors: [{ word: '月', color: '#abcdef' }] };
    const root = createRoot(document.createElement('div'));
    let colors: LyricColors | undefined;
    const Probe = ({ source }: { source: Parameters<typeof useFoliumLyricColors>[0] }) => {
        colors = useFoliumLyricColors(source);
        return null;
    };
    const render = (source: Parameters<typeof useFoliumLyricColors>[0]) =>
        act(() => root.render(React.createElement(Probe, { source })));
    try {
        render({ lines, theme: held });
        const outgoing = colors;
        expect(outgoing?.getColor(0, 0)).toBe('#abcdef');
        render({ lines, theme, lyricColors: outgoing });
        expect(colors).toBe(outgoing);
        render({ lines, theme: held, lyricColors: undefined });
        expect(colors).toBeUndefined();
        render({ lines, theme });
        expect(colors).toBeUndefined();
    } finally {
        act(() => root.unmount());
        vi.unstubAllGlobals();
    }
});

// A paused mount must see the worker result without losing its original line snapshot.
it('projects keywords and full-song paint through one live stage service', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const text = '🌙月';
    const lines: Line[] = [0, 1].map(startTime => ({
        fullText: text, startTime, endTime: startTime + 1,
        words: [{ text, startTime, endTime: startTime + 1 }],
    }));
    const palette = ['#112233', '#abcdef'];
    const paint = packLyricPalette(text + '\n' + text, {
        schemaVersion: 1, palette: { light: palette, dark: palette },
        spans: [
            { start: 0, end: 2, paletteIndex: 0, kind: 'word', importance: 1 },
            { start: 2, end: 3, paletteIndex: 1, kind: 'word', importance: 1 },
            { start: 4, end: 7, paletteIndex: 1, kind: 'word', importance: 1 },
        ],
    });
    const full = buildLyricColors(mapLyricOffsets(lines, paint)!, [], lyricSwatches(paint, 'dark'));
    const keywords = buildLyricColors(mapLyricOffsets(lines)!, [{ word: '月', color: '#fedcba', manual: true }]);
    const inputs: FoliumStageInputs = {
        lines, currentTime: motionValue(0), duration: 2, currentLineIndex: 0, paused: true,
        theme: toFoliumTheme(null, false), isDaylight: false, songTitle: null, songAlbum: null, songArtist: null,
        staticMode: false, seed: null, isPreview: false, coverUrl: null, display: {},
        surface: { transparent: false, hostBackground: true }, settings: null,
    };
    let ctx!: ReturnType<typeof useFoliumStageContext>;
    const Probe = (props: FoliumStageInputs) => {
        ctx = useFoliumStageContext(props);
        return null;
    };
    const root = createRoot(document.createElement('div'));
    const render = (lyricColors?: LyricColors, rows = lines) =>
        act(() => root.render(React.createElement(Probe, { ...inputs, lines: rows, lyricColors })));
    try {
        render(keywords);
        const original = ctx;
        const colors = ctx.lyricColors;
        const changed = vi.fn();
        const stop = ctx.subscribe(changed);
        const before = colors.getRanges(0);
        expect(before).toEqual([{ startOffset: 2, endOffset: 3, color: '#fedcba' }]);
        expect(colors.getRanges(0)).toBe(before);
        render(full);
        expect(ctx).toBe(original);
        expect(changed).toHaveBeenCalledTimes(1);
        expect(colors.getColor(0, 1)).toBe(palette[0]);
        expect(colors.getColor(1, 1)).toBe(palette[1]);
        expect(colors.getColor(1, 3)).toBeUndefined();
        expect(colors.getRanges(0)[1]).toEqual({ startOffset: 2, endOffset: 3, color: palette[1] });
        expect(before[0].color).toBe('#fedcba');
        expect(colors.getFragmentColors(0, ['🌙', '月'])).toEqual(palette);
        const words = colors.getWordPaint(0);
        expect(words).toEqual([{ color: palette[0], glyphs: palette }]);
        expect(colors.getWordPaint(0)).toBe(words);
        for (const value of [colors, before, before[0], words, words[0], words[0].glyphs]) expect(Object.isFrozen(value)).toBe(true);
        expect(colors.getRanges(-1)).toEqual([]);
        render();
        expect(colors.getRanges(0)).toEqual([]);
        expect(colors.getWordPaint(0)).toEqual([]);
        expect(colors.getFragmentColors(0, [text])).toEqual([undefined]);
        stop();
        render(full, [...lines]);
        expect(ctx).not.toBe(original);
        expect(colors.getColor(0, 0)).toBeUndefined();
        expect(ctx.lyricColors.getColor(0, 0)).toBe(palette[0]);
    } finally {
        act(() => root.unmount());
        vi.unstubAllGlobals();
    }
});
