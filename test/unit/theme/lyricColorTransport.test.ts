import { createRequire } from 'node:module';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import * as sdk from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import { prepareLyricColors, useLyricColors } from '@/components/visualizer/useLyricColors';
import { createLocalInference } from '@/services/localTheme/inference';
import { paintLocalLyrics } from '@/services/localTheme/modelClient';
import { asMelaninTheme } from '@/services/localTheme/melaninTheme';
import { applyAiThemeDecorationPreference, lyricPaintSettings, restoreLyricPaint } from '@/utils/aiThemeDecorations';
import { compressConfig } from '@/utils/appearanceCodec';
import { buildObsAppearanceFromShortcode } from '@/utils/obsWebAppearance';
import type { Theme } from '@/types';

// Load the SDK under Node so its sibling weights resolve on disk. Only the React probe needs a DOM.
const { JSDOM } = createRequire(import.meta.url)('jsdom');
vi.mock('@/services/localTheme/modelClient', () => ({ paintLocalLyrics: vi.fn() }));

const song = { title: '纸船', lyrics: '晚风卷起蓝色的纸船，晚风又穿过河湾。\n星光洒落在银色的海面。', instrumental: false };
const rows = () => song.lyrics.split('\n').map((fullText, i) => ({ fullText, words: [], startTime: i, endTime: i + 1 }));
const pair = asMelaninTheme(sdk.generate(song).theme);
const ranges = (colors: ReturnType<typeof useLyricColors>) => rows().map((_, i) => colors?.getRanges(i));

it.each(['light', 'dark', 'fill'] as const)('matches playback in export and both OBS transports (%s)', async mode => {
    const { window } = new JSDOM();
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const side = mode === 'light' ? 'light' : 'dark';
    const ai = mode === 'fill';
    const edited = (theme: Theme) => ({ ...theme, provider: 'AI', wordColors: [{ word: '晚风', color: '#123456', manual: true as const }] });
    const theme = ai ? { light: edited(pair.light), dark: edited(pair.dark) } : pair;
    const inference = createLocalInference();
    vi.mocked(paintLocalLyrics).mockImplementation(async input => inference.lyrics(sdk, input));
    const root = createRoot(document.createElement('div'));
    let visible: ReturnType<typeof useLyricColors>;
    const View = (props: { theme: Theme; lines: ReturnType<typeof rows> }) => {
        visible = useLyricColors({ ...props, songTitle: song.title });
        return null;
    };
    const show = async (theme: Theme) => {
        await act(async () => { root.render(createElement(View, { theme, lines: rows() })); });
        return ranges(visible);
    };
    try {
        for (const [percent, chroma] of [[100, 37], [40, 85]]) {
            const shown = applyAiThemeDecorationPreference(theme[side], true, true, percent, chroma, theme, side, ai);
            const expected = await show(shown);
            expect(expected.flat().filter(Boolean).length).toBeGreaterThan(0);
            const snapshot = JSON.parse(JSON.stringify({ theme: shown, lyricPaint: lyricPaintSettings(shown) }));
            const restored = restoreLyricPaint(snapshot.theme, snapshot.lyricPaint);
            const exported = await prepareLyricColors({ theme: restored, lines: rows(), songTitle: song.title });
            expect(ranges(exported)).toEqual(expected);
            expect(await show(restored)).toEqual(expected);
            const cfg = compressConfig({ theme, melaninHighlightPercent: percent, melaninChromaPercent: chroma, obsAiSlot: ai });
            const web = buildObsAppearanceFromShortcode(cfg, { isDaylight: side === 'light', transparent: true });
            expect(await show(web.theme!)).toEqual(expected);
        }
    } finally {
        act(() => root.unmount());
        window.close();
        vi.unstubAllGlobals();
    }
});

it('waits for the palette before capture and falls back to keywords on worker failure', async () => {
    const theme = restoreLyricPaint({ ...pair.dark, wordColors: [{ word: '晚风', color: '#abcdef' }] }, {
        light: '#ffffff', dark: '#000000', percent: 100, chroma: 50, side: 'dark',
    });
    let fail!: (error: Error) => void;
    vi.mocked(paintLocalLyrics).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const ready = vi.fn();
    const result = prepareLyricColors({ theme, lines: rows(), songTitle: song.title }).then(colors => {
        ready();
        return colors;
    });
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    fail(new Error('unavailable'));
    expect((await result)?.getColor(0, 0)).toBe('#abcdef');
});
