import type { Theme } from '../../../types';
import { BUILTIN_FONT_STACKS, resolveThemeFontStack, resolveThemeTranslationFontStack } from '../../../utils/fontStacks';
import type { BitFont } from './types';

// src/components/visualizer/bit/bitFonts.ts
// 比特的四种歌词字体：点阵像素（DotGothic16）、极客等宽（Folia 的等宽栈）、老式 CRT（VT323）、跟随主题。
// 像素字体不打包，和 index.css 里的 Noto Serif SC 一样从 fontsource 的 CDN 镜像取，版本钉死；
// 只在选了用到它的字体时才往 <head> 里挂样式表。DotGothic16 按 unicode-range 分了上百片，浏览器只下屏上用到的字。
// 它是日文字体，简体独有的字（这、们……）没有，落到后面的主题字体上；没网时整句都是主题字体。

const FONTSOURCE = 'https://cdn.jsdmirror.cn/npm/@fontsource';
const SHEETS = {
    dotGothic: `${FONTSOURCE}/dotgothic16@5.3.2/400.css`,
    vt323: `${FONTSOURCE}/vt323@5.3.0/400.css`,
} as const;

const SHEETS_FOR: Record<BitFont, ReadonlyArray<keyof typeof SHEETS>> = {
    pixel: ['dotGothic'],
    retro: ['vt323', 'dotGothic'],
    mono: [],
    theme: [],
};

/** 挂上这种字体要的样式表（每张只挂一次，留着给以后再用）。 */
export const ensureBitFontSheets = (font: BitFont) => {
    if (typeof document === 'undefined') return;
    for (const name of SHEETS_FOR[font]) {
        const href = SHEETS[name];
        if (document.head.querySelector(`link[data-bit-font="${name}"]`)) continue;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.dataset.bitFont = name;
        document.head.append(link);
    }
};

export interface BitFontStacks {
    lyric: string;
    translation: string;
    /**
     * 点阵字体只有 400 一档：要 700 时浏览器拿描边假加粗，点阵糊掉；缺字落到主题字体上的字又是真粗体，
     * 一句里粗细不一。所以用户没设字重时点阵字体各行都用 400，主次靠字号、亮度和辉光分。
     */
    bitmap: boolean;
}

/** 选的字体在这个主题下的歌词、译文字体栈：像素和 CRT 字体缺的字落到主题字体上。 */
export const resolveBitFontStacks = (font: BitFont, theme: Theme, subtitleTheme: Theme): BitFontStacks => {
    const themeLyric = resolveThemeFontStack(theme);
    const themeTranslation = resolveThemeTranslationFontStack(subtitleTheme);
    switch (font) {
        case 'pixel':
            return { lyric: `"DotGothic16", ${themeLyric}`, translation: `"DotGothic16", ${themeTranslation}`, bitmap: true };
        case 'retro':
            return { lyric: `"VT323", "DotGothic16", ${themeLyric}`, translation: `"VT323", "DotGothic16", ${themeTranslation}`, bitmap: true };
        case 'mono':
            return { lyric: BUILTIN_FONT_STACKS.mono, translation: BUILTIN_FONT_STACKS.mono, bitmap: false };
        case 'theme':
            return { lyric: themeLyric, translation: themeTranslation, bitmap: false };
    }
};
