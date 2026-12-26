import { defineVisualizerTuning, modNumber, MOD_SWITCH, numberWithin } from '../tuningDefinition';

// 米偌的纸面、主题混色和关键字设置随样式配置一起导入导出。
export interface MiroTuning {
    snowNight: boolean;
    swapTranslation: boolean;
    transparent: boolean;
    keywordColors: boolean;
    themeColorMix: number;
}

export const defaults: MiroTuning = { snowNight: false, swapTranslation: false, transparent: false, keywordColors: true, themeColorMix: 1 };

declare module '../tuningDefinition' {
    interface VisualizerTuningSettings {
        miroTuning: MiroTuning;
        handleSetMiroTuning: (patch: Partial<MiroTuning>) => void;
        handleResetMiroTuning: () => void;
    }
}

const normalize = (stored: unknown): MiroTuning => {
    const value = (stored && typeof stored === 'object' ? stored : {}) as Partial<MiroTuning>;
    return {
        snowNight: value.snowNight === true && value.transparent !== true,
        swapTranslation: value.swapTranslation === true,
        transparent: typeof value.transparent === 'boolean' ? value.transparent : defaults.transparent,
        keywordColors: typeof value.keywordColors === 'boolean' ? value.keywordColors : defaults.keywordColors,
        themeColorMix: numberWithin(value.themeColorMix, defaults.themeColorMix, 0, 1),
    };
};

export default defineVisualizerTuning<MiroTuning>({
    mode: 'miro',
    defaults,
    modKeys: { snowNight: MOD_SWITCH, swapTranslation: MOD_SWITCH, transparent: MOD_SWITCH, keywordColors: MOD_SWITCH, themeColorMix: modNumber(0, 1, 0.01) },
    settingsKey: 'miroTuning',
    settingsSetterKey: 'handleSetMiroTuning',
    settingsResetterKey: 'handleResetMiroTuning',
    storage: {
        key: 'miro_tuning',
        read: normalize,
        merge: (held, patch) => normalize({ ...held, ...(patch.snowNight ? { transparent: false } : {}), ...patch }),
    },
});
