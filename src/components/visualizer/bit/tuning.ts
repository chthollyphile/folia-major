import { defineVisualizerTuning, numberWithin } from '../tuningDefinition';
import {
    BIT_EFFECTS,
    BIT_FONTS,
    BIT_LAYOUTS,
    BIT_LIMITS,
    BIT_PHOSPHORS,
    BIT_TRANSITIONS,
    DEFAULT_BIT_TUNING,
    type BitNumberKey,
    type BitTransition,
    type BitTuning,
} from './types';

// src/components/visualizer/bit/tuning.ts
// 比特的 tuning：默认值、在设置 store 里的字段、存在哪。渲染器经 read() 从 tuning 包里取（entry.tsx），没有具名 prop。
// 草稿阶段不声明给 mod 的键（modKeys）：那些名字一声明就是公开 API。

declare module '../tuningDefinition' {
    interface VisualizerTuningSettings {
        bitTuning: BitTuning;
        handleSetBitTuning: (patch: Partial<BitTuning>) => void;
        handleResetBitTuning: () => void;
    }
}

const choice = <T extends string>(options: readonly T[], value: unknown, fallback: T): T => (
    options.includes(value as T) ? value as T : fallback
);

/** 勾选的换句动画：只留认识的、去重、按固定顺序；一种都没有时用默认。 */
const readTransitions = (value: unknown, fallback: BitTransition[]): BitTransition[] => {
    if (!Array.isArray(value)) return fallback;
    const picked = BIT_TRANSITIONS.filter(option => value.includes(option));
    return picked.length > 0 ? picked : fallback;
};

/** 存着的值、导入或同步来的值，读成一份完整合法的 tuning：缺的、类型不对的用默认，数值夹进范围。 */
export const normalizeBitTuning = (stored: unknown): BitTuning => {
    const values = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<keyof BitTuning, unknown>>;
    const base = DEFAULT_BIT_TUNING;
    const numbers = Object.fromEntries((Object.keys(BIT_LIMITS) as BitNumberKey[]).map(key => [
        key,
        numberWithin(values[key], base[key], BIT_LIMITS[key].min, BIT_LIMITS[key].max),
    ])) as Pick<BitTuning, BitNumberKey>;
    return {
        layout: choice(BIT_LAYOUTS, values.layout, base.layout),
        effect: choice(BIT_EFFECTS, values.effect, base.effect),
        transitions: readTransitions(values.transitions, base.transitions),
        font: choice(BIT_FONTS, values.font, base.font),
        phosphor: choice(BIT_PHOSPHORS, values.phosphor, base.phosphor),
        skaters: typeof values.skaters === 'boolean' ? values.skaters : base.skaters,
        ...numbers,
    };
};

export default defineVisualizerTuning<BitTuning>({
    mode: 'bit',
    defaults: DEFAULT_BIT_TUNING,
    settingsKey: 'bitTuning',
    settingsSetterKey: 'handleSetBitTuning',
    settingsResetterKey: 'handleResetBitTuning',
    storage: {
        key: 'bit_tuning',
        read: normalizeBitTuning,
        // 先合并再归一化：设置面板、导入、同步走同一套校验。
        merge: (held, patch) => normalizeBitTuning({ ...held, ...patch }),
        resetNotice: 'notifications.bitReset',
    },
});
