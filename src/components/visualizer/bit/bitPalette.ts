import type { BitPhosphor } from './types';

// src/components/visualizer/bit/bitPalette.ts
// 比特的四种磷光色（原型的四组，数值照搬）：薄荷绿、琥珀老终端、突破红、冰青。不跟主题色走：
// 天空、楼体、地面的暗部都是按每一组单独配的，换成任意主题色时暗部会发灰。

export interface BitPalette {
    /** CSS 强调色（终端文字、边框、精灵描边）。 */
    accent: string;
    /** CSS 高光色（正在解码的字、像素精灵的眼睛和冰刀）。 */
    core: string;
    /** 终端里的弱线条、弱底色、字的近光晕和远光晕。 */
    dim: string;
    soft: string;
    glow: string;
    glowWide: string;
    /** 终端屏底遮罩的颜色（0–255，逗号分隔，拼 rgba 用）。 */
    screenRgb: string;
    /** 0–255 的强调色分量，2D 画布拼 rgba 用。 */
    rgb: [number, number, number];
    /** 以下是线性空间的 GL 颜色。 */
    glAccent: [number, number, number];
    glHot: [number, number, number];
    glSkyTop: [number, number, number];
    glSkyHor: [number, number, number];
    glWaterTint: [number, number, number];
}

export const BIT_PALETTES: Record<BitPhosphor, BitPalette> = {
    green: {
        accent: '#66ff9e',
        core: '#eefff4',
        dim: 'rgba(102, 255, 158, 0.34)',
        soft: 'rgba(102, 255, 158, 0.14)',
        glow: 'rgba(92, 255, 152, 0.72)',
        glowWide: 'rgba(24, 210, 128, 0.34)',
        screenRgb: '2, 13, 11',
        rgb: [92, 255, 152],
        glAccent: [0.36, 0.98, 0.62],
        glHot: [0.9, 1.0, 0.93],
        glSkyTop: [0.008, 0.032, 0.042],
        glSkyHor: [0.032, 0.135, 0.125],
        glWaterTint: [0.03, 0.14, 0.11],
    },
    amber: {
        accent: '#ffbe3d',
        core: '#fff7e0',
        dim: 'rgba(255, 190, 61, 0.38)',
        soft: 'rgba(255, 190, 61, 0.15)',
        glow: 'rgba(255, 176, 40, 0.72)',
        glowWide: 'rgba(255, 120, 0, 0.34)',
        screenRgb: '16, 10, 3',
        rgb: [255, 184, 52],
        glAccent: [1.0, 0.68, 0.16],
        glHot: [1.0, 0.96, 0.84],
        glSkyTop: [0.035, 0.018, 0.006],
        glSkyHor: [0.15, 0.078, 0.024],
        glWaterTint: [0.13, 0.065, 0.02],
    },
    red: {
        accent: '#ff3b5c',
        core: '#ffedf0',
        dim: 'rgba(255, 59, 92, 0.38)',
        soft: 'rgba(255, 59, 92, 0.16)',
        glow: 'rgba(255, 42, 75, 0.76)',
        glowWide: 'rgba(255, 0, 60, 0.36)',
        screenRgb: '18, 3, 7',
        rgb: [255, 56, 90],
        glAccent: [1.0, 0.2, 0.34],
        glHot: [1.0, 0.88, 0.91],
        glSkyTop: [0.035, 0.006, 0.014],
        glSkyHor: [0.16, 0.028, 0.056],
        glWaterTint: [0.14, 0.022, 0.044],
    },
    cyan: {
        accent: '#42f2ff',
        core: '#ebfeff',
        dim: 'rgba(66, 242, 255, 0.38)',
        soft: 'rgba(66, 242, 255, 0.14)',
        glow: 'rgba(66, 242, 255, 0.72)',
        glowWide: 'rgba(0, 170, 255, 0.34)',
        screenRgb: '2, 13, 18',
        rgb: [66, 242, 255],
        glAccent: [0.22, 0.9, 1.0],
        glHot: [0.88, 0.99, 1.0],
        glSkyTop: [0.006, 0.024, 0.044],
        glSkyHor: [0.026, 0.115, 0.175],
        glWaterTint: [0.024, 0.105, 0.155],
    },
};
