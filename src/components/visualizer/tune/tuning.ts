import { defineVisualizerTuning, modChoice, MOD_SWITCH } from '../tuningDefinition';

// A single choice owns both the actor and the scenery accents; the scene is picked by the song unless fixed.
export const characters = ['original', 'chatgpt', 'claude', 'deepseek', 'gemini', 'folia', 'kimi', 'glm'] as const;
export type Character = typeof characters[number];
/** In the order of the runtime's scene numbers: flight 0, hills 1, room 2, snow 3. */
export const scenes = ['flight', 'hills', 'room', 'snow'] as const;
export type SceneChoice = 'auto' | typeof scenes[number];
export const sceneChoices: readonly SceneChoice[] = ['auto', ...scenes];
/** `keywordColors`: the theme's keyword colours on the lyrics (wordColors), on unless turned off. */
export type TuneTuning = { character: Character; scene: SceneChoice; keywordColors: boolean };
export const defaults: TuneTuning = { character: 'original', scene: 'auto', keywordColors: true };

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

export function normalizeScene(value: unknown): SceneChoice {
    return sceneChoices.find(id => id === value) ?? defaults.scene;
}

/**
 * The scene after the one on screen, for the quick control: from 自动 the one after the scene the song picked,
 * and after the last scene back to 自动.
 */
export function nextScene(current: SceneChoice, shown: number | null): SceneChoice {
    if (current === 'auto') return scenes[((shown ?? -1) + 1) % scenes.length];
    const at = scenes.indexOf(current);
    return at === scenes.length - 1 ? 'auto' : scenes[at + 1];
}

const normalize = (value: Partial<Record<keyof TuneTuning, unknown>> | null | undefined): TuneTuning => ({
    character: normalizeCharacter(value?.character),
    scene: normalizeScene(value?.scene),
    keywordColors: typeof value?.keywordColors === 'boolean' ? value.keywordColors : defaults.keywordColors,
});

export default defineVisualizerTuning<TuneTuning>({
    mode: 'tune',
    defaults,
    modKeys: { character: modChoice(characters), scene: modChoice(sceneChoices), keywordColors: MOD_SWITCH },
    settingsKey: 'tuneTuning',
    settingsSetterKey: 'handleSetTuneTuning',
    settingsResetterKey: 'handleResetTuneTuning',
    storage: {
        key: 'tune_tuning',
        read: value => normalize(value as Partial<TuneTuning> | null),
        merge: (held, patch) => normalize({ ...held, ...patch }),
        resetNotice: 'notifications.tuneReset',
    },
});
