// src/stores/useInteractionSettingsStore.ts
// How the listener drives the app rather than what it plays: what the grids' action button does,
// which keys the command palette answers to, the one shortcut they can define themselves, and the
// system-wide shortcuts of the desktop app.
//
// Separate from the chrome and playback stores because it is about input, not about what is on
// screen — and because the settings section that shows it is its own section for the same reason.

import { create } from 'zustand';
import { getStoredBoolean, getStoredString, setStoredBoolean } from './storagePrimitives';

/** What the grid action button's leftward slide reaches. */
export type GridActionButtonSlideTarget = 'filter' | 'command-palette';

const SLIDE_TARGET_KEY = 'grid_action_button_slide_target';
const PALETTE_HOTKEY_KEY = 'grid_command_palette_hotkey';
const QUEUE_PALETTE_KEEP_OPEN_KEY = 'queue_palette_keep_open';
const VISUALIZER_PICKER_KEEP_OPEN_KEY = 'visualizer_picker_keep_open';
const CUSTOM_SHORTCUT_LETTER_KEY = 'custom_shortcut_letter';
const CUSTOM_SHORTCUT_COMMAND_KEY = 'custom_shortcut_command';
const GLOBAL_SHORTCUT_BINDINGS_KEY = 'global_shortcut_bindings';
const GLOBAL_SHORTCUT_PORTAL_KEY = 'global_shortcut_portal_enabled';

/** How many system-wide shortcuts the list starts with. Older versions kept exactly this many. */
export const GLOBAL_SHORTCUT_DEFAULT_SLOTS = 5;

/** How many there may be at most: every one is a combination taken from all other programs. */
export const GLOBAL_SHORTCUT_MAX_SLOTS = 20;

/** The modifiers a system-wide shortcut may hold, in the order they are shown. */
export const GLOBAL_SHORTCUT_MODIFIER_IDS = ['control', 'alt', 'shift', 'meta'] as const;

export type GlobalShortcutModifier = typeof GLOBAL_SHORTCUT_MODIFIER_IDS[number];

/** What a binding gets when it never had modifiers: the trio older versions could only use. */
export const DEFAULT_GLOBAL_SHORTCUT_MODIFIERS: ReadonlyArray<GlobalShortcutModifier> = ['control', 'alt', 'shift'];

const MODIFIER_IDS = new Set<string>(GLOBAL_SHORTCUT_MODIFIER_IDS);

/** Kept to the known modifiers, each once, in the shown order; an empty list stays empty. */
const normaliseModifiers = (value: unknown): GlobalShortcutModifier[] => {
    const given = Array.isArray(value) ? new Set(value.filter((id): id is string => typeof id === 'string' && MODIFIER_IDS.has(id))) : new Set<string>();
    return GLOBAL_SHORTCUT_MODIFIER_IDS.filter(id => given.has(id));
};

/**
 * One system-wide shortcut: the key and the modifiers held with it, and the command it runs. The key
 * may be null while the listener is still filling the binding in. Which values actually get
 * registered is decided by command-palette/globalShortcuts/globalShortcutRules; this store only
 * keeps the shape.
 */
export type GlobalShortcutBinding = {
    key: string | null;
    modifiers: GlobalShortcutModifier[];
    commandId: string | null;
};

const emptyBinding = (): GlobalShortcutBinding => ({ key: null, modifiers: [...DEFAULT_GLOBAL_SHORTCUT_MODIFIERS], commandId: null });

/** A key id as stored: a letter, a digit, `f1`–`f24`, or one of the named keys (`space`, `backspace`, …). */
const KEY_ID_PATTERN = /^[a-z0-9]+$/;

const readSlideTarget = (): GridActionButtonSlideTarget => (
    getStoredString(SLIDE_TARGET_KEY, 'filter') === 'command-palette' ? 'command-palette' : 'filter'
);

/** Stored empty means "unset"; a single lower-case letter is the only other legal value. */
const readShortcutLetter = (): string | null => {
    const stored = getStoredString(CUSTOM_SHORTCUT_LETTER_KEY, '').toLowerCase();
    return /^[a-z]$/.test(stored) ? stored : null;
};

/** As many entries as were stored, up to the most there may be; the starting list when none were. An
 * unreadable entry is an empty slot. */
const readGlobalShortcutBindings = (): GlobalShortcutBinding[] => {
    let stored: unknown = null;
    try {
        stored = JSON.parse(getStoredString(GLOBAL_SHORTCUT_BINDINGS_KEY, 'null'));
    } catch {
        stored = null;
    }
    const entries: unknown[] = Array.isArray(stored) && stored.length > 0
        ? stored.slice(0, GLOBAL_SHORTCUT_MAX_SLOTS)
        : Array.from({ length: GLOBAL_SHORTCUT_DEFAULT_SLOTS }, () => null);
    return entries.map((stored) => {
        const entry = stored as { key?: unknown; modifiers?: unknown; commandId?: unknown } | null | undefined;
        const key = typeof entry?.key === 'string' && KEY_ID_PATTERN.test(entry.key) ? entry.key : null;
        // A binding stored before the modifiers could be chosen had none written down.
        const modifiers = Array.isArray(entry?.modifiers)
            ? normaliseModifiers(entry?.modifiers)
            : [...DEFAULT_GLOBAL_SHORTCUT_MODIFIERS];
        const commandId = typeof entry?.commandId === 'string' && entry.commandId ? entry.commandId : null;
        return { key, modifiers, commandId };
    });
};

const writeString = (key: string, value: string | null) => {
    if (typeof window === 'undefined') {
        return;
    }
    if (value) {
        localStorage.setItem(key, value);
    } else {
        localStorage.removeItem(key);
    }
};

/** The starting list with nothing in it is what reading nothing gives, so nothing is kept for it. */
const writeGlobalShortcutBindings = (bindings: GlobalShortcutBinding[]) => {
    const untouched = bindings.length === GLOBAL_SHORTCUT_DEFAULT_SLOTS
        && !bindings.some(binding => binding.key || binding.commandId);
    writeString(GLOBAL_SHORTCUT_BINDINGS_KEY, untouched ? null : JSON.stringify(bindings));
};

export type InteractionSettingsState = {
    gridActionButtonSlideTarget: GridActionButtonSlideTarget;
    /**
     * Whether bare `s` on a filtering surface opens the command list instead of being read as
     * filter input. Off by default: typing a letter on a grid has always meant "filter", and the
     * listener who wants the other meaning is the one who should have to ask for it.
     */
    gridCommandPaletteHotkey: boolean;
    /** Keep the queue surface and its query after choosing a song. */
    queuePaletteKeepOpen: boolean;
    /** Keep the visualizer picker open after choosing a mode, so modes can be tried one after another. */
    visualizerPickerKeepOpen: boolean;
    /** Alt + this letter runs `customShortcutCommandId`. Null means no shortcut is defined. */
    customShortcutLetter: string | null;
    customShortcutCommandId: string | null;
    globalShortcutBindings: GlobalShortcutBinding[];
    /**
     * Native Wayland only: whether the playback commands are handed to the desktop's shortcut
     * portal. Off until the listener asks, because registering makes the desktop show its own
     * prompt or list; the bindings above are not used there, the desktop picks the keys.
     */
    globalShortcutPortalEnabled: boolean;

    setGridActionButtonSlideTarget: (target: GridActionButtonSlideTarget) => void;
    handleToggleGridCommandPaletteHotkey: (enable: boolean) => void;
    setQueuePaletteKeepOpen: (enable: boolean) => void;
    setVisualizerPickerKeepOpen: (enable: boolean) => void;
    setCustomShortcutLetter: (letter: string | null) => void;
    setCustomShortcutCommandId: (commandId: string | null) => void;
    setGlobalShortcutBinding: (slot: number, patch: Partial<GlobalShortcutBinding>) => void;
    /** Adds an empty slot at the end, unless there are GLOBAL_SHORTCUT_MAX_SLOTS already. */
    addGlobalShortcutBinding: () => void;
    /** Takes a slot out of the list, its binding with it; the last one left stays. */
    removeGlobalShortcutBinding: (slot: number) => void;
    setGlobalShortcutPortalEnabled: (enable: boolean) => void;
};

export const useInteractionSettingsStore = create<InteractionSettingsState>((set) => ({
    gridActionButtonSlideTarget: readSlideTarget(),
    gridCommandPaletteHotkey: getStoredBoolean(PALETTE_HOTKEY_KEY, false),
    queuePaletteKeepOpen: getStoredBoolean(QUEUE_PALETTE_KEEP_OPEN_KEY, false),
    visualizerPickerKeepOpen: getStoredBoolean(VISUALIZER_PICKER_KEEP_OPEN_KEY, false),
    customShortcutLetter: readShortcutLetter(),
    customShortcutCommandId: getStoredString(CUSTOM_SHORTCUT_COMMAND_KEY, '') || null,
    globalShortcutBindings: readGlobalShortcutBindings(),
    globalShortcutPortalEnabled: getStoredBoolean(GLOBAL_SHORTCUT_PORTAL_KEY, false),

    setGridActionButtonSlideTarget: (target) => {
        writeString(SLIDE_TARGET_KEY, target);
        set({ gridActionButtonSlideTarget: target });
    },
    handleToggleGridCommandPaletteHotkey: (enable) => {
        setStoredBoolean(PALETTE_HOTKEY_KEY, enable);
        set({ gridCommandPaletteHotkey: enable });
    },
    setQueuePaletteKeepOpen: (enable) => {
        setStoredBoolean(QUEUE_PALETTE_KEEP_OPEN_KEY, enable);
        set({ queuePaletteKeepOpen: enable });
    },
    setVisualizerPickerKeepOpen: (enable) => {
        setStoredBoolean(VISUALIZER_PICKER_KEEP_OPEN_KEY, enable);
        set({ visualizerPickerKeepOpen: enable });
    },
    setCustomShortcutLetter: (letter) => {
        const normalised = letter && /^[a-z]$/i.test(letter) ? letter.toLowerCase() : null;
        writeString(CUSTOM_SHORTCUT_LETTER_KEY, normalised);
        set({ customShortcutLetter: normalised });
    },
    setCustomShortcutCommandId: (commandId) => {
        writeString(CUSTOM_SHORTCUT_COMMAND_KEY, commandId);
        set({ customShortcutCommandId: commandId });
    },
    setGlobalShortcutBinding: (slot, patch) => set((state) => {
        if (!state.globalShortcutBindings[slot]) {
            return state;
        }
        const key = patch.key === undefined ? undefined : (patch.key && KEY_ID_PATTERN.test(patch.key.toLowerCase()) ? patch.key.toLowerCase() : null);
        const modifiers = patch.modifiers === undefined ? undefined : normaliseModifiers(patch.modifiers);
        const bindings = state.globalShortcutBindings.map((binding, index) => (
            index === slot
                ? {
                    ...binding,
                    ...patch,
                    ...(key === undefined ? {} : { key }),
                    ...(modifiers === undefined ? {} : { modifiers }),
                }
                : binding
        ));
        writeGlobalShortcutBindings(bindings);
        return { globalShortcutBindings: bindings };
    }),
    addGlobalShortcutBinding: () => set((state) => {
        if (state.globalShortcutBindings.length >= GLOBAL_SHORTCUT_MAX_SLOTS) {
            return state;
        }
        const bindings = [...state.globalShortcutBindings, emptyBinding()];
        writeGlobalShortcutBindings(bindings);
        return { globalShortcutBindings: bindings };
    }),
    removeGlobalShortcutBinding: (slot) => set((state) => {
        if (state.globalShortcutBindings.length <= 1 || !state.globalShortcutBindings[slot]) {
            return state;
        }
        const bindings = state.globalShortcutBindings.filter((_, index) => index !== slot);
        writeGlobalShortcutBindings(bindings);
        return { globalShortcutBindings: bindings };
    }),
    setGlobalShortcutPortalEnabled: (enable) => {
        setStoredBoolean(GLOBAL_SHORTCUT_PORTAL_KEY, enable);
        set({ globalShortcutPortalEnabled: enable });
    },
}));
