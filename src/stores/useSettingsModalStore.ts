// src/stores/useSettingsModalStore.ts
// The settings dialog's own UI state: which tab and subview are open, the user-guide gate, the
// pinned command slots, and the app language preference.
//
// Split out of useSettingsUiStore — this is chrome around the settings, not a setting itself.

import type { DualTheme } from '../types';
import { create } from 'zustand';
import i18n from '../i18n/config';


import { normalizePinnedCommandIds, readPinnedCommandIds, writePinnedCommandIds, type PinnedCommandIds } from './pinnedCommandPreferences';
import { applyAppLanguagePreference, readStoredAppLanguagePreference, type AppLanguagePreference } from '../i18n/config';
import { setStatusMessage } from './useStatusMessageStore';
import type { SettingsAnchorId } from '../utils/settingsAnchorModel';

export type SettingsModalInitialTab = 'help' | 'options';

export type SettingsSubviewId = 'appearance' | 'player' | 'home' | 'playback' | 'lyrics' | 'localLibrary' | 'sources' | 'general' | 'interaction' | 'integration' | 'ai' | 'storage' | 'desktop' | 'remote' | 'graphics' | 'mods' | 'visualizer' | 'themePark' | 'themeWords' | 'scene' | 'modsWindow' | 'lyricFilter' | 'globalLyricOffset';

/** 歌词动画调参台的五页。列成数组是为了让「思索」的设置直达在单测里能核对 section 真实存在。 */
export const VISUALIZER_SETTINGS_SECTIONS = ['common', 'background', 'visualizer', 'subtitle', 'global'] as const;
export type VisualizerSettingsSection = typeof VISUALIZER_SETTINGS_SECTIONS[number];

// Scoped to one settings request. No editor draft belongs in the song cache until Save.
export type ThemeParkHandoff = {
    theme: DualTheme;
    target: 'ai' | 'custom';
    mode: 'light' | 'dark';
    activeKey: 'backgroundColor' | 'primaryColor' | 'accentColor' | 'secondaryColor';
    songKey: string | null;
};

export type SettingsModalState = {
    themeParkDraft?: ThemeParkHandoff;
    isOpen: boolean;
    initialTab: SettingsModalInitialTab;
    initialSubview?: SettingsSubviewId | null;
    initialVisualizerSection?: VisualizerSettingsSection | null;
    /**
     * A section inside the subview to land on, rather than its top. The sidebar table of contents
     * already knows how to scroll to one; this is the same destination, reachable from outside.
     * Carries a seq so that asking for the same anchor twice still scrolls the second time.
     * `rowId` names one row inside the section (its `data-settings-row`) to land on and outline;
     * while that row is not on the page the landing falls back to the section.
     */
    initialAnchor?: { id: SettingsAnchorId; rowId?: string; seq: number } | null;
    /**
     * Counts openSettings calls. The dialog applies a request (tab, subview, the work window it names or
     * the page under it) whenever this changes, so asking again for the subview already set still acts:
     * the mods window's 「去音源设置」 while the request was already `sources`, or `modsWindow` again after
     * the window was closed with its back button.
     */
    requestSeq?: number;
};

// Separate from the retired guide key so people who saw the old carousel still receive the Ponder lesson.
const LAST_SEEN_GUIDE_VERSION_STORAGE_KEY = 'folia_last_seen_ponder_onboarding_version';

export type SettingsModalUiState = {
    appLanguagePreference: AppLanguagePreference;
    pinnedCommandIds: PinnedCommandIds;
    isSubSettingsViewOpen: boolean;
    settingsModalState: SettingsModalState;
    lastSeenGuideVersion: string | null;
    isUserGuideModalOpen: boolean;
    setLastSeenGuideVersion: (version: string) => void;
    setIsUserGuideModalOpen: (isOpen: boolean) => void;
    setIsSubSettingsViewOpen: (open: boolean) => void;
    openSettings: (
        initialTab?: SettingsModalInitialTab,
        initialSubview?: SettingsSubviewId | null,
        initialVisualizerSection?: VisualizerSettingsSection | null,
        initialAnchorId?: SettingsAnchorId | null,
        initialRowId?: string | null,
        themeParkDraft?: ThemeParkHandoff,
    ) => void;
    closeSettings: () => void;
    handleSetAppLanguagePreference: (preference: AppLanguagePreference) => Promise<void>;
    setPinnedCommandId: (slotIndex: number, commandId: string | null) => void;
};

export const useSettingsModalStore = create<SettingsModalUiState>((set, get) => ({
    appLanguagePreference: readStoredAppLanguagePreference(),
    pinnedCommandIds: readPinnedCommandIds(),
    isSubSettingsViewOpen: false,
    settingsModalState: {
        isOpen: false,
        initialTab: 'help',
        initialSubview: null,
        initialVisualizerSection: null,
        initialAnchor: null,
    },
    lastSeenGuideVersion: typeof window !== 'undefined' ? localStorage.getItem(LAST_SEEN_GUIDE_VERSION_STORAGE_KEY) : null,
    isUserGuideModalOpen: false,
    setLastSeenGuideVersion: (version) => {
        if (typeof window !== 'undefined') {
            localStorage.setItem(LAST_SEEN_GUIDE_VERSION_STORAGE_KEY, version);
        }
        set({ lastSeenGuideVersion: version });
    },
    setIsUserGuideModalOpen: (isOpen) => set({ isUserGuideModalOpen: isOpen }),
    setIsSubSettingsViewOpen: (open) => set({ isSubSettingsViewOpen: open }),
    openSettings: (initialTab = 'help', initialSubview = null, initialVisualizerSection = null, initialAnchorId = null, initialRowId = null, themeParkDraft) => set({
        settingsModalState: {
            isOpen: true,
            ...(themeParkDraft ? { themeParkDraft } : {}),
            initialTab,
            initialSubview,
            initialVisualizerSection,
            initialAnchor: initialAnchorId
                ? {
                    id: initialAnchorId,
                    ...(initialRowId ? { rowId: initialRowId } : {}),
                    seq: (get().settingsModalState.initialAnchor?.seq ?? 0) + 1,
                }
                : null,
            requestSeq: (get().settingsModalState.requestSeq ?? 0) + 1,
        },
    }),
    closeSettings: () => set(state => ({
        settingsModalState: {
            ...state.settingsModalState,
            themeParkDraft: undefined,
            isOpen: false,
        },
    })),
    handleSetAppLanguagePreference: async (preference) => {
        await applyAppLanguagePreference(preference);
        set({ appLanguagePreference: preference });
        const getLanguageLabel = (pref: AppLanguagePreference): string => {
            switch (pref) {
                case 'zh-CN': return i18n.t('options.appLanguageZhCN', { lng: 'zh-CN' });
                case 'zh-TW': return i18n.t('options.appLanguageZhTW', { lng: 'zh-TW' });
                case 'in': return i18n.t('options.appLanguageInID', { lng: 'in' });
                case 'vi': return i18n.t('options.appLanguageViVN', { lng: 'vi' });
                case 'en': return i18n.t('options.appLanguageEnUS', { lng: 'en' });
                default: return '';
            }
        };

        setStatusMessage({
            type: 'info',
            text: preference === 'system'
                ? i18n.t('notifications.langFollowSystem')
                : i18n.t('notifications.langManual', { language: getLanguageLabel(preference) }),
        });
    },
    setPinnedCommandId: (slotIndex, commandId) => {
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= 3) {
            return;
        }
        const current = get().pinnedCommandIds;
        const next = normalizePinnedCommandIds(
            current.map((currentCommandId, index) => (
                index === slotIndex ? commandId : currentCommandId
            )),
        );
        writePinnedCommandIds(next);
        set({ pinnedCommandIds: next });
    },
}));

/**
 * The SettingsModal half of the former settings snapshot, for the surfaces that
 * legitimately edit this whole domain at once. Ordinary consumers select one field instead.
 */
export const selectSettingsModalSnapshot = (state: SettingsModalUiState) => ({
    appLanguagePreference: state.appLanguagePreference,
    pinnedCommandIds: state.pinnedCommandIds,
    isSubSettingsViewOpen: state.isSubSettingsViewOpen,
    settingsModalState: state.settingsModalState,
    lastSeenGuideVersion: state.lastSeenGuideVersion,
    isUserGuideModalOpen: state.isUserGuideModalOpen,
    setLastSeenGuideVersion: state.setLastSeenGuideVersion,
    setIsUserGuideModalOpen: state.setIsUserGuideModalOpen,
    setIsSubSettingsViewOpen: state.setIsSubSettingsViewOpen,
    openSettings: state.openSettings,
    closeSettings: state.closeSettings,
    handleSetAppLanguagePreference: state.handleSetAppLanguagePreference,
    setPinnedCommandId: state.setPinnedCommandId,
});

// Module-level handles for the assembly layer; actions need no subscription.
export const openSettings = (
    initialTab?: SettingsModalInitialTab,
    initialSubview?: SettingsSubviewId | null,
    initialVisualizerSection?: VisualizerSettingsSection | null,
    initialAnchorId?: SettingsAnchorId | null,
    initialRowId?: string | null,
) => useSettingsModalStore.getState().openSettings(initialTab, initialSubview, initialVisualizerSection, initialAnchorId, initialRowId);
export const openThemeParkWithDraft = (draft: ThemeParkHandoff) =>
    useSettingsModalStore.getState().openSettings('options', 'themePark', null, null, null, draft);
export const closeSettings = () => useSettingsModalStore.getState().closeSettings();
