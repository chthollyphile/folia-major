import { LYRIC_FALLBACK_ENABLED_KEY, useLyricFallbackSettingsStore } from '../../stores/useLyricFallbackSettingsStore';

// src/services/lyricFallback/fallbackSwitch.ts
// The master switch of the anonymous lyric and metadata fallback, as the fallback's policy reads it: on unless the
// listener turned it off, on a fresh profile and on an upgraded one alike. The value and its storage are the settings
// store's (useLyricFallbackSettingsStore, key LYRIC_FALLBACK_ENABLED_KEY); the routing asks it on every match, and a render
// may too, so it is read from the store's memory. A change, from the settings page, the command palette or here, reaches
// the policy (policy.ts) through subscribeLyricFallbackSwitch, so that the sources lists follow.

export { LYRIC_FALLBACK_ENABLED_KEY };

/** Whether the listener lets the fallback stand in for a platform that is not there. */
export const isLyricFallbackSwitchOn = (): boolean => useLyricFallbackSettingsStore.getState().enabled;

/** Turns the switch on or off, and stores it. */
export const setLyricFallbackSwitch = (value: boolean): void => useLyricFallbackSettingsStore.getState().setEnabled(value);

/** Calls `listener` whenever the switch changes; returns the function that stops it. */
export const subscribeLyricFallbackSwitch = (listener: () => void): (() => void) => (
    useLyricFallbackSettingsStore.subscribe((state, previous) => {
        if (state.enabled === previous.enabled) return;
        try {
            listener();
        } catch (error) {
            console.warn('[LyricFallback] a switch listener failed', error);
        }
    })
);
