import { expect, it, vi } from 'vitest';
import * as sdk from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import { asMelaninTheme } from '@/services/localTheme/melaninTheme';
import { createLocalInference } from '@/services/localTheme/inference';
import { MAX_LYRIC_UNITS, packLyricPalette } from '@/services/localTheme/lyricPalette';
import { applyAiThemeDecorationPreference, lyricPaintSettings, restoreLyricPaint } from '@/utils/aiThemeDecorations';
import { bindLyricColors, buildLyricColors, fragmentColors, lyricSwatches, mapLyricOffsets, wordPaint } from '@/components/visualizer/lyricColors';
import { prepareWordColorMatchers, buildWordColorRangesFromMatchers } from '@/components/visualizer/wordColoring';
import { latticeColorPieces, wrapLatticeTokens } from '@/components/app/lattice/lyrics/latticeLyricLayout';
import { buildMonetDisplayTokens } from '@/components/visualizer/monet/monetLyricsModel';
import { miroTiming, swapMiroLine } from '@/components/visualizer/miro/miroTiming';
import { buildMetaphorLayout, buildMetaphorTokens } from '@/components/visualizer/metaphor/metaphorLayout';
import { sanitizeDualTheme } from '@/services/themeSanitizer';
import { compressConfig, decompressConfig } from '@/utils/appearanceCodec';
import { getContrastRatio } from '@/utils/themeColorMath';
import { editThemeWordColors } from '@/components/modal/theme-park/themeParkDraft';
import type { Line } from '@/types';

// Real SDK text, transport, density, editor and style lookup use the same UTF-16 offsets.
const line = (fullText: string, i = 0): Line => ({ fullText, words: [], startTime: i, endTime: i + 1 });
const lines = ['\uFEFF  Silver moon,  silver moon!\r', '', '晚风卷起蓝色的纸船，晚风又穿过河湾。', '🌙 cafe\u0301 محبة שלום 私の月', '晚风穿过城市'].map(line);
const song = { lyrics: lines.map(l => l.fullText).join('\n'), title: '纸船', instrumental: false };
const backgrounds = { light: '#fafafa', dark: '#171625' } as const;
const options = { chroma: 0.5, lightBackground: backgrounds.light, darkBackground: backgrounds.dark, minContrast: 3.2, contextual: true, threshold: 0, limit: 0 };

it('reuses the prepared model through colour, guidance and seed changes; token and lyric changes invalidate it', () => {
    const inference = createLocalInference();
    const model = { prepare: vi.fn(sdk.prepare) };
    const original = inference.fusion(model, { song });
    const actual = inference.lyrics(model, { song, ...backgrounds });
    const direct = sdk.prepare(song);
    expect(actual).toEqual(packLyricPalette(song.lyrics, direct.paintLyrics(options)));
    expect(inference.fusion(model, { song, seed: 31, primary: '#f479ca' })).toEqual(direct({ colors: ['#f479ca'], seed: 31, chroma: 0.5 }));
    inference.lyrics(model, { song, ...backgrounds, dark: '#050505' });
    expect(inference.fusion(model, { song })).toEqual(original);
    expect(model.prepare).toHaveBeenCalledTimes(1);
    const lyrics = 'rainbow';
    inference.lyrics(model, { song: { lyrics }, ...backgrounds });
    inference.lyrics(model, { song: { lyrics, tokens: [{ start: 0, end: 7, word: lyrics }] }, ...backgrounds });
    expect(model.prepare).toHaveBeenCalledTimes(3);
    expect(sdk.prepare({ title: 'Evening' }).paintLyrics(options).spans).toEqual([]);
    expect(sdk.prepare({ ...song, instrumental: true }).paintLyrics(options).spans).toEqual([]);
});

it('fills only the gaps in an AI theme and preserves each side’s exact keyword and manual colours at every density', () => {
    const original = sdk.generate(song).theme;
    const pair = {
        light: { ...original.light, provider: 'Gemini', backgroundColor: backgrounds.light,
            wordColors: [{ word: 'Silver moon', color: '#567abc' }, { word: '晚风', color: '#778899' }] },
        dark: { ...original.dark, provider: 'Gemini', backgroundColor: backgrounds.dark,
            wordColors: [{ word: 'Silver moon', color: '#aabbcc' }, { word: '风', color: '#123456' }] },
    };
    const edited = editThemeWordColors(pair, 'dark', { kind: 'update', index: 1, patch: { color: '#aa1155' } });
    expect(edited.dark.wordColors?.[1].manual).toBe(true);
    const saved = structuredClone(edited);
    const sdkReader = { prepare: vi.fn(sdk.prepare), prepareLyrics: vi.fn(sdk.prepareLyrics) };
    const local = createLocalInference();
    const direct = sdk.prepareLyrics(song);
    for (const side of ['light', 'dark'] as const) {
        const shown = applyAiThemeDecorationPreference(edited[side], true, true, 100, 100, edited, side, true);
        expect(shown).toEqual(edited[side]);
        const { fill } = lyricPaintSettings(shown)!;
        expect(fill).toBeDefined();
        for (const chroma of [0, 50, 100, 0]) {
            const packed = local.lyrics(sdkReader, { song, ...backgrounds, fill, chroma });
            const offsets = mapLyricOffsets(lines, packed)!;
            for (const percent of [0, 10, 25, 50, 100]) {
                const reference = direct.fillLyrics(edited, { highlight: percent / 100, chroma: chroma / 100 });
                const index = buildLyricColors(offsets, shown.wordColors, lyricSwatches(packed, side), percent, side, true);
                for (const [i, start] of packed.starts.entries()) {
                    const span = reference.spans.find(s => s.start === start);
                    const row = song.lyrics.slice(0, start).split('\n').length - 1;
                    const value = index.getColor(row, start - offsets.starts[row]);
                    const source = side === 'light' ? span?.lightSource : span?.darkSource;
                    if (!span || source === 'primary') expect(value).toBeUndefined();
                    else expect(value).toBe(reference.palette[side][span.paletteIndex]);
                    expect(index.getColor(row, packed.ends[i] - 1 - offsets.starts[row])).toBe(value);
                }
            }
        }
        const fallback = buildLyricColors(mapLyricOffsets(lines)!, shown.wordColors, undefined, 0, side, true);
        expect(fallback.getColor(0, 3)).toBe(shown.wordColors?.[0].color);
        expect(lyricPaintSettings(structuredClone(shown))).toBeUndefined();
        expect(lyricPaintSettings(restoreLyricPaint(structuredClone(shown), structuredClone(lyricPaintSettings(shown))))?.fill).toEqual(fill);
        expect(lyricPaintSettings(applyAiThemeDecorationPreference(edited[side], false, true, 100, 50, edited, side, true))).toBeUndefined();
        expect(lyricPaintSettings(applyAiThemeDecorationPreference(edited[side], true, true, 100, 50, edited, side))).toBeUndefined();
        for (const provider of ['Custom', 'Built-in', 'mod:theme']) {
            const other = { ...edited[side], provider };
            expect(lyricPaintSettings(applyAiThemeDecorationPreference(other, true, true, 100, 50, edited, side, true))).toBeUndefined();
        }
    }
    expect(edited).toEqual(saved);
    expect(sdkReader.prepareLyrics).toHaveBeenCalledTimes(1);
    expect(sdkReader.prepare).not.toHaveBeenCalled();
});

it('maps repeated phrases, combining marks, RTL and split animation glyphs without borrowing offsets from other lines', () => {
    const paint = sdk.prepare(song);
    const pair = asMelaninTheme(paint().theme);
    const raw = paint.paintLyrics(options);
    const packed = packLyricPalette(song.lyrics, raw);
    const offsets = mapLyricOffsets(lines, packed)!;
    const index = buildLyricColors(offsets, [], Array.from(packed.indices, i => packed.dark[i]));
    const ranges = index.getRanges(lines[2]);
    expect(index.getRanges(2)).toBe(ranges);
    expect(index.getRanges(1)).toEqual([]);
    expect(index.getColor(0, -1)).toBeUndefined();
    expect(index.getColor(3, 0)).toBeUndefined();
    expect(index.getColor(3, 3)).toBe(index.getColor(3, 7));
    expect(index.getColor(3, 9)).toBeDefined();
    expect(index.getColor(3, 14)).toBeDefined();
    expect(index.getColor(line(lines[2].fullText), 0)).toBeUndefined();
    const words = [{ text: '晚风卷起', startTime: 0, endTime: 1 }, { text: lines[2].fullText.slice(4), startTime: 1, endTime: 2 }];
    const [first, second, next] = fragmentColors(index, lines[2], ['晚', '风', '卷', lines[2].fullText.slice(3)]);
    expect(first).toBeDefined();
    expect(first).toBe(second);
    expect(next).not.toBe(first);
    expect(wordPaint(index, lines[2], words)[0].glyphs).toEqual([first, second, next, next]);
    raw.spans.forEach(span => {
        const prefix = song.lyrics.slice(0, span.start).split('\n');
        const row = prefix.length - 1;
        const offset = prefix[row].length;
        for (let i = 0; i < span.end - span.start; i++) {
            expect(index.getColor(row, offset + i)).toBe(raw.palette.dark[span.paletteIndex]);
        }
    });
    const visible = bindLyricColors(pair.dark, index);
    expect(buildWordColorRangesFromMatchers(lines[2].fullText, prepareWordColorMatchers(visible.wordColors), lines[2])).toBe(ranges);
    expect(prepareWordColorMatchers(visible.wordColors, false)).toEqual([]);
    expect(JSON.stringify(visible)).toBe(JSON.stringify(pair.dark));
});

it('keeps whole phrases and repeat selection monotone and leaves the core song theme untouched', () => {
    const paint = sdk.prepare(song);
    const pair = asMelaninTheme(paint().theme);
    const saved = structuredClone(pair);
    const packed = packLyricPalette(song.lyrics, paint.paintLyrics(options));
    const offsets = mapLyricOffsets(lines, packed)!;
    for (const side of ['light', 'dark'] as const) {
        const swatches = lyricSwatches(packed, side);
        let previous = new Set<number>();
        for (let percent = 0; percent <= 100; percent++) {
            const colors = buildLyricColors(offsets, [], swatches, percent);
            const selected = new Set<number>();
            lines.forEach((l, row) => {
                for (let i = 0; i < l.fullText.length; i++) if (colors.getColor(row, i)) selected.add(offsets.starts[row] + i);
            });
            if (!percent) expect(selected.size).toBe(0);
            for (const n of previous) expect(selected.has(n)).toBe(true);
            for (const i of packed.starts.keys()) expect(selected.has(packed.starts[i])).toBe(selected.has(packed.ends[i] - 1));
            expect(selected.has(offsets.starts[2])).toBe(selected.has(offsets.starts[4]));
            previous = selected;
        }
        expect(previous.size).toBeGreaterThan(40);
        swatches.forEach((value, i) => {
            const before = getContrastRatio(packed[side][packed.indices[i]], backgrounds[side]);
            expect(getContrastRatio(value, backgrounds[side])).toBeGreaterThanOrEqual(Math.min(3.2, before));
        });
    }
    expect(pair).toEqual(saved);
});

it('saves only explicit overrides and core words; density zero retains edits and the master switch suppresses them', () => {
    const paint = sdk.prepare(song);
    const pair = asMelaninTheme(paint().theme);
    const edited = editThemeWordColors(pair, 'dark', { kind: 'update', index: 0, patch: { word: '晚风', color: '#deadbe' } });
    const restored = sanitizeDualTheme(decompressConfig(compressConfig({ theme: edited })).theme);
    const shown = applyAiThemeDecorationPreference(restored.dark, true, true, 0, 100, restored, 'dark');
    expect(shown.wordColors).toEqual([{ word: '晚风', color: '#deadbe', manual: true }]);
    expect(lyricPaintSettings(shown)?.percent).toBe(0);
    const packed = packLyricPalette(song.lyrics, paint.paintLyrics(options));
    const positions = mapLyricOffsets(lines, packed)!;
    for (const percent of [0, 100]) {
        const colors = buildLyricColors(positions, shown.wordColors, lyricSwatches(packed, 'dark'), percent);
        expect(colors.getColor(2, 0)).toBe('#deadbe');
    }
    const off = applyAiThemeDecorationPreference(restored.dark, false, true, 100, 50, restored, 'dark');
    expect(off.wordColors).toEqual([]);
    expect(lyricPaintSettings(off)).toBeUndefined();
    expect(lyricPaintSettings(structuredClone(shown))).toBeUndefined();
    expect(restored.dark.wordColors).toHaveLength(pair.dark.wordColors!.length);
});

it('keeps an explicit Malvi phrase on a generated theme without matching either word on its own', () => {
    const source = asMelaninTheme(sdk.generate(song).theme);
    const words = [{ word: 'Silver moon', color: '#eeaa66' }];
    const edited = sanitizeDualTheme(asMelaninTheme(source, { light: words, dark: words }));
    const text = 'Moon alone. Silver  moon. Silver again.';
    const p = packLyricPalette(text, sdk.prepare({ lyrics: text }).paintLyrics(options));
    const map = buildLyricColors(mapLyricOffsets([line(text)], p)!, edited.dark.wordColors,
        Array.from(p.indices, i => p.dark[i]), 100, 'dark', edited.extensions?.melanin?.selection?.dark === 'overlay');
    expect(map.getColor(0, 0)).not.toBe('#eeaa66');
    expect(map.getColor(0, 12)).toBe('#eeaa66');
    expect(map.getColor(0, 20)).toBe('#eeaa66');
    expect(map.getColor(0, 26)).not.toBe('#eeaa66');
});

it('aligns words across omitted punctuation and does not guess a repeated word in a partial stream', () => {
    const row = line('Hello, world');
    const colors = buildLyricColors(mapLyricOffsets([row])!, [{ word: 'world', color: '#ff9900' }]);
    expect(fragmentColors(colors, row, ['Hello', 'world'])).toEqual([undefined, '#ff9900']);
    const repeated = line('sea and sea');
    const index = { getRanges: () => [], getColor: () => '#deadbe' };
    expect(fragmentColors(index, repeated, ['sea'])).toEqual([undefined]);
});

it('always applies explicit word edits over a longer phrase, including before the worker responds', () => {
    const row = line('晚风');
    const entries = [{ word: '晚风', color: '#8181af' }, { word: '风', color: '#ef7777', manual: true as const }];
    const packed = packLyricPalette(row.fullText, sdk.prepare({ lyrics: row.fullText }).paintLyrics(options));
    for (const paint of [undefined, packed]) {
        const colors = buildLyricColors(mapLyricOffsets([row], paint)!, entries, undefined, 100, 'dark', true);
        expect(colors.getColor(0, 0)).toBe('#8181af');
        expect(colors.getColor(0, 1)).toBe('#ef7777');
    }
});

it('keeps Malvi phrases intact when rebuilding harmony ranges from a bound lead theme', () => {
    const words = [{ word: 'silver moon', color: '#9988aa' }];
    const pair = asMelaninTheme(sdk.generate(song).theme, { light: words, dark: words });
    const view = applyAiThemeDecorationPreference(pair.dark, true, true, 100, 50, pair, 'dark');
    const lead = buildLyricColors(mapLyricOffsets([line('silver moon')])!, view.wordColors);
    const bound = bindLyricColors(view, lead);
    const harmony = buildLyricColors(mapLyricOffsets([line('silver lining, silver moon')])!, bound.wordColors);
    expect(harmony.getColor(0, 0)).toBeUndefined();
    expect(harmony.getColor(0, 15)).toBe('#9988aa');
});

it('preserves complete Malvi phrases on an unrelated palette', () => {
    const words = [{ word: 'silver moon', color: '#9988aa' }];
    const other = asMelaninTheme(sdk.generate(song).theme, { light: words, dark: words });
    const row = line('silver lining and silver moon');
    const index = buildLyricColors(mapLyricOffsets([row])!, other.dark.wordColors, undefined, 100, 'dark', !!other.extensions?.melanin?.selection?.dark);
    expect(index.getColor(0, 0)).toBeUndefined();
    expect(index.getColor(0, 18)).toBe('#9988aa');
});

it('rebuilds desktop OBS metadata after JSON transport without enhancing twice', () => {
    const pair = asMelaninTheme(sdk.generate(song).theme);
    const shown = applyAiThemeDecorationPreference(pair.light, true, true, 75, 50, pair, 'light');
    const copy = structuredClone(shown);
    const prefs = lyricPaintSettings(shown);
    expect(Object.keys(prefs!).sort()).toEqual(['chroma', 'dark', 'light', 'percent', 'side']);
    const restored = restoreLyricPaint(copy, structuredClone(prefs));
    expect(restored).toEqual(shown);
    expect(lyricPaintSettings(restored)).toEqual(prefs);
});

it('matches translated Miro text independently from the lead positions', () => {
    const row = { ...line('月'), translation: 'moon' };
    const original = { ...sdk.generate(song).theme.dark, wordColors: [{ word: 'moon', color: '#123456' }] };
    const bound = bindLyricColors(original, buildLyricColors(mapLyricOffsets([row])!, original.wordColors));
    expect(miroTiming(swapMiroLine(row), 3, bound.wordColors).map(g => g.color)).toEqual(Array(4).fill('#123456'));
});

it('keeps a manual subphrase distinct without changing Metaphor geometry', () => {
    const row = { ...line('晚风'), wordSegments: ['晚风'] };
    const tokens = buildMetaphorTokens(row);
    expect(tokens).toHaveLength(1);
    const common = { tokens, composition: 'column' as const, measure: () => 1, rng: () => 0.5 };
    const plain = buildMetaphorLayout(common);
    const annotated = { ...common, glyphTints: [['#aa1111', '#1111aa']] };
    const colored = buildMetaphorLayout(annotated);
    expect(colored.words).toEqual(plain.words);
    expect(colored.glyphs.map(g => g.tint)).toEqual(['#aa1111', '#1111aa']);
});

it('paints Lattice subphrases without changing line width, sweep offset or RTL positioning', () => {
    const row = line('晚风');
    const token = { ...buildMonetDisplayTokens(row)[0], text: row.fullText, startOffset: 0, endOffset: 2, timed: true };
    for (const rtl of [true, false]) {
        const [piece] = wrapLatticeTokens([token], 100, 'sans', 12, text => ({ width: text.length * 10, height: 12 }), false, rtl);
        const painted = latticeColorPieces(piece, i => i === 1 ? '#cc5555' : undefined);
        expect(painted.map(p => p.color)).toEqual([undefined, '#cc5555']);
        expect(painted.map(p => p.tokenOffset)).toEqual([0, 10]);
        expect(painted.map(p => p.x)).toEqual(rtl ? [90, 80] : [0, 10]);
        expect(painted[0].width + painted[1].width).toEqual(piece.width);
    }
});

it('rejects malformed, cross-line and oversized inputs before allocating a position map', () => {
    expect(mapLyricOffsets([line('a'.repeat(MAX_LYRIC_UNITS + 1))])).toBeUndefined();
    const palette = { light: ['#111111'], dark: ['#ffffff'] };
    for (const end of [2, 0, 0xffffffff, NaN]) {
        expect(() => packLyricPalette('a\nb', { schemaVersion: 1, palette,
            spans: [{ start: 0, end, paletteIndex: 0, importance: 1, kind: 'word' }] })).toThrow();
    }
});
