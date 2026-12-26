import { useSyncExternalStore } from 'react';

// Share one switch between the settings page, the command palette and the detached operator panel.
export type BackgroundLock = { token: string | null; editorId: number; locked: boolean; failed: boolean };
const initialLock: BackgroundLock = { token: null, editorId: 0, locked: false, failed: false };
let activeKey: string | null = null;
let state = initialLock;
let setLocked: ((value: boolean) => void) | undefined;
let hasStyle: (() => boolean) | undefined;
const listeners = new Set<() => void>();
const subscribe = (callback: () => void) => {
    listeners.add(callback);
    return () => { listeners.delete(callback); };
};
const getLock = () => state;
export const useBackgroundLock = () => useSyncExternalStore(subscribe, getLock, getLock);

// The sample text lives in the font tab. Keep transport controls (pause and live preview) independent.
let sample: 'default' | 'reserved' = 'default';
const sampleListeners = new Set<() => void>();
export const readStyleSample = () => sample;
export const writeStyleSample = (value: typeof sample) => {
    if (sample === value) return;
    sample = value;
    sampleListeners.forEach(listener => listener());
};
export const subscribeStyleSample = (listener: () => void) => {
    sampleListeners.add(listener);
    return () => { sampleListeners.delete(listener); };
};
export const useStyleSample = () => useSyncExternalStore(subscribeStyleSample, readStyleSample, readStyleSample);

export const backgroundLock = {
    subscribe,
    locked: () => state.locked,
    hasStyle: () => state.locked && !!hasStyle?.(),
    available: () => state.token !== null,
    toggle: () => setLocked?.(!state.locked),
    set(token: string | null, value: boolean) {
        if (token && token === state.token) setLocked?.(value);
    },
    show(key: string | null, locked: boolean, change?: (value: boolean) => void, hasSavedStyle?: () => boolean) {
        setLocked = change;
        hasStyle = hasSavedStyle;
        // Invalidate stale window messages on each toggle, but only remount drafts on song changes.
        const editorId = state.editorId + Number(key !== activeKey);
        activeKey = key;
        state = { token: change ? crypto.randomUUID() : null, editorId, locked, failed: false };
        listeners.forEach(listener => listener());
    },
    fail() {
        setLocked = undefined;
        hasStyle = undefined;
        activeKey = null;
        state = { ...initialLock, failed: true };
        listeners.forEach(listener => listener());
    },
};
