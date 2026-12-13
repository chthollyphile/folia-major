import { defineVisualizerTuning, modChoice } from '../tuningDefinition';

// A single choice owns both the actor and the scenery accents.
export const characters = ['original', 'chatgpt', 'claude', 'deepseek', 'gemini', 'folia'] as const;
export type Character = typeof characters[number];
export type TuneTuning = { character: Character };
export const defaults: TuneTuning = { character: 'original' };

declare module '../tuningDefinition' {
    interface VisualizerTuningSettings {
        tuneTuning: TuneTuning;
        handleSetTuneTuning: (patch: Partial<TuneTuning>) => void;
        handleResetTuneTuning: () => void;
    }
}

export function normalizeCharacter(value: unknown): Character {
    return characters.find(id => id === value) ?? defaults.character;
}

export default defineVisualizerTuning<TuneTuning>({
    mode: 'tune',
    defaults,
    modKeys: { character: modChoice(characters) },
    settingsKey: 'tuneTuning',
    settingsSetterKey: 'handleSetTuneTuning',
    settingsResetterKey: 'handleResetTuneTuning',
    storage: {
        key: 'tune_tuning',
        read: value => ({ character: normalizeCharacter((value as Partial<TuneTuning> | null)?.character) }),
        merge: (held, patch) => ({ character: normalizeCharacter(patch.character ?? held.character) }),
        resetNotice: 'notifications.tuneReset',
    },
});
