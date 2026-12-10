import { defineVisualizerTuning, MOD_SWITCH, type StoredTuningFields } from '../tuningDefinition';
import { DEFAULT_MOJI_TUNING, normalizeMojiTuning, type MojiTuning } from './types';

// src/components/visualizer/moji/tuning.ts
// Moji's tuning: its defaults, the settings store fields it lives in, where it is stored and how a
// stored value and a change are read, and the renderer prop the entry puts it on.

declare module '../tuningDefinition' {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- the body is the field set it adds to the store's type
    interface VisualizerTuningSettings extends StoredTuningFields<'mojiTuning', 'handleSetMojiTuning', 'handleResetMojiTuning', MojiTuning> {}
}

export default defineVisualizerTuning<MojiTuning>({
    mode: 'moji',
    defaults: DEFAULT_MOJI_TUNING,
    // What mods may read and write (folium.visualizer.setTuning): the panel's own controls.
    modKeys: {
        showChrome: MOD_SWITCH,
        showMinimap: MOD_SWITCH,
        showTerminal: MOD_SWITCH,
    },
    settingsKey: 'mojiTuning',
    settingsSetterKey: 'handleSetMojiTuning',
    settingsResetterKey: 'handleResetMojiTuning',
    storage: {
        key: 'moji_tuning',
        read: normalizeMojiTuning,
        // Merge then normalize: one clamp for drags, imports, sync and Folium.
        merge: (held, patch) => normalizeMojiTuning({ ...held, ...patch }),
        resetNotice: 'notifications.mojiReset',
    },
});
