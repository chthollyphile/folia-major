import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import * as fusion from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import * as nano from '../../../public/folia-models/Malvi-Nano-6/malvi6.mjs';
import { createLocalInference } from '@/services/localTheme/inference';
import { asMelaninTheme } from '@/services/localTheme/melaninTheme';
import { applyAiThemeDecorationPreference } from '@/utils/aiThemeDecorations';
import { sanitizeDualTheme } from '@/services/themeSanitizer';
import { extractThemeColorsFromPixels } from '@/utils/colorExtractor';
import { buildWordColorRanges, resolveWordColor } from '@/components/visualizer/wordColoring';

// Pin the unmodified upstream release and compare both integrations against its public APIs.
const lyrics = '🌙 Silver moon,  silver moon!\n晚风卷起蓝色的纸船，晚风又穿过河湾。';
const backgrounds = { light: '#fff7ef', dark: '#101727' } as const;

describe('local theme SDKs', () => {
    it('adjusts visible highlights without truncating either saved palette or changing another provider', () => {
        const { theme } = fusion.generate({ lyrics });
        const pair = asMelaninTheme(theme);
        for (const side of ['light', 'dark'] as const) {
            const original = theme[side].wordColors;
            const visible = applyAiThemeDecorationPreference(pair[side], true, true, 50);
            expect(visible.wordColors).toEqual(original.slice(0, Math.ceil(original.length / 2)));
            expect(applyAiThemeDecorationPreference(pair[side], true, true, 0).wordColors).toEqual([]);
            expect(applyAiThemeDecorationPreference(pair[side], false, true, 100).wordColors).toEqual([]);
            expect(applyAiThemeDecorationPreference(pair[side], true, true, 100).wordColors).toEqual(original);
            expect(applyAiThemeDecorationPreference(theme[side], true, true, 0)).toBe(theme[side]);
        }
    });
    it.each(['Trăng tròn lấp lánh trên bầu trời đêm', 'Прекрасная музыка. Звездное небо. Снежная зима.'])(
        'maps model words back to intact non-ASCII lyric tokens in %s', text => {
            const palettes = [fusion.generate({ lyrics: text }).theme.light.wordColors, nano.analyze(text).wordColors.light];
            for (const palette of palettes) {
                const ranges = buildWordColorRanges(text, palette);
                expect(ranges.length).toBeGreaterThan(0);
                for (const { startOffset, endOffset, color } of ranges) {
                    const word = text.slice(startOffset, endOffset);
                    expect(word.length).toBeGreaterThan(1);
                    expect(resolveWordColor(word, palette, '')).toBe(color);
                    expect(resolveWordColor(word.normalize('NFD'), palette, '')).toBe(color);
                }
            }
        },
    );

    it.each([
        ['Melanin-Fusion-5/foliaTheme.mjs', 338096, 'bad2b8b7ca596a5a0c2f9c291fbb9562f32cdfddc19c8c1cd85badfed881171c'],
        ['Melanin-Fusion-5/weights.mjs', 1423, '81b9a3fe5d04924d35de7bb0880d4eafae682bfb04723b9a117345a57b0ee9a2'],
        ['Melanin-Fusion-5/weights.bin', 3619499, 'b0c54b92bb728dee0f77d2951b11e954c4bb4c0b51fcf61dfd9943fd38e5dec6'],
        ['Malvi-Nano-6/malvi6.mjs', 2494086, '2d3667f608d3d490564124f5a9b5d69dbd39bb9f0a99f654be2ce941cf9117c0'],
    ] as const)('ships the official %s bytes', (file, size, sha256) => {
        const bytes = readFileSync(new URL(`../../../public/folia-models/${file}`, import.meta.url));
        expect(bytes.length).toBe(size);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256);
    });

    it('keeps all eight roles, both names and distinct highlights while reusing text for cover guidance', () => {
        const sdk = { prepare: vi.fn(fusion.prepare) };
        const engine = createLocalInference();
        const song = { lyrics, title: '纸船' };
        const pixels = new Uint8ClampedArray([55, 121, 154, 255, 55, 121, 154, 255, 15, 40, 77, 255]);
        const colors = extractThemeColorsFromPixels(pixels, 5);
        expect(colors).toEqual(fusion.extractThemeColorsFromPixels(pixels, 5));
        const plain = engine.fusion(sdk, { song });
        expect(plain).toEqual(fusion.generate(song));
        expect(plain.guide).toBeNull();
        const guided = engine.fusion(sdk, { song: { ...song }, primary: colors[0] });
        expect(guided).toEqual(fusion.generate({ ...song, colors: [colors[0]] }));
        expect(guided.guide?.power).toBeGreaterThan(0);
        expect(sanitizeDualTheme(guided.theme)).toEqual(guided.theme);
        expect(guided.theme.light.wordColors.length).toBeGreaterThan(0);
        expect(guided.theme.light.wordColors).not.toEqual(guided.theme.dark.wordColors);
        const variant = engine.fusion(sdk, { song, primary: colors[0], seed: 42 });
        expect(variant).toEqual(fusion.generate({ ...song, colors: [colors[0]], seed: 42 }));
        expect(variant.theme).not.toEqual(guided.theme);
        expect(engine.fusion(sdk, { song, primary: colors[0], seed: 0 })).toEqual(guided);
        expect(sdk.prepare).toHaveBeenCalledTimes(1);
        expect(engine.fusion(sdk, { song: { ...song, instrumental: true } }).source).toBe('title');
        expect(sdk.prepare).toHaveBeenCalledTimes(2);
        expect(engine.fusion(sdk, { song: {} }).source).toBe('builtin');
    });

    it('returns full words, phrases and repeated ranges in the original UTF-16 text', () => {
        const sdk = { prepare: vi.fn(nano.prepare) };
        const engine = createLocalInference();
        const answer = engine.nano(sdk, { text: lyrics, ...backgrounds });
        const direct = nano.analyze(lyrics, { lightBackground: backgrounds.light, darkBackground: backgrounds.dark, minContrast: 3.2 });
        expect(answer).toEqual({ wordColors: direct.wordColors, occurrences: direct.occurrences });
        for (const { word, start, end } of answer.occurrences) expect(lyrics.slice(start, end)).toBe(word);
        expect(answer.occurrences.filter(({ word }) => word === '晚风')).toHaveLength(2);
        expect(answer.occurrences.some(({ word }) => word.toLowerCase() === 'silver')).toBe(true);
        engine.nano(sdk, { text: lyrics, light: '#eeeeee', dark: '#222222' });
        expect(sdk.prepare).toHaveBeenCalledTimes(1);
        expect(engine.nano(sdk, { text: '...  !', ...backgrounds }).occurrences).toEqual([]);
        expect(sdk.prepare).toHaveBeenCalledTimes(2);
    });
});
