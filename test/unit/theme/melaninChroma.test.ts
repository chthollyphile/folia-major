import { expect, it, vi } from 'vitest';
import * as fusion from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import { sanitizeDualTheme } from '@/services/themeSanitizer';
import { asMelaninTheme, canVaryMelaninTheme } from '@/services/localTheme/melaninTheme';
import { createLocalInference } from '@/services/localTheme/inference';
import { applyAiThemeDecorationPreference as display } from '@/utils/aiThemeDecorations';
import { combineThemeSides, coreSwatches, normalizeMelaninChromaPercent, showMelaninPalette } from '@/utils/melaninChroma';
import { compressConfig, decompressConfig } from '@/utils/appearanceCodec';
import { editThemeWordColors } from '@/components/modal/theme-park/themeParkDraft';

// Compare actual generation, reload and the preview against the SDK without screen-space colour transforms.
const lyrics = 'Silver moon over the waves. 晚霞和微风，远处的雪山。';
const title = 'Blue hour';
const primary = '#b56448';
const cases = [
    { song: { lyrics, title }, seed: 0, primary: undefined },
    { song: { lyrics, title }, seed: 821, primary },
    { song: { title, instrumental: true }, seed: 918, primary },
];

it.each(cases)('restores exact reference colours after JSON and settings import with seed $seed', ({ song, seed, primary }) => {
    const direct = fusion.prepare(song);
    const sdk = { prepare: vi.fn(fusion.prepare) };
    const engine = createLocalInference();
    const options = { seed, colors: primary ? [primary] : [] };
    const result = engine.fusion(sdk, { song, seed, primary, chroma: 37, capture: true });
    expect(result.theme).toEqual(direct({ ...options, chroma: 0.37 }).theme);
    const saved = asMelaninTheme({ ...result.theme, extensions: { melanin: result.melanin } });
    const palettes = result.melanin!.palettes!;
    const verify = [...palettes.light!.raw, ...palettes.dark!.raw];
    const restored = sanitizeDualTheme(decompressConfig(compressConfig({ theme: saved })).theme);
    const copy = sanitizeDualTheme(JSON.parse(JSON.stringify(saved)));
    for (const chroma of [0, 50, 100, 0, 37, 73]) {
        const expected = direct(chroma === 50 ? options : { ...options, chroma: chroma / 100 }).theme;
        const preview = engine.fusion(sdk, { song, seed, primary, chroma, verify });
        expect(preview.mismatch).toBeUndefined();
        for (const side of ['light', 'dark'] as const) {
            for (const source of [saved, restored, copy]) {
                const theme = chroma === 73 ? showMelaninPalette(source[side], source.extensions?.melanin, side, chroma, coreSwatches(preview.theme[side])) : source[side];
                const actual = display(theme, true, true, 100, chroma, source, side);
                expect(coreSwatches(actual)).toEqual(coreSwatches(expected[side]));
                expect(actual.backgroundColor).toBe(expected[side].backgroundColor);
                expect(actual.primaryColor).toBe(expected[side].primaryColor);
                expect(actual.secondaryColor).toBe(expected[side].secondaryColor);
                expect(actual.name).toBe(expected[side].name);
            }
        }
    }
    expect(sdk.prepare).toHaveBeenCalledTimes(1);
    expect(engine.fusion(sdk, { song: { lyrics: 'A different song' }, seed, primary, chroma: 73, verify }).mismatch).toBe(true);
});

it('keeps ordinary JSON extension-free and binds each palette by the saved word after removal, reversal and one-sided edits', () => {
    const song = { lyrics, title };
    const input = { song, seed: 438215, primary, capture: true };
    const output = createLocalInference().fusion(fusion, input);
    const theme = asMelaninTheme({ ...output.theme, extensions: { melanin: output.melanin } });
    const ordinary = {
        light: { ...theme.light, provider: 'Gemini', description: 'A simple theme', wordColors: [{ word: 'sun', color: '#cc8822' }] },
        dark: { ...theme.dark, provider: 'Gemini', description: 'A simple theme', wordColors: [{ word: 'night', color: '#88aaff' }] },
    };
    expect(sanitizeDualTheme(JSON.parse(JSON.stringify(ordinary)))).toEqual(ordinary);
    expect(sanitizeDualTheme(decompressConfig(compressConfig({ theme: ordinary })).theme)).toEqual(ordinary);
    const edited = {
        ...theme,
        dark: { ...theme.dark, wordColors: theme.dark.wordColors!.slice(1).reverse() },
        light: { ...theme.light, wordColors: theme.light.wordColors!.slice(0, 2) },
    };
    const reloaded = sanitizeDualTheme(decompressConfig(compressConfig({ theme: edited })).theme);
    expect(Object.keys(reloaded).sort()).toEqual(['dark', 'extensions', 'light']);
    expect(reloaded.extensions?.melanin).toMatchObject({ generated: true, seed: input.seed, primary, titleOnly: false, level: 50 });
    expect(canVaryMelaninTheme(reloaded)).toBe(true);
    for (const side of ['light', 'dark'] as const) {
        const actual = display(reloaded[side], true, true, 100, 100, reloaded, side);
        const expected = fusion.generate({ ...song, colors: [primary], seed: input.seed, chroma: 1 }).theme[side];
        expect(actual.wordColors?.length).toBe(edited[side].wordColors.length);
        for (const entry of actual.wordColors!) {
            expect(entry).toEqual(expected.wordColors.find(item => item.word === entry.word));
        }
    }
    const mixed = combineThemeSides(ordinary, reloaded);
    expect(mixed.light).toEqual(ordinary.light);
    expect(mixed.extensions?.melanin?.palettes?.light).toBeUndefined();
    expect(mixed.extensions?.melanin?.palettes?.dark).toEqual(reloaded.extensions?.melanin?.palettes?.dark);
    expect(canVaryMelaninTheme(mixed)).toBe(false);
});

it('keeps hand edits and strips untrusted recipe fields without inheriting a previous model palette', () => {
    const result = createLocalInference().fusion(fusion, { song: { lyrics }, capture: true });
    const raw = asMelaninTheme({ ...result.theme, extensions: { melanin: result.melanin } });
    const pair = editThemeWordColors(raw, 'dark', { kind: 'update', index: 0, patch: { color: '#1177cc' } });
    const side = { ...pair.dark, accentColor: '#dfaa77' };
    for (const level of [0, 50, 100]) {
        const visible = display(side, true, true, 100, level, pair, 'dark');
        expect(visible.accentColor).toBe('#dfaa77');
        expect(visible.wordColors?.[0].color).toBe('#1177cc');
    }
    const extensions = { melanin: { ...result.melanin, lyrics, positions: [0, 1], palettes: result.melanin!.palettes } };
    expect(sanitizeDualTheme({ ...pair, extensions }).extensions).toEqual(pair.extensions);
    const broken = { ...result.melanin, palettes: { dark: { ...extensions.melanin.palettes?.dark, raw: [lyrics] } } };
    expect(sanitizeDualTheme({ ...pair, extensions: { melanin: broken } }).extensions?.melanin?.palettes).toBeUndefined();
    expect(sanitizeDualTheme({ ...pair, dark: { ...side, provider: 'Gemini' } }).extensions?.melanin?.palettes?.dark).toBeUndefined();
    expect([undefined, NaN, -1, 0, 74.8, 104].map(normalizeMelaninChromaPercent)).toEqual([50, 50, 0, 0, 75, 100]);
});
