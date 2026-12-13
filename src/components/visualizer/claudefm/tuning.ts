import { defineVisualizerTuning, modChoice } from '../tuningDefinition';

// A single choice owns both the actor and the scenery accents.
export const characters = ['original', 'chatgpt', 'claude', 'deepseek', 'gemini', 'folia'] as const;
export type Character = typeof characters[number];
export type ClaudeFmTuning = { character: Character };
export const defaults: ClaudeFmTuning = { character: 'original' };

declare module '../tuningDefinition' {
    interface VisualizerTuningSettings {
        claudeFmTuning: ClaudeFmTuning;
        handleSetClaudeFmTuning: (patch: Partial<ClaudeFmTuning>) => void;
        handleResetClaudeFmTuning: () => void;
    }
}

export function normalizeCharacter(value: unknown): Character {
    return characters.find(id => id === value) ?? defaults.character;
}

export default defineVisualizerTuning<ClaudeFmTuning>({
    mode: 'claudefm',
    defaults,
    modKeys: { character: modChoice(characters) },
    settingsKey: 'claudeFmTuning',
    settingsSetterKey: 'handleSetClaudeFmTuning',
    settingsResetterKey: 'handleResetClaudeFmTuning',
    storage: {
        key: 'claudefm_tuning',
        read: value => ({ character: normalizeCharacter((value as Partial<ClaudeFmTuning> | null)?.character) }),
        merge: (held, patch) => ({ character: normalizeCharacter(patch.character ?? held.character) }),
        resetNotice: 'notifications.claudeFmReset',
    },
});
