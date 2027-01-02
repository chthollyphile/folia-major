import { normalizeLyricRenderOverride } from '../../../utils/lyricRenderQuality';
import { defineVisualizerTuning, numberWithin } from '../tuningDefinition';
import { DEFAULT_GLACIAL_TUNING, GLACIAL_LIMITS, GLACIAL_SWITCHES, type GlacialBooleanKey, type GlacialNumberKey, type GlacialTuning } from './types';

// Where the tuning is kept, and how a stored, imported or synced value becomes a whole, valid one.

declare module '../tuningDefinition' {
    interface VisualizerTuningSettings {
        glacialTuning: GlacialTuning;
        handleSetGlacialTuning: (patch: Partial<GlacialTuning>) => void;
        handleResetGlacialTuning: () => void;
    }
}

export const normalizeGlacialTuning = (stored: unknown): GlacialTuning => {
    const values = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<keyof GlacialTuning, unknown>>;
    const base = DEFAULT_GLACIAL_TUNING;
    const numbers = Object.fromEntries((Object.keys(GLACIAL_LIMITS) as GlacialNumberKey[]).map(key => [
        key, numberWithin(values[key], base[key], GLACIAL_LIMITS[key].min, GLACIAL_LIMITS[key].max),
    ])) as Pick<GlacialTuning, GlacialNumberKey>;
    const switches = Object.fromEntries(GLACIAL_SWITCHES.map(key => [
        key, typeof values[key] === 'boolean' ? values[key] : base[key],
    ])) as Pick<GlacialTuning, GlacialBooleanKey>;
    return { render: normalizeLyricRenderOverride(values.render), ...switches, ...numbers };
};

export default defineVisualizerTuning<GlacialTuning>({
    mode: 'glacial',
    defaults: DEFAULT_GLACIAL_TUNING,
    settingsKey: 'glacialTuning',
    settingsSetterKey: 'handleSetGlacialTuning',
    settingsResetterKey: 'handleResetGlacialTuning',
    storage: {
        key: 'glacial_tuning',
        read: normalizeGlacialTuning,
        merge: (held, patch) => normalizeGlacialTuning({ ...held, ...patch }),
        resetNotice: 'notifications.glacialReset',
    },
});
