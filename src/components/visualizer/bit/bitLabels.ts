import {
    BIT_EFFECTS,
    BIT_FONTS,
    BIT_LAYOUTS,
    BIT_PHOSPHORS,
    BIT_TRANSITIONS,
    type BitEffect,
    type BitFont,
    type BitLayout,
    type BitPhosphor,
    type BitTransition,
} from './types';

// src/components/visualizer/bit/bitLabels.ts
// 比特各个选项的文案键（options.bitLayoutTerminal 这样），设置面板和播放面板的快捷参数共用。

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const labelKeys = <T extends string>(values: readonly T[], prefix: string) => (
    Object.fromEntries(values.map(value => [value, `options.${prefix}${capitalize(value)}`])) as Record<T, string>
);

export const BIT_LAYOUT_LABEL_KEYS: Record<BitLayout, string> = labelKeys(BIT_LAYOUTS, 'bitLayout');
export const BIT_EFFECT_LABEL_KEYS: Record<BitEffect, string> = labelKeys(BIT_EFFECTS, 'bitEffect');
export const BIT_TRANSITION_LABEL_KEYS: Record<BitTransition, string> = labelKeys(BIT_TRANSITIONS, 'bitTransition');
export const BIT_FONT_LABEL_KEYS: Record<BitFont, string> = labelKeys(BIT_FONTS, 'bitFont');
export const BIT_PHOSPHOR_LABEL_KEYS: Record<BitPhosphor, string> = labelKeys(BIT_PHOSPHORS, 'bitPhosphor');
