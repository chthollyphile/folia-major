import { describe, expect, it } from 'vitest';
import { normalizeFontFamilyStack, themeFontArrived, normalizeFontWeight, resolveThemeFontStack, resolveThemeFontWeight, resolveThemeTranslationFontStack } from '@/utils/fontStacks';
import type { Theme } from '@/types';

describe('fontStacks', () => {
    it('normalizes adjustable weights and preserves visualizer fallbacks', () => {
        expect(normalizeFontWeight(654)).toBe(650);
        expect(normalizeFontWeight(20)).toBe(100);
        expect(normalizeFontWeight(950)).toBe(900);
        expect(normalizeFontWeight(Number.NaN)).toBeNull();
        expect(resolveThemeFontWeight({}, 780)).toBe(780);
        expect(resolveThemeFontWeight({ fontWeight: 530 }, 780)).toBe(530);
    });

    it('returns the built-in stack when no custom font is provided', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily'> = {
            fontStyle: 'serif',
        };

        const stack = resolveThemeFontStack(theme);

        expect(stack.startsWith('"獅尾四季春加糖SC"')).toBe(true);
        expect(stack).toContain('"Iowan Old Style"');
        expect(stack).toContain('serif');
    });

    it('prepends the selected custom font family before the built-in fallback stack', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily'> = {
            fontStyle: 'sans',
            fontFamily: 'FZKai-Z03',
        };

        const stack = resolveThemeFontStack(theme);

        expect(stack.startsWith('"FZKai-Z03",')).toBe(true);
        expect(stack).toContain('"Inter"');
        expect(stack).toContain('sans-serif');
    });

    it('escapes quotes in custom font family names', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily'> = {
            fontStyle: 'mono',
            fontFamily: 'My "Quoted" Font',
        };

        const stack = resolveThemeFontStack(theme);

        expect(stack).toContain('"My \\"Quoted\\" Font"');
        expect(stack).toContain('monospace');
    });

    it('falls back to built-in stacks when custom font family is blank', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily'> = {
            fontStyle: 'sans',
            fontFamily: '   ',
        };

        const stack = resolveThemeFontStack(theme);

        expect(stack.startsWith('"Inter"')).toBe(true);
    });

    it('lets translation text try the custom font before using the translation-specific fallback stack', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily'> = {
            fontStyle: 'serif',
            fontFamily: 'SF Pro Display',
        };

        const stack = resolveThemeTranslationFontStack(theme);

        expect(stack.startsWith('"SF Pro Display",')).toBe(true);
        expect(stack).toContain('"Folia Noto Serif SC"');
        expect(stack).toContain('Georgia');
        expect(stack).toContain('"Times New Roman"');
        expect(stack).toContain('"Noto Serif CJK SC"');
        expect(stack).toContain('"SimSun"');
        expect(stack).toContain('"Yu Mincho"');
        expect(stack).toContain('"MS PMincho"');
    });

    it('keeps the current mono translation fallback order before Japanese mono fonts', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily'> = {
            fontStyle: 'mono',
        };

        const stack = resolveThemeTranslationFontStack(theme);

        expect(stack).toContain('"Sarasa Mono SC"');
        expect(stack).toContain('"Noto Sans Mono CJK SC"');
        expect(stack).toContain('"DengXian"');
        expect(stack).toContain('"SimHei"');
        expect(stack).toContain('"Microsoft YaHei UI"');
        expect(stack).toContain('"Microsoft YaHei"');
        expect(stack).toContain('"MS Gothic"');
        expect(stack.indexOf('"SimHei"')).toBeLessThan(stack.indexOf('"DengXian"'));
        expect(stack.indexOf('"Microsoft YaHei"')).toBeLessThan(stack.indexOf('"MS Gothic"'));
    });

    it('normalizes fallback font families while preserving user order', () => {
        expect(normalizeFontFamilyStack([
            ' Songti SC ',
            '"Songti SC"',
            'SimSun',
            '',
            'serif',
        ])).toEqual(['Songti SC', 'SimSun', 'serif']);
    });

    it('appends ordered fallback families after the primary custom font', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamily' | 'fontFamilyStack'> = {
            fontStyle: 'serif',
            fontFamily: 'FZKai-Z03',
            fontFamilyStack: ['Songti SC', 'SimSun', 'serif'],
        };

        const stack = resolveThemeFontStack(theme);

        expect(stack.startsWith('"FZKai-Z03", "Songti SC", "SimSun", serif,')).toBe(true);
        expect(stack).toContain('"Noto Serif CJK SC"');
    });

    it('does not quote CSS generic fallback families', () => {
        const theme: Pick<Theme, 'fontStyle' | 'fontFamilyStack'> = {
            fontStyle: 'sans',
            fontFamilyStack: ['system-ui', 'sans-serif'],
        };

        const stack = resolveThemeFontStack(theme);

        expect(stack.startsWith('system-ui, sans-serif,')).toBe(true);
    });

    it('redraws theme text when its font becomes usable or a load event brings one of its families', () => {
        const stack = resolveThemeFontStack({ fontStyle: 'sans', fontFamily: 'FoliaUploadedLyricsFont_1_My-Font' });
        const loaded = (...families: string[]) => Object.assign(new Event('loadingdone'), { fontfaces: families.map(family => ({ family })) });

        // the font was waiting and is usable now
        expect(themeFontArrived(true, false, new Event('loadingdone'), stack)).toBe(true);
        // check() said "usable" from the start (an unregistered family falls back), then the family itself arrived
        expect(themeFontArrived(true, true, loaded('FoliaUploadedLyricsFont_1_My-Font'), stack)).toBe(true);
        // FontFace.family can come back quoted, and family names match without regard to case
        expect(themeFontArrived(true, true, loaded('"foliauploadedlyricsfont_1_my-font"'), stack)).toBe(true);
        // some other font finished loading: nothing of ours changed
        expect(themeFontArrived(true, true, loaded('Some Other Font'), stack)).toBe(false);
        expect(themeFontArrived(true, true, new Event('loadingdone'), stack)).toBe(false);
        expect(themeFontArrived(true, true, undefined, stack)).toBe(false);
        // still not usable: drawing again would use the fallback again
        expect(themeFontArrived(false, false, loaded('FoliaUploadedLyricsFont_1_My-Font'), stack)).toBe(false);
    });

    it('lets subtitle translations use their own fallback stack', () => {
        const subtitleTheme: Pick<Theme, 'fontStyle' | 'fontFamily' | 'fontFamilyStack'> = {
            fontStyle: 'sans',
            fontFamily: 'Microsoft YaHei',
            fontFamilyStack: ['PingFang SC', 'sans-serif'],
        };

        const stack = resolveThemeTranslationFontStack(subtitleTheme);

        expect(stack.startsWith('"Microsoft YaHei", "PingFang SC", sans-serif,')).toBe(true);
        expect(stack).toContain('"Segoe UI"');
    });
});
