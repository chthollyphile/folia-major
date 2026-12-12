import { getStoredBoolean, setStoredBoolean } from '../../stores/storagePrimitives';

// src/services/lyricFallback/fallbackSwitch.ts
// The master switch of the anonymous lyric and metadata fallback: on unless the listener turned it off, on a fresh
// profile and on an upgraded one alike. Stored under LYRIC_FALLBACK_ENABLED_KEY, a published name (never renamed). Read
// from memory after the first read: the fallback's routing asks it on every match, and a render may too. Setting it
// goes through setLyricFallbackSwitch, which tells the policy (policy.ts) so that the sources lists follow.

/** The storage key of the switch ('true' / 'false'; none is on). */
export const LYRIC_FALLBACK_ENABLED_KEY = 'lyric_fallback_enabled';

let on: boolean | null = null;
const listeners = new Set<() => void>();

/** Whether the listener lets the fallback stand in for a platform that is not there. */
export const isLyricFallbackSwitchOn = (): boolean => {
    on ??= getStoredBoolean(LYRIC_FALLBACK_ENABLED_KEY, true);
    return on;
};

/** Turns the switch on or off, and stores it. */
export const setLyricFallbackSwitch = (value: boolean): void => {
    if (isLyricFallbackSwitchOn() === value) return;
    on = value;
    setStoredBoolean(LYRIC_FALLBACK_ENABLED_KEY, value);
    listeners.forEach((listener) => {
        try {
            listener();
        } catch (error) {
            console.warn('[LyricFallback] a switch listener failed', error);
        }
    });
};

/** Calls `listener` whenever the switch changes; returns the function that stops it. */
export const subscribeLyricFallbackSwitch = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};
