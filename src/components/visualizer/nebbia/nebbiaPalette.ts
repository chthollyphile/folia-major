import type { Theme } from '../../../types';
import { parseColorChannels } from '../../../utils/colorMix';
import type { NebbiaBehind } from './types';

// src/components/visualizer/nebbia/nebbiaPalette.ts
// 主题 → 窗外街景配色：天色两档（默认压成夜里的深色；浅色主题的白天，细雨都市用阴天的灰、风雪街道用亮的天光），
// 三个灯光色（强调色打头，是聚光灯和霓虹的颜色；另外两个取主题里够鲜艳的颜色，不够就把强调色转色相补上）。都是 0..1 的 RGB。

type Rgb = [number, number, number];
export interface NebbiaPalette { sky0: Rgb; sky1: Rgb; la: Rgb; lb: Rgb; lc: Rgb }

const rgbOf = (color: string | undefined, fallback: Rgb): Rgb => {
    const c = color ? parseColorChannels(color) : null;
    return c ? [c.r / 255, c.g / 255, c.b / 255] : fallback;
};

const toHsl = ([r, g, b]: Rgb): Rgb => {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (d === 0) return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h / 6, s, l];
};
const fromHsl = ([h, s, l]: Rgb): Rgb => {
    const k = (n: number) => (n + h * 12) % 12, a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)];
};

// 灯要亮、要有颜色：饱和度和亮度都抬到夜景里看得见的范围
const asLight = (rgb: Rgb): Rgb => {
    const [h, s, l] = toHsl(rgb);
    return fromHsl([h, Math.max(0.55, s), Math.min(0.78, Math.max(0.6, l))]);
};
const asSky = (rgb: Rgb, lightness: number): Rgb => {
    const [h, s] = toHsl(rgb);
    return fromHsl([h, Math.min(0.55, s), lightness]);
};

/** 白天的街景画成什么样：none 是夜景，rain 是细雨都市的阴天，snow 是风雪街道的白天雪景。 */
export type NebbiaDayMode = 'none' | 'rain' | 'snow';

/** 窗外和主题 → 白天画哪一套：浅色主题下雨夜街景是白天的细雨都市、风雪街道是白天雪景；水族箱和共用背景不换。 */
export const nebbiaDayMode = (behind: NebbiaBehind, daylight: boolean): NebbiaDayMode => (
    !daylight ? 'none' : behind === 'snowNight' ? 'snow' : behind === 'night' ? 'rain' : 'none'
);

/** 细雨都市白天的天色：阴天的冷灰，上部暗、靠近地平线稍亮。刻意不跟主题色走（按背景色相提亮会发紫或发青，天空颜色很怪）。 */
const RAIN_DAY_SKY: [Rgb, Rgb] = [[0.30, 0.33, 0.37], [0.54, 0.56, 0.59]];

/** day：浅色主题下的白天街景。细雨都市用阴天的灰天空，风雪街道用亮的天光。 */
export const resolveNebbiaPalette = (theme: Theme, day: NebbiaDayMode = 'none'): NebbiaPalette => {
    const accent = rgbOf(theme.accentColor, [1, 0.81, 0.54]);
    const bg = rgbOf(theme.backgroundColor, [0.04, 0.06, 0.09]);
    const vivid = [theme.secondaryColor, theme.primaryColor, ...(theme.wordColors ?? []).map(w => w.color)]
        .map(c => rgbOf(c, [0, 0, 0]))
        .filter(c => toHsl(c)[1] > 0.3 && toHsl(c)[2] > 0.25 && toHsl(c)[2] < 0.9);
    const [ah, as, al] = toHsl(accent);
    const lb = vivid[0] ?? fromHsl([(ah + 0.55) % 1, as, al]);
    const lc = vivid[1] ?? fromHsl([(ah + 0.9) % 1, as, al]);
    return {
        sky0: day === 'rain' ? RAIN_DAY_SKY[0] : asSky(bg, day === 'snow' ? 0.62 : 0.05),
        sky1: day === 'rain' ? RAIN_DAY_SKY[1] : asSky(bg.map((v, i) => v * 0.7 + accent[i] * 0.3) as Rgb, day === 'snow' ? 0.8 : 0.14),
        la: asLight(accent),
        lb: asLight(lb),
        lc: asLight(lc),
    };
};
