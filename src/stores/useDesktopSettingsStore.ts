// src/stores/useDesktopSettingsStore.ts
// Desktop-shell behaviour: tray and taskbar, wallpaper mode, display-sleep and voice-input
// interlocks, launch target, the mod system and community mods switches, the Windows render GPU, Folia's own
// Windows system media controls (SMTC), and the opt-in background throttling.
//
// Split out of useSettingsUiStore.

import { create } from 'zustand';
import { getStoredBoolean, getStoredString, setStoredBoolean, setStoredString } from './storagePrimitives';
import { setStatusMessage } from './useStatusMessageStore';
import i18n from '../i18n/config';
import type { RemoteLyricLayout } from '../types/remoteControl';
import { DEFAULT_REMOTE_LYRIC_LAYOUT, parseRemoteLyricLayout, serializeRemoteLyricLayout } from '../utils/remoteLyricLayout';
import { DEFAULT_UI_ZOOM_STEP, readUiZoomStep, stepUiZoom, type UiZoomStep } from '../utils/uiZoom';

export const MINIMIZE_TO_TRAY_STORAGE_KEY = 'minimize_to_tray';

// Mirrored from the main process's CLOSE_TO_TRAY, which the titlebar X (window-close IPC) and the window's own close event consult.
export const CLOSE_TO_TRAY_STORAGE_KEY = 'close_to_tray';

export const VOICE_INPUT_PAUSE_STORAGE_KEY = 'voice_input_pause_enabled';

export const PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY = 'prevent_display_sleep_during_playback';

export const MOD_SYSTEM_ENABLED_STORAGE_KEY = 'mod_system_enabled';

export const HIDE_TASKBAR_ICON_STORAGE_KEY = 'hide_taskbar_icon';

export const REMOTE_CONTROL_SKIP_TASKBAR_STORAGE_KEY = 'remote_control_skip_taskbar';

export const REMOTE_CONTROL_HIDE_TITLEBAR_STORAGE_KEY = 'remote_control_hide_titlebar';

export const REMOTE_CONTROL_CLICK_THROUGH_STORAGE_KEY = 'remote_control_click_through';

export const REMOTE_CONTROL_EXPAND_COVER_STORAGE_KEY = 'remote_control_expand_cover';

export const REMOTE_CONTROL_TEXT_SHADE_STORAGE_KEY = 'remote_control_text_shade';

// Renderer only: the main window carries it to the remote window in its snapshot (useElectronPlaybackBridge).
// @note Not in the appearance config's import / export: the config code is also the web OBS link, and only what
// the OBS page shows goes in (user, 2026-11-08); the OBS page has no remote window, like the switches above.
export const REMOTE_CONTROL_LYRIC_LAYOUT_STORAGE_KEY = 'remote_control_lyric_layout';

export const WALLPAPER_MODE_STORAGE_KEY = 'wallpaper_mode';

export const WALLPAPER_ENTRY_CONFIRMED_STORAGE_KEY = 'wallpaper_entry_confirmed';

// macOS-only: auto-hide the Dock while a wallpaper session is active. On by default (a bottom Dock
// is hidden automatically; the switch is the explicit override the main process honours).
export const WALLPAPER_MAC_AUTOHIDE_DOCK_STORAGE_KEY = 'wallpaper_mac_autohide_dock';

export const OPEN_PLAYER_ON_LAUNCH_STORAGE_KEY = 'open_player_on_launch';

// Mirrored from the main process's GPU_PREFERENCE (electron/gpuPreference.cjs), which reads it
// before the GPU process starts. Windows only; a change takes effect on the next launch.
export const GPU_PREFERENCE_STORAGE_KEY = 'gpu_preference';

// Mirrored from the main process's NATIVE_SMTC (electron/systemMediaControls/nativeSmtcSetting.cjs), which reads it
// before Chromium starts: Windows only, off by default; a change takes effect on the next launch (#1506).
export const NATIVE_SMTC_STORAGE_KEY = 'native_smtc';

// The longest side of the cover Folia's own SMTC hands to other programs (#1506); only the renderer reads it.
export const NATIVE_SMTC_COVER_SIZE_STORAGE_KEY = 'native_smtc_cover_size';

// Mirrored from the main process's BACKGROUND_THROTTLING (electron/backgroundThrottling.cjs), which
// applies it to the main window. Off by default: some streamers capture the window while it is covered.
export const BACKGROUND_THROTTLING_STORAGE_KEY = 'background_throttling';

// 界面缩放（#1264）：主窗口整页缩放的开关和挡位（百分比，见 utils/uiZoom.ts）。只在渲染进程，由
// services/uiZoomRuntime.ts 套到主窗口上；遥控窗口尺寸固定，不跟着缩放。
// 是这台电脑上窗口的设置（和系统显示缩放配着调），不是外观配置，所以不进配置码的导入导出，和本 store 其余的键一样。
export const UI_ZOOM_ENABLED_STORAGE_KEY = 'ui_zoom_enabled';
export const UI_ZOOM_STEP_STORAGE_KEY = 'ui_zoom_step';

/** Which GPU Chromium renders on: its own choice, the high-performance one, or the power-saving one. */
export type GpuPreference = 'auto' | 'high-performance' | 'low-power';

export const GPU_PREFERENCES: readonly GpuPreference[] = ['auto', 'high-performance', 'low-power'];

const readGpuPreference = (value: unknown): GpuPreference | null => (
    GPU_PREFERENCES.includes(value as GpuPreference) ? value as GpuPreference : null
);

/** The cover size Folia's own SMTC hands over: the longest side in pixels, or 'original' for no resizing. */
export type NativeSmtcCoverSize = 'original' | 1024 | 512 | 300;

export const NATIVE_SMTC_COVER_SIZES: readonly NativeSmtcCoverSize[] = ['original', 1024, 512, 300];

export const DEFAULT_NATIVE_SMTC_COVER_SIZE: NativeSmtcCoverSize = 1024;
/** 封面尺寸什么时候能选：开关开着时。设置界面和命令面板用同一个判断。 */
export const nativeSmtcCoverSizeAvailable = (nativeSmtc: boolean): boolean => nativeSmtc;

/** A stored value read as one of the sizes; null for anything else. */
export const readNativeSmtcCoverSize = (value: unknown): NativeSmtcCoverSize | null => {
    if (value === 'original') return 'original';
    const size = typeof value === 'string' ? Number(value) : value;
    return NATIVE_SMTC_COVER_SIZES.includes(size as NativeSmtcCoverSize) ? size as NativeSmtcCoverSize : null;
};

export type DesktopSettingsState = {
    minimizeToTray: boolean;
    /** Close button hides the main window to the tray instead of quitting the app. */
    closeToTray: boolean;
    voiceInputPauseEnabled: boolean;
    preventDisplaySleepDuringPlayback: boolean;
    /**
     * Master switch for the mod system. On by default since Folium 2.0 (the online sources are source mods):
     * a profile that never stored it reads on, one switched off stays off. While it is off the main process
     * loads no mod from the mods folders and the mod commands stay out of the palette.
     */
    modSystemEnabled: boolean;
    /**
     * Folium 2.0, community mods (main process communityMods.cjs): off, only official source mods install and
     * run. Shown only: the main process owns it (MOD_COMMUNITY_ENABLED, never through save-settings) and
     * confirms turning it on, so it is not mirrored to localStorage either.
     */
    modCommunityEnabled: boolean;
    hideTaskbarIcon: boolean;
    hideRemoteControlTaskbarIcon: boolean;
    /** Remote control window: never reveal the top floating window-control bar. */
    hideRemoteControlTitlebar: boolean;
    /** Remote control window ignores the mouse (main process owns it; unlock from tray / palette). */
    remoteControlClickThrough: boolean;
    /** Remote control window: when idle, the cover opens into the large sleeve. On by default. */
    remoteControlExpandCover: boolean;
    /** Remote control window, transparent background: the idle type sits on a soft dark shade. Off by default. */
    remoteControlTextShade: boolean;
    /** Remote control window: one lyric pair or two, and what each of the four rows shows. */
    remoteControlLyricLayout: RemoteLyricLayout;
    wallpaperMode: boolean;
    /** Persisted: the one-time entry explanation has been accepted, so later entries go straight in. */
    wallpaperEntryConfirmed: boolean;
    /** Transient (never persisted): the "enter wallpaper mode?" confirmation is on screen. */
    wallpaperEntryConfirmOpen: boolean;
    /** macOS-only: auto-hide the Dock while wallpaper mode is active. On by default — a bottom Dock
     *  is hidden automatically; switching it off overrides the automatic rule. */
    wallpaperMacAutohideDock: boolean;
    openPlayerOnLaunch: boolean;
    /** Windows only: the saved GPU choice, which the next launch starts with. */
    gpuPreference: GpuPreference;
    /**
     * Windows only (#1506): Folia registers the system media controls (SMTC) itself instead of Chromium. The saved
     * choice, which the next launch starts with; what this run uses comes from the main process (useNativeSmtcStatusStore).
     */
    nativeSmtc: boolean;
    /** The cover size Folia's own SMTC hands to other programs. */
    nativeSmtcCoverSize: NativeSmtcCoverSize;
    /**
     * 后台节流: let Chromium throttle the window and hold the lyric animation while it is minimised or
     * hidden. The main process owns the value and stands it down where the window has to stay live
     * even out of sight (wallpaper, video export, OBS browser source).
     */
    backgroundThrottling: boolean;
    /** 界面缩放开关；关着时主窗口是 100%。 */
    uiZoomEnabled: boolean;
    /** 开关打开时用的挡位（百分比）；关掉开关也留着，下次打开还是它。 */
    uiZoomStep: UiZoomStep;
    /** Transient (never persisted), from the main process: false on native Wayland, where always-on-top is silently ignored. */
    windowAlwaysOnTopSupported: boolean;
    setDesktopPreferenceSnapshot: (settings: { MINIMIZE_TO_TRAY?: unknown; CLOSE_TO_TRAY?: unknown; HIDE_TASKBAR_ICON?: unknown; REMOTE_CONTROL_SKIP_TASKBAR?: unknown; REMOTE_CONTROL_HIDE_TITLEBAR?: unknown; REMOTE_CONTROL_CLICK_THROUGH?: unknown; REMOTE_CONTROL_EXPAND_COVER?: unknown; REMOTE_CONTROL_TEXT_SHADE?: unknown; VOICE_INPUT_PAUSE_ENABLED?: unknown; PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK?: unknown; MOD_SYSTEM_ENABLED?: unknown; MOD_COMMUNITY_ENABLED?: unknown; GPU_PREFERENCE?: unknown; NATIVE_SMTC?: unknown; BACKGROUND_THROTTLING?: unknown; wallpaper_mode?: unknown; wallpaper_entry_confirmed?: unknown; wallpaper_mac_autohide_dock?: unknown; window_always_on_top_supported?: unknown; }) => void;
    handleToggleMinimizeToTray: (enable: boolean) => void;
    handleToggleCloseToTray: (enable: boolean) => void;
    handleToggleVoiceInputPause: (enable: boolean) => void;
    handleToggleModSystem: (enable: boolean) => void;
    /** Asks the main process; resolves to the switch as it is afterwards (a declined confirmation leaves it off). */
    handleToggleCommunityMods: (enable: boolean) => Promise<boolean>;
    handleTogglePreventDisplaySleepDuringPlayback: (enable: boolean) => void;
    handleToggleHideTaskbarIcon: (enable: boolean) => void;
    handleToggleHideRemoteControlTaskbarIcon: (enable: boolean) => void;
    handleToggleHideRemoteControlTitlebar: (enable: boolean) => void;
    handleToggleRemoteControlClickThrough: (enable: boolean) => void;
    handleToggleRemoteControlExpandCover: (enable: boolean) => void;
    handleToggleRemoteControlTextShade: (enable: boolean) => void;
    handleSetRemoteControlLyricLayout: (layout: RemoteLyricLayout) => void;
    /**
     * The user-facing wallpaper switch (settings card, command palette, tray request). Leaving
     * applies at once; the first-ever entry opens the confirmation and waits for
     * confirmWallpaperEntry, later entries apply directly.
     */
    handleToggleWallpaperMode: (enable: boolean) => void;
    /** Unconfirmed apply. Only the confirmation and programmatic callers may use it. */
    applyWallpaperMode: (enable: boolean) => void;
    confirmWallpaperEntry: () => void;
    cancelWallpaperEntry: () => void;
    handleToggleWallpaperMacAutohideDock: (enable: boolean) => void;
    handleToggleOpenPlayerOnLaunch: (enable: boolean) => void;
    handleSetGpuPreference: (preference: GpuPreference) => void;
    handleToggleNativeSmtc: (enable: boolean) => void;
    handleSetNativeSmtcCoverSize: (size: NativeSmtcCoverSize) => void;
    handleToggleBackgroundThrottling: (enable: boolean) => void;
    handleToggleUiZoom: (enable: boolean) => void;
    /** 选一个挡位，同时打开开关。 */
    handleSetUiZoomStep: (step: UiZoomStep) => void;
    /** 放大（1）或缩小（-1）一挡，走到 100% 就关掉开关；已经到头时返回 false。 */
    handleStepUiZoom: (direction: 1 | -1) => boolean;
};

export const useDesktopSettingsStore = create<DesktopSettingsState>((set, get) => ({
    minimizeToTray: getStoredBoolean(MINIMIZE_TO_TRAY_STORAGE_KEY, false),
    closeToTray: getStoredBoolean(CLOSE_TO_TRAY_STORAGE_KEY, false),
    voiceInputPauseEnabled: getStoredBoolean(VOICE_INPUT_PAUSE_STORAGE_KEY, false),
    preventDisplaySleepDuringPlayback: getStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY, false),
    modSystemEnabled: getStoredBoolean(MOD_SYSTEM_ENABLED_STORAGE_KEY, true),
    modCommunityEnabled: false,
    hideTaskbarIcon: getStoredBoolean(HIDE_TASKBAR_ICON_STORAGE_KEY, false),
    hideRemoteControlTaskbarIcon: getStoredBoolean(REMOTE_CONTROL_SKIP_TASKBAR_STORAGE_KEY, false),
    hideRemoteControlTitlebar: getStoredBoolean(REMOTE_CONTROL_HIDE_TITLEBAR_STORAGE_KEY, false),
    remoteControlClickThrough: getStoredBoolean(REMOTE_CONTROL_CLICK_THROUGH_STORAGE_KEY, false),
    remoteControlExpandCover: getStoredBoolean(REMOTE_CONTROL_EXPAND_COVER_STORAGE_KEY, true),
    remoteControlTextShade: getStoredBoolean(REMOTE_CONTROL_TEXT_SHADE_STORAGE_KEY, false),
    remoteControlLyricLayout: parseRemoteLyricLayout(getStoredString(REMOTE_CONTROL_LYRIC_LAYOUT_STORAGE_KEY, '')) ?? DEFAULT_REMOTE_LYRIC_LAYOUT,
    wallpaperMode: getStoredBoolean(WALLPAPER_MODE_STORAGE_KEY, false),
    wallpaperEntryConfirmed: getStoredBoolean(WALLPAPER_ENTRY_CONFIRMED_STORAGE_KEY, false),
    wallpaperEntryConfirmOpen: false,
    wallpaperMacAutohideDock: getStoredBoolean(WALLPAPER_MAC_AUTOHIDE_DOCK_STORAGE_KEY, true),
    openPlayerOnLaunch: getStoredBoolean(OPEN_PLAYER_ON_LAUNCH_STORAGE_KEY, false),
    gpuPreference: readGpuPreference(getStoredString(GPU_PREFERENCE_STORAGE_KEY, 'auto')) ?? 'auto',
    nativeSmtc: getStoredBoolean(NATIVE_SMTC_STORAGE_KEY, false),
    nativeSmtcCoverSize: readNativeSmtcCoverSize(getStoredString(NATIVE_SMTC_COVER_SIZE_STORAGE_KEY, '')) ?? DEFAULT_NATIVE_SMTC_COVER_SIZE,
    backgroundThrottling: getStoredBoolean(BACKGROUND_THROTTLING_STORAGE_KEY, false),
    uiZoomEnabled: getStoredBoolean(UI_ZOOM_ENABLED_STORAGE_KEY, false),
    uiZoomStep: readUiZoomStep(getStoredString(UI_ZOOM_STEP_STORAGE_KEY, '')) ?? DEFAULT_UI_ZOOM_STEP,
    windowAlwaysOnTopSupported: true,
    setDesktopPreferenceSnapshot: (settings) => {
        const patch: Partial<DesktopSettingsState> = {};
        if (typeof settings.MINIMIZE_TO_TRAY === 'boolean') {
            patch.minimizeToTray = settings.MINIMIZE_TO_TRAY;
            setStoredBoolean(MINIMIZE_TO_TRAY_STORAGE_KEY, settings.MINIMIZE_TO_TRAY);
        }
        if (typeof settings.CLOSE_TO_TRAY === 'boolean') {
            patch.closeToTray = settings.CLOSE_TO_TRAY;
            setStoredBoolean(CLOSE_TO_TRAY_STORAGE_KEY, settings.CLOSE_TO_TRAY);
        }
        if (typeof settings.VOICE_INPUT_PAUSE_ENABLED === 'boolean') {
            patch.voiceInputPauseEnabled = settings.VOICE_INPUT_PAUSE_ENABLED;
            setStoredBoolean(VOICE_INPUT_PAUSE_STORAGE_KEY, settings.VOICE_INPUT_PAUSE_ENABLED);
        }
        if (typeof settings.PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK === 'boolean') {
            patch.preventDisplaySleepDuringPlayback = settings.PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK;
            setStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY, settings.PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK);
        }
        if (typeof settings.MOD_SYSTEM_ENABLED === 'boolean') {
            patch.modSystemEnabled = settings.MOD_SYSTEM_ENABLED;
            setStoredBoolean(MOD_SYSTEM_ENABLED_STORAGE_KEY, settings.MOD_SYSTEM_ENABLED);
        }
        if (typeof settings.MOD_COMMUNITY_ENABLED === 'boolean') {
            patch.modCommunityEnabled = settings.MOD_COMMUNITY_ENABLED;
        }
        if (typeof settings.HIDE_TASKBAR_ICON === 'boolean') {
            patch.hideTaskbarIcon = settings.HIDE_TASKBAR_ICON;
            setStoredBoolean(HIDE_TASKBAR_ICON_STORAGE_KEY, settings.HIDE_TASKBAR_ICON);
        }
        if (typeof settings.REMOTE_CONTROL_SKIP_TASKBAR === 'boolean') {
            patch.hideRemoteControlTaskbarIcon = settings.REMOTE_CONTROL_SKIP_TASKBAR;
            setStoredBoolean(REMOTE_CONTROL_SKIP_TASKBAR_STORAGE_KEY, settings.REMOTE_CONTROL_SKIP_TASKBAR);
        }
        if (typeof settings.REMOTE_CONTROL_HIDE_TITLEBAR === 'boolean') {
            patch.hideRemoteControlTitlebar = settings.REMOTE_CONTROL_HIDE_TITLEBAR;
            setStoredBoolean(REMOTE_CONTROL_HIDE_TITLEBAR_STORAGE_KEY, settings.REMOTE_CONTROL_HIDE_TITLEBAR);
        }
        if (typeof settings.REMOTE_CONTROL_CLICK_THROUGH === 'boolean') {
            patch.remoteControlClickThrough = settings.REMOTE_CONTROL_CLICK_THROUGH;
            setStoredBoolean(REMOTE_CONTROL_CLICK_THROUGH_STORAGE_KEY, settings.REMOTE_CONTROL_CLICK_THROUGH);
        }
        if (typeof settings.REMOTE_CONTROL_EXPAND_COVER === 'boolean') {
            patch.remoteControlExpandCover = settings.REMOTE_CONTROL_EXPAND_COVER;
            setStoredBoolean(REMOTE_CONTROL_EXPAND_COVER_STORAGE_KEY, settings.REMOTE_CONTROL_EXPAND_COVER);
        }
        if (typeof settings.REMOTE_CONTROL_TEXT_SHADE === 'boolean') {
            patch.remoteControlTextShade = settings.REMOTE_CONTROL_TEXT_SHADE;
            setStoredBoolean(REMOTE_CONTROL_TEXT_SHADE_STORAGE_KEY, settings.REMOTE_CONTROL_TEXT_SHADE);
        }
        if (typeof settings.wallpaper_mode === 'boolean') {
            patch.wallpaperMode = settings.wallpaper_mode;
            setStoredBoolean(WALLPAPER_MODE_STORAGE_KEY, settings.wallpaper_mode);
        }
        if (typeof settings.wallpaper_entry_confirmed === 'boolean') {
            const confirmed = get().wallpaperEntryConfirmed || settings.wallpaper_entry_confirmed;
            patch.wallpaperEntryConfirmed = confirmed;
            setStoredBoolean(WALLPAPER_ENTRY_CONFIRMED_STORAGE_KEY, confirmed);
        }
        if (typeof settings.wallpaper_mac_autohide_dock === 'boolean') {
            patch.wallpaperMacAutohideDock = settings.wallpaper_mac_autohide_dock;
            setStoredBoolean(WALLPAPER_MAC_AUTOHIDE_DOCK_STORAGE_KEY, settings.wallpaper_mac_autohide_dock);
        }
        const gpuPreference = readGpuPreference(settings.GPU_PREFERENCE);
        if (gpuPreference) {
            patch.gpuPreference = gpuPreference;
            setStoredString(GPU_PREFERENCE_STORAGE_KEY, gpuPreference);
        }
        if (typeof settings.NATIVE_SMTC === 'boolean') {
            patch.nativeSmtc = settings.NATIVE_SMTC;
            setStoredBoolean(NATIVE_SMTC_STORAGE_KEY, settings.NATIVE_SMTC);
        }
        if (typeof settings.BACKGROUND_THROTTLING === 'boolean') {
            patch.backgroundThrottling = settings.BACKGROUND_THROTTLING;
            setStoredBoolean(BACKGROUND_THROTTLING_STORAGE_KEY, settings.BACKGROUND_THROTTLING);
        }
        if (typeof settings.window_always_on_top_supported === 'boolean') {
            patch.windowAlwaysOnTopSupported = settings.window_always_on_top_supported;
        }
        set(patch);
    },
    handleToggleMinimizeToTray: (enable) => {
        setStoredBoolean(MINIMIZE_TO_TRAY_STORAGE_KEY, enable);
        set({ minimizeToTray: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('MINIMIZE_TO_TRAY', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'minimizeToTray' : 'minimizeToTaskbar')),
            channel: `setting:${MINIMIZE_TO_TRAY_STORAGE_KEY}`,
        });
    },
    handleToggleCloseToTray: (enable) => {
        setStoredBoolean(CLOSE_TO_TRAY_STORAGE_KEY, enable);
        set({ closeToTray: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('CLOSE_TO_TRAY', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'closeToTray' : 'closeToQuit')),
            channel: `setting:${CLOSE_TO_TRAY_STORAGE_KEY}`,
        });
    },
    handleToggleVoiceInputPause: (enable) => {
        setStoredBoolean(VOICE_INPUT_PAUSE_STORAGE_KEY, enable);
        set({ voiceInputPauseEnabled: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('VOICE_INPUT_PAUSE_ENABLED', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'voiceInputPauseOn' : 'voiceInputPauseOff')),
            channel: `setting:${VOICE_INPUT_PAUSE_STORAGE_KEY}`,
        });
    },
    // The main process owns the authoritative value: it decides whether any mod
    // is loaded at all, so the switch is persisted there and only mirrored here.
    handleToggleModSystem: (enable) => {
        setStoredBoolean(MOD_SYSTEM_ENABLED_STORAGE_KEY, enable);
        set({ modSystemEnabled: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('MOD_SYSTEM_ENABLED', enable);
        }
    },
    // Straight to the preload bridge, like MOD_SYSTEM_ENABLED's saveSettings: a desktop setting, not mod code.
    handleToggleCommunityMods: async (enable) => {
        const result = await window.electron?.mods?.setCommunityMods?.(enable) ?? { ok: false, error: 'no-electron-bridge' };
        const now = typeof result.enabled === 'boolean' ? result.enabled : get().modCommunityEnabled;
        set({ modCommunityEnabled: now });
        if (!result.ok && result.error !== 'community-declined') {
            setStatusMessage({ type: 'error', text: i18n.t('mods.errors.community-unavailable'), channel: 'setting:MOD_COMMUNITY_ENABLED' });
        }
        return now;
    },
    handleTogglePreventDisplaySleepDuringPlayback: (enable) => {
        setStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY, enable);
        set({ preventDisplaySleepDuringPlayback: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'preventDisplaySleepOn' : 'preventDisplaySleepOff')),
            channel: `setting:${PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY}`,
        });
    },
    handleToggleHideTaskbarIcon: (enable) => {
        setStoredBoolean(HIDE_TASKBAR_ICON_STORAGE_KEY, enable);
        set({ hideTaskbarIcon: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('HIDE_TASKBAR_ICON', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'taskbarHidden' : 'taskbarRestored')),
            channel: `setting:${HIDE_TASKBAR_ICON_STORAGE_KEY}`,
        });
    },
    handleToggleHideRemoteControlTaskbarIcon: (enable) => {
        setStoredBoolean(REMOTE_CONTROL_SKIP_TASKBAR_STORAGE_KEY, enable);
        set({ hideRemoteControlTaskbarIcon: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('REMOTE_CONTROL_SKIP_TASKBAR', enable);
        }
    },
    handleToggleHideRemoteControlTitlebar: (enable) => {
        setStoredBoolean(REMOTE_CONTROL_HIDE_TITLEBAR_STORAGE_KEY, enable);
        set({ hideRemoteControlTitlebar: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('REMOTE_CONTROL_HIDE_TITLEBAR', enable);
        }
    },
    handleToggleRemoteControlClickThrough: (enable) => {
        setStoredBoolean(REMOTE_CONTROL_CLICK_THROUGH_STORAGE_KEY, enable);
        set({ remoteControlClickThrough: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('REMOTE_CONTROL_CLICK_THROUGH', enable);
        }
    },
    handleToggleRemoteControlExpandCover: (enable) => {
        setStoredBoolean(REMOTE_CONTROL_EXPAND_COVER_STORAGE_KEY, enable);
        set({ remoteControlExpandCover: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('REMOTE_CONTROL_EXPAND_COVER', enable);
        }
    },
    handleToggleRemoteControlTextShade: (enable) => {
        setStoredBoolean(REMOTE_CONTROL_TEXT_SHADE_STORAGE_KEY, enable);
        set({ remoteControlTextShade: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('REMOTE_CONTROL_TEXT_SHADE', enable);
        }
    },
    handleSetRemoteControlLyricLayout: (layout) => {
        setStoredString(REMOTE_CONTROL_LYRIC_LAYOUT_STORAGE_KEY, serializeRemoteLyricLayout(layout));
        set({ remoteControlLyricLayout: layout });
    },
    handleToggleWallpaperMode: (enable) => {
        // Entering sinks the window under the desktop and takes the keyboard away, so the first
        // entry asks first. Startup restore never lands here: it arrives through
        // setDesktopPreferenceSnapshot. Cancelling does not consume the warning.
        if (enable && !get().wallpaperMode && !get().wallpaperEntryConfirmed) {
            set({ wallpaperEntryConfirmOpen: true });
            return;
        }
        get().applyWallpaperMode(enable);
    },
    confirmWallpaperEntry: () => {
        // The dialog's buttons stay clickable during its exit animation: a second click, or a
        // Confirm after Cancel, must not apply (or re-apply) the entry.
        if (!get().wallpaperEntryConfirmOpen) {
            return;
        }
        set({ wallpaperEntryConfirmOpen: false });
        get().applyWallpaperMode(true);
    },
    cancelWallpaperEntry: () => {
        set({ wallpaperEntryConfirmOpen: false });
    },
    applyWallpaperMode: (enable) => {
        setStoredBoolean(WALLPAPER_MODE_STORAGE_KEY, enable);
        set({ wallpaperMode: enable });
        if (enable) {
            setStoredBoolean(WALLPAPER_ENTRY_CONFIRMED_STORAGE_KEY, true);
            set({ wallpaperEntryConfirmed: true });
            if (window.electron?.saveSettings) {
                void window.electron.saveSettings('wallpaper_entry_confirmed', true);
            }
        }
        if (window.electron?.saveSettings) {
            // The main process schedules a full relaunch after this IPC returns.
            void window.electron.saveSettings('wallpaper_mode', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'wallpaperModeOn' : 'wallpaperModeOff')),
            channel: `setting:${WALLPAPER_MODE_STORAGE_KEY}`,
        });
    },
    // macOS-only: explicit override for the position-aware Dock auto-hide. The main process applies
    // it live on an already-active wallpaper session; otherwise it takes effect on the next entry.
    handleToggleWallpaperMacAutohideDock: (enable) => {
        setStoredBoolean(WALLPAPER_MAC_AUTOHIDE_DOCK_STORAGE_KEY, enable);
        set({ wallpaperMacAutohideDock: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings(WALLPAPER_MAC_AUTOHIDE_DOCK_STORAGE_KEY, enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'macWallpaperAutohideDockOn' : 'macWallpaperAutohideDockOff')),
            channel: `setting:${WALLPAPER_MAC_AUTOHIDE_DOCK_STORAGE_KEY}`,
        });
    },
    handleToggleOpenPlayerOnLaunch: (enable) => {
        setStoredBoolean(OPEN_PLAYER_ON_LAUNCH_STORAGE_KEY, enable);
        set({ openPlayerOnLaunch: enable });
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'openPlayerOnLaunch' : 'openHomeOnLaunch')),
            channel: `setting:${OPEN_PLAYER_ON_LAUNCH_STORAGE_KEY}`,
        });
    },
    // The main process owns the value: it adds the Chromium switch before the next launch's GPU process starts.
    handleSetGpuPreference: (preference) => {
        if (preference === get().gpuPreference) {
            return;
        }
        setStoredString(GPU_PREFERENCE_STORAGE_KEY, preference);
        set({ gpuPreference: preference });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('GPU_PREFERENCE', preference);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.gpuPreferenceChanged'),
            channel: `setting:${GPU_PREFERENCE_STORAGE_KEY}`,
        });
    },
    // The main process owns the value: it switches Chromium's SMTC off before the next launch.
    handleToggleNativeSmtc: (enable) => {
        if (enable === get().nativeSmtc) {
            return;
        }
        setStoredBoolean(NATIVE_SMTC_STORAGE_KEY, enable);
        set({ nativeSmtc: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('NATIVE_SMTC', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.nativeSmtcChanged'),
            channel: `setting:${NATIVE_SMTC_STORAGE_KEY}`,
        });
    },
    handleSetNativeSmtcCoverSize: (size) => {
        setStoredString(NATIVE_SMTC_COVER_SIZE_STORAGE_KEY, String(size));
        set({ nativeSmtcCoverSize: size });
    },
    // The main process owns the value: it switches the window's throttling and tells the renderer.
    handleToggleBackgroundThrottling: (enable) => {
        setStoredBoolean(BACKGROUND_THROTTLING_STORAGE_KEY, enable);
        set({ backgroundThrottling: enable });
        if (window.electron?.saveSettings) {
            void window.electron.saveSettings('BACKGROUND_THROTTLING', enable);
        }
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'backgroundThrottlingOn' : 'backgroundThrottlingOff')),
            channel: `setting:${BACKGROUND_THROTTLING_STORAGE_KEY}`,
        });
    },
    handleToggleUiZoom: (enable) => {
        applyUiZoom(set, enable, get().uiZoomStep);
    },
    handleSetUiZoomStep: (step) => {
        applyUiZoom(set, true, step);
    },
    handleStepUiZoom: (direction) => {
        const { uiZoomEnabled, uiZoomStep } = get();
        const next = stepUiZoom(uiZoomEnabled, uiZoomStep, direction);
        if (!next) return false;
        applyUiZoom(set, next.enabled, next.step);
        return true;
    },
}));

// 存下开关和挡位，提示现在是多少。页面真正缩放由 services/uiZoomRuntime.ts 订阅这两个值去做。
function applyUiZoom(
    set: (patch: Partial<DesktopSettingsState>) => void,
    enabled: boolean,
    step: UiZoomStep,
) {
    setStoredBoolean(UI_ZOOM_ENABLED_STORAGE_KEY, enabled);
    setStoredString(UI_ZOOM_STEP_STORAGE_KEY, String(step));
    set({ uiZoomEnabled: enabled, uiZoomStep: step });
    setStatusMessage({
        type: 'info',
        text: enabled
            ? i18n.t('notifications.uiZoomChanged', { percent: step })
            : i18n.t('notifications.uiZoomOff'),
        channel: `setting:${UI_ZOOM_STEP_STORAGE_KEY}`,
    });
}

/**
 * The DesktopSettings half of the former settings snapshot, for the surfaces that
 * legitimately edit this whole domain at once. Ordinary consumers select one field instead.
 */
export const selectDesktopSettingsSnapshot = (state: DesktopSettingsState) => ({
    minimizeToTray: state.minimizeToTray,
    closeToTray: state.closeToTray,
    voiceInputPauseEnabled: state.voiceInputPauseEnabled,
    preventDisplaySleepDuringPlayback: state.preventDisplaySleepDuringPlayback,
    modSystemEnabled: state.modSystemEnabled,
    modCommunityEnabled: state.modCommunityEnabled,
    hideTaskbarIcon: state.hideTaskbarIcon,
    hideRemoteControlTaskbarIcon: state.hideRemoteControlTaskbarIcon,
    hideRemoteControlTitlebar: state.hideRemoteControlTitlebar,
    remoteControlClickThrough: state.remoteControlClickThrough,
    remoteControlExpandCover: state.remoteControlExpandCover,
    remoteControlTextShade: state.remoteControlTextShade,
    wallpaperMode: state.wallpaperMode,
    wallpaperMacAutohideDock: state.wallpaperMacAutohideDock,
    openPlayerOnLaunch: state.openPlayerOnLaunch,
    handleToggleMinimizeToTray: state.handleToggleMinimizeToTray,
    handleToggleCloseToTray: state.handleToggleCloseToTray,
    handleToggleVoiceInputPause: state.handleToggleVoiceInputPause,
    handleToggleModSystem: state.handleToggleModSystem,
    handleTogglePreventDisplaySleepDuringPlayback: state.handleTogglePreventDisplaySleepDuringPlayback,
    handleToggleHideTaskbarIcon: state.handleToggleHideTaskbarIcon,
    handleToggleHideRemoteControlTaskbarIcon: state.handleToggleHideRemoteControlTaskbarIcon,
    handleToggleHideRemoteControlTitlebar: state.handleToggleHideRemoteControlTitlebar,
    handleToggleRemoteControlClickThrough: state.handleToggleRemoteControlClickThrough,
    handleToggleRemoteControlExpandCover: state.handleToggleRemoteControlExpandCover,
    handleToggleRemoteControlTextShade: state.handleToggleRemoteControlTextShade,
    handleToggleWallpaperMode: state.handleToggleWallpaperMode,
    handleToggleWallpaperMacAutohideDock: state.handleToggleWallpaperMacAutohideDock,
    handleToggleOpenPlayerOnLaunch: state.handleToggleOpenPlayerOnLaunch,
    setDesktopPreferenceSnapshot: state.setDesktopPreferenceSnapshot,
});
