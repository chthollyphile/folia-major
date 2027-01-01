import { DualTheme, Theme } from '../types';
import { getStoredBoolean, readStoredString, setStoredBoolean } from '../stores/storagePrimitives';

// Shared helpers for persisted theme preferences and applied theme selection.

export type ThemeAnimationIntensity = Theme['animationIntensity'];
export type ThemeGenerationSource = 'ai' | 'cover' | 'fusion';
export type LastAppliedThemePointer = 'default' | 'ai' | 'custom';
export type ThemePreferenceSwitchState = {
    isCustomThemePreferred: boolean;
    songThemeAutoSwitchEnabled: boolean;
    songThemeAutoGenerateEnabled: boolean;
};

const THEME_ANIMATION_INTENSITY_KEY = 'theme_animation_intensity';
const THEME_GENERATION_SOURCE_KEY = 'theme_generation_source';
const FUSION_PROMPT_SEEN_KEY = 'theme_fusion_prompt_seen';
const THEME_AUTO_SWITCH_KEY = 'theme_auto_switch_enabled';
const THEME_AUTO_GENERATE_KEY = 'theme_auto_generate_enabled';
const LAST_APPLIED_THEME_POINTER_KEY = 'last_applied_theme_pointer';

const isBrowser = () => typeof window !== 'undefined';

export const isThemeAnimationIntensity = (value: unknown): value is ThemeAnimationIntensity => (
    value === 'calm' || value === 'normal' || value === 'chaotic'
);

const isLastAppliedThemePointer = (value: unknown): value is LastAppliedThemePointer => (
    value === 'default' || value === 'ai' || value === 'custom'
);

export const isThemeGenerationSource = (value: unknown): value is ThemeGenerationSource => (
    value === 'ai' || value === 'cover' || value === 'fusion'
);

export const readStoredThemeGenerationSource = (): ThemeGenerationSource => {
    if (!isBrowser()) {
        return 'fusion';
    }

    const storedValue = window.localStorage.getItem(THEME_GENERATION_SOURCE_KEY);
    if (isThemeGenerationSource(storedValue)) return storedValue;
    // Older installs also wrote these preferences on every launch, even before the source selector.
    const hasPriorTheme = readStoredString(THEME_AUTO_SWITCH_KEY) !== null
        || readStoredString(LAST_APPLIED_THEME_POINTER_KEY) !== null;
    return storedValue !== null || hasPriorTheme ? 'ai' : 'fusion';
};

/** Only migrate the old cover default once. A subsequent explicit cover choice must survive restart. */
export const readThemeGenerationStartup = (): { source: ThemeGenerationSource; ask: boolean } => {
    const source = readStoredThemeGenerationSource();
    if (getStoredBoolean(FUSION_PROMPT_SEEN_KEY, false)) return { source, ask: false };
    if (source === 'ai') return { source, ask: true };
    return { source: 'fusion', ask: false };
};

export const saveStoredThemeGenerationSource = (value: ThemeGenerationSource, awaitingChoice = false) => {
    if (!isBrowser()) {
        return;
    }

    window.localStorage.setItem(THEME_GENERATION_SOURCE_KEY, value);
    if (!awaitingChoice) setStoredBoolean(FUSION_PROMPT_SEEN_KEY, true);
};

export const readStoredAnimationIntensity = (): ThemeAnimationIntensity => {
    if (!isBrowser()) {
        return 'normal';
    }

    const storedValue = window.localStorage.getItem(THEME_ANIMATION_INTENSITY_KEY);
    return isThemeAnimationIntensity(storedValue) ? storedValue : 'normal';
};

export const saveStoredAnimationIntensity = (value: ThemeAnimationIntensity) => {
    if (!isBrowser()) {
        return;
    }

    window.localStorage.setItem(THEME_ANIMATION_INTENSITY_KEY, value);
};

export const applyStoredAnimationIntensityToTheme = (theme: Theme): Theme => ({
    ...theme,
    animationIntensity: readStoredAnimationIntensity(),
});

export const applyStoredAnimationIntensityToDualTheme = (dualTheme: DualTheme): DualTheme => ({
    ...dualTheme,
    light: applyStoredAnimationIntensityToTheme(dualTheme.light),
    dark: applyStoredAnimationIntensityToTheme(dualTheme.dark),
});

export const readStoredThemeAutoSwitchEnabled = () => {
    if (!isBrowser()) {
        return true;
    }

    return window.localStorage.getItem(THEME_AUTO_SWITCH_KEY) !== 'false';
};

export const saveStoredThemeAutoSwitchEnabled = (enabled: boolean) => {
    if (!isBrowser()) {
        return;
    }

    window.localStorage.setItem(THEME_AUTO_SWITCH_KEY, String(enabled));
};

export const readStoredThemeAutoGenerateEnabled = () => {
    if (!isBrowser()) {
        return false;
    }

    return window.localStorage.getItem(THEME_AUTO_GENERATE_KEY) === 'true';
};

export const saveStoredThemeAutoGenerateEnabled = (enabled: boolean) => {
    if (!isBrowser()) {
        return;
    }

    window.localStorage.setItem(THEME_AUTO_GENERATE_KEY, String(enabled));
};

export const resolveCustomThemePreferenceChange = (
    state: ThemePreferenceSwitchState,
    enabled: boolean,
): ThemePreferenceSwitchState => (
    enabled
        ? {
            isCustomThemePreferred: true,
            songThemeAutoSwitchEnabled: false,
            songThemeAutoGenerateEnabled: false,
        }
        : {
            ...state,
            isCustomThemePreferred: false,
        }
);

export const resolveSongThemeAutoSwitchChange = (
    state: ThemePreferenceSwitchState,
    enabled: boolean,
): ThemePreferenceSwitchState => (
    enabled
        ? {
            ...state,
            isCustomThemePreferred: false,
            songThemeAutoSwitchEnabled: true,
        }
        : {
            ...state,
            songThemeAutoSwitchEnabled: false,
            songThemeAutoGenerateEnabled: false,
        }
);

export const resolveSongThemeAutoGenerateChange = (
    state: ThemePreferenceSwitchState,
    enabled: boolean,
): ThemePreferenceSwitchState => (
    enabled
        ? {
            ...state,
            isCustomThemePreferred: false,
            songThemeAutoSwitchEnabled: true,
            songThemeAutoGenerateEnabled: true,
        }
        : {
            ...state,
            songThemeAutoGenerateEnabled: false,
        }
);

export const readStoredLastAppliedThemePointer = (): LastAppliedThemePointer => {
    if (!isBrowser()) {
        return 'default';
    }

    const storedValue = window.localStorage.getItem(LAST_APPLIED_THEME_POINTER_KEY);
    return isLastAppliedThemePointer(storedValue) ? storedValue : 'default';
};

export const saveStoredLastAppliedThemePointer = (pointer: LastAppliedThemePointer) => {
    if (!isBrowser()) {
        return;
    }

    window.localStorage.setItem(LAST_APPLIED_THEME_POINTER_KEY, pointer);
};
