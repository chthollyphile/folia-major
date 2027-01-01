// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { act, createElement, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { useScenePalette } from '@/components/visualizer/useScenePalette';
import { FALLBACK_AI_DUAL_THEME } from '@/services/themeSanitizer';
import { attachCadenzaHandwriting } from '@/components/visualizer/cadenza/cadenzaHandwriting';
import { createOverlayWordNodes, writeOverlayWord } from '@/components/visualizer/cadenza/cadenzaOverlayNodes';
import { buildLyricColors, mapLyricOffsets } from '@/components/visualizer/lyricColors';

// Colour changes must not disturb the lyric timeline or reconstruct the entire line.
it('paints the Cadenza body by glyph without replacing its nodes during a sweep', () => {
    const nodes = createOverlayWordNodes();
    const frame = {
        text: '晚风卷起', color: '#ffffff', opacity: '1', filter: 'none',
        outerTransform: '', innerTransform: '', font: '', willChange: '',
        glyphs: ['晚', '风', '卷', '起'], glyphColors: ['#111111', '#111111', '#cccccc', '#cccccc'],
        primary: '#fffffe', mix: 1,
    };
    writeOverlayWord(nodes, frame);
    expect(nodes.body.textContent).toBe(frame.text);
    expect(nodes.body.children).toHaveLength(4);
    const first = nodes.body.firstElementChild;
    expect((first as HTMLElement).style.color).not.toBe((nodes.body.lastElementChild as HTMLElement).style.color);
    writeOverlayWord(nodes, { ...frame, mix: 0.4 });
    expect(nodes.body.firstElementChild).toBe(first);
    writeOverlayWord(nodes, { ...frame, glyphColors: undefined });
    expect(nodes.body.children).toHaveLength(0);
});

it('applies independent colours to the existing handwriting spans without replacing them', () => {
    const nodes = createOverlayWordNodes();
    const glyphs = ['晚', '风'];
    attachCadenzaHandwriting(nodes, glyphs, '晚风');
    const first = nodes.body.firstElementChild;
    const frame = {
        text: '晚风', color: '#ffffff', opacity: '1', filter: 'none',
        outerTransform: '', innerTransform: '', font: '', willChange: '',
        glyphs, glyphColors: ['#111111', '#cccccc'], primary: '#fffffe', mix: 1,
    };
    writeOverlayWord(nodes, frame);
    expect(nodes.body.firstElementChild).toBe(first);
    expect(nodes.hw?.wraps[0]?.style.color).not.toBe(nodes.hw?.wraps[1]?.style.color);
    writeOverlayWord(nodes, { ...frame, glyphColors: undefined });
    expect(nodes.hw?.wraps[0]?.style.color).toBe('');
});

it('coalesces a continuous palette drag and immediately discards stale colours when the song changes', async () => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement('div'));
    const base = { ...FALLBACK_AI_DUAL_THEME.dark, provider: 'Melanin' };
    let shown = '';
    const View = ({ program, accent }: { program: object; accent: string }) => {
        const theme = useMemo(() => ({ ...base, accentColor: accent }), [accent]);
        shown = useScenePalette(theme, program).accentColor;
        return null;
    };
    const program = {};
    const render = (accent: string, input = program) => act(async () => {
        root.render(createElement(View, { program: input, accent }));
    });
    try {
        await render('#110011');
        await render('#220022');
        await render('#330033');
        expect(shown).toBe('#110011');
        await act(async () => { vi.advanceTimersByTime(150); });
        expect(shown).toBe('#330033');
        await render('#440044');
        await render('#550055', {});
        expect(shown).toBe('#550055');
    } finally {
        await act(async () => { root.unmount(); });
        vi.useRealTimers();
    }
});

it('handles long repeated manual keywords within the input limit', () => {
    const lines = [{ fullText: '雨'.repeat(50000), startTime: 0, endTime: 10, words: [] }];
    const index = buildLyricColors(mapLyricOffsets(lines)!, [{ word: '雨', color: '#3388aa', manual: true }]);
    expect(index.getColor(0, 49999)).toBe('#3388aa');
    expect(index.getRanges(0)).toHaveLength(1);
});
