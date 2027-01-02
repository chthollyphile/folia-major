import type { CommandPaletteContext } from '../../command-palette/types';
import type { LyricStaffPolicy } from '../../../utils/lyrics/staffCreditsPolicy';
import type { ThemeGenerationSource } from '../../../services/themePreferences';
import { useThemeSettingsStore } from '../../../stores/useThemeSettingsStore';
import { useAudioSettingsStore, isPlaybackReportEnabled } from '../../../stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '../../../stores/useAutomixSettingsStore';
import { useStemMixerStore } from '../../../stores/useStemMixerStore';
import { stemMixerDeviceBlock } from '../../../services/stemMixer/stemMixerAvailability';
import { useHifiSettingsStore } from '../../../stores/useHifiSettingsStore';
import { hifiEngine, useHifiEngineStore } from '../../../services/hifi/hifiEngine';
import { HIFI_PLATFORM } from '../../modal/settings/pages/hifi/options';
import { canOfferRuntimeDownload, isRuntimeInstalling } from '../../modal/settings/pages/hifi/runtimeState';
import { useDesktopSettingsStore } from '../../../stores/useDesktopSettingsStore';
import { useLocalLibrarySettingsStore } from '../../../stores/useLocalLibrarySettingsStore';
import { isLocalLibraryAutoScanSupported } from '../../../services/localLibraryAutoScan';
import { canFillMissingLocalMetadata, fillAllMissingLocalMetadata } from '../../../services/localMetadataFill';
import { useLocalLibraryRestoreRequestStore } from '../../modal/settings/pages/localLibrary/useLocalLibraryRestoreRequestStore';
import { isPlaybackReportOffered, isPlaybackReportReady, getPlaybackReportSettingProviderId } from '../../../services/onlineMusic/playbackReportGate';
import { useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { useLyricFallbackSettingsStore } from '../../../stores/useLyricFallbackSettingsStore';
import { useGridViewSettingsStore } from '../../../stores/useGridViewSettingsStore';
import { useLatticeSettingsStore } from '../../../stores/useLatticeSettingsStore';
import { useMotionSettingsStore } from '../../../stores/useMotionSettingsStore';
import { usePlaybackEntryViewStore } from '../../../stores/usePlaybackEntryViewStore';
import { hasLibrarySuiteChoice } from '../../../library/registry';
import { chooseLibrarySuite, getActiveLibrarySuiteId, listLibrarySuiteOptions } from '../../../library/app/librarySuiteChoice';
import { isBravaisLibraryActive } from '../../../library/app/bravaisLibraryActive';
import { isGridLibraryActive } from '../../../library/app/gridLibraryActive';
import { useLibraryWallLookStore } from '../../../stores/useLibraryWallLookStore';
import { usePonderStore } from '../../../stores/usePonderStore';
import { useHomeLayoutSettingsStore } from '../../../stores/useHomeLayoutSettingsStore';
import { usePlayerChromeSettingsStore } from '../../../stores/usePlayerChromeSettingsStore';
import { useSettingsModalStore } from '../../../stores/useSettingsModalStore';
import { useStageSettingsStore } from '../../../stores/useStageSettingsStore';
import { useSleepTimerStore } from '../../../stores/useSleepTimerStore';
import { useTypographySettingsStore } from '../../../stores/useTypographySettingsStore';
import { useThemeQuickEditorStore } from '../../../stores/useThemeQuickEditorStore';
import { usePlayerBottomBarLayoutStore } from '../../../stores/usePlayerBottomBarLayoutStore';
import type { SongResult } from '../../../types';
import { cycleSubtitleContentMode } from '../../../utils/lyrics/alternateText';
import { withRemoteLyricPairs } from '../../../utils/remoteLyricLayout';

// src/components/app/command-palette-context/buildSettingsCommandContext.ts
// The `settings` namespace of the palette context.
//
// Reads the domain stores itself rather than being handed ~46 value+setter pairs by App.tsx.
// The toggles call the stores' own handleToggle* — the builder used to re-implement each flip as
// `() => setX(!x)`, which is what forced App.tsx to pass both halves of every boolean.

/** The few members that genuinely live in App.tsx rather than in a store. */
export type SettingsCommandContextDeps = {
    currentSong: SongResult | null;
    /** Wraps the Electron transparent-window handoff, not just the stored boolean. */
    toggleTransparentBackground: () => void;
    toggleDaylightMode: () => void;
    /** Both compose handleSaveLyricFilterPattern; neither is a plain store setter. */
    cycleLyricStaffPolicy: () => void;
    cycleLyricStaffAbsorbMode: () => void;
    canGenerateAITheme: boolean;
    isGeneratingTheme: boolean;
    generateAITheme: () => void;
    themeGenerationSource: ThemeGenerationSource;
    setThemeGenerationSource: (source: ThemeGenerationSource) => void;
    voiceInputPauseSupported: boolean;
    /** A getter: the answer changes when a model download finishes, with nothing re-rendering. */
    canUseTransitionPerformance: () => boolean;
};

export const buildSettingsCommandContext = (
    deps: SettingsCommandContextDeps,
): CommandPaletteContext['settings'] => {
    const typography = useTypographySettingsStore.getState();
    const chrome = usePlayerChromeSettingsStore.getState();
    const desktop = useDesktopSettingsStore.getState();
    const audio = useAudioSettingsStore.getState();
    const automix = useAutomixSettingsStore.getState();
    const sleepTimer = useSleepTimerStore.getState();
    const modal = useSettingsModalStore.getState();
    const themeQuickEditor = useThemeQuickEditorStore.getState();
    const lattice = useLatticeSettingsStore.getState();
    const entryView = usePlaybackEntryViewStore.getState();
    const ponder = usePonderStore.getState();

    return {
        openSettings: modal.openSettings,
        setAppLanguagePreference: modal.handleSetAppLanguagePreference,
        toggleTransparentBackground: deps.toggleTransparentBackground,
        toggleDaylightMode: deps.toggleDaylightMode,
        toggleBottomSubtitleOverlay: () => typography.handleToggleHidePlayerTranslationSubtitle(
            !useTypographySettingsStore.getState().hidePlayerTranslationSubtitle,
        ),
        subtitleContentMode: typography.subtitleContentMode,
        cycleSubtitleContentMode: () => typography.handleSetSubtitleContentMode(
            cycleSubtitleContentMode(useTypographySettingsStore.getState().subtitleContentMode),
        ),
        toggleSubtitleOverlayBackground: () => typography.handleToggleSubtitleOverlayBackground(
            !useTypographySettingsStore.getState().subtitleOverlayBackground,
        ),
        playbackEntryView: entryView.playbackEntryView,
        setPlaybackEntryView: entryView.setPlaybackEntryView,
        librarySuiteOptions: listLibrarySuiteOptions,
        activeLibrarySuite: getActiveLibrarySuiteId,
        canChooseLibrarySuite: hasLibrarySuiteChoice,
        chooseLibrarySuite,
        // bravais 的透光偏好：与设置分区同一个谓词；值与 setter 都现读 store（面板开着时也会变）。
        isLibraryWallLookAvailable: isBravaisLibraryActive,
        // 只有网格界面读的设置（首页卡片、网格卡片、海报墙按钮）：与设置页同一个谓词。
        isGridLibraryActive,
        libraryWallLook: () => useLibraryWallLookStore.getState().look,
        setLibraryWallLook: look => useLibraryWallLookStore.getState().setLook(look),
        libraryWallWindowsPerBlock: () => useLibraryWallLookStore.getState().windowsPerBlock,
        setLibraryWallWindowsPerBlock: windowsPerBlock => useLibraryWallLookStore.getState().setWindowsPerBlock(windowsPerBlock),
        toggleLibraryWallHomeFinite: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setHomeFinite(!wall.homeFinite);
        },
        toggleLibraryWallHomeWideSeam: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setHomeWideSeam(!wall.homeWideSeam);
        },
        toggleLibraryWallStackEdges: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setCollectionStackEdges(!wall.collectionStackEdges);
        },
        toggleLibraryWallCollectionTilt: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setCollectionTilt(!wall.collectionTilt);
        },
        libraryWallSeamClear: () => useLibraryWallLookStore.getState().seamClear,
        toggleLibraryWallSeamClear: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setSeamClear(!wall.seamClear);
        },
        libraryWallSeamStyle: () => useLibraryWallLookStore.getState().seamStyle,
        setLibraryWallSeamStyle: style => useLibraryWallLookStore.getState().setSeamStyle(style),
        toggleLibraryWallBackdropLyrics: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setBackdropLyrics(!wall.backdropLyrics);
        },
        toggleLibraryWallBackdropBlur: () => {
            const wall = useLibraryWallLookStore.getState();
            wall.setBackdropBlur(!wall.backdropBlur);
        },
        libraryWallSeamDirection: () => useLibraryWallLookStore.getState().seamDirection,
        setLibraryWallSeamDirection: direction => useLibraryWallLookStore.getState().setSeamDirection(direction),
        ponderHintVisibility: ponder.ponderHintVisibility,
        setPonderHintVisibility: ponder.setPonderHintVisibility,
        togglePonderTouchButton: () => {
            const state = usePonderStore.getState();
            state.setShowPonderTouchButton(!state.showPonderTouchButton);
        },
        toggleRememberHomeCardPosition: () => {
            const home = useHomeLayoutSettingsStore.getState();
            home.handleToggleRememberHomeCardPosition(!home.rememberHomeCardPosition);
        },
        startPlayerBottomBarPositioning: usePlayerBottomBarLayoutStore.getState().requestPositioning,
        canStartPlayerBottomBarPositioning: Boolean(deps.currentSong) && !chrome.hidePlayerProgressBar,
        toggleAlwaysShowPlayerBackButton: () => chrome.handleToggleAlwaysShowPlayerBackButton(
            !usePlayerChromeSettingsStore.getState().alwaysShowPlayerBackButton,
        ),
        toggleGridViewFullBleedCover: () => useGridViewSettingsStore.getState().handleToggleGridViewFullBleedCover(
            !useGridViewSettingsStore.getState().gridViewFullBleedCover,
        ),
        toggleGridViewSquareCards: () => useGridViewSettingsStore.getState().handleToggleGridViewSquareCards(
            !useGridViewSettingsStore.getState().gridViewSquareCards,
        ),
        canUseGridViewSquareCards: () => useGridViewSettingsStore.getState().gridViewFullBleedCover,
        toggleLatticeRadioHideUpcoming: () => useLatticeSettingsStore.getState().handleToggleLatticeRadioHideUpcoming(
            !useLatticeSettingsStore.getState().latticeRadioHideUpcoming,
        ),
        toggleLatticeWallForm: () => useLatticeSettingsStore.getState().handleSetLatticeWallForm(
            useLatticeSettingsStore.getState().latticeWallForm === 'radio' ? 'poster' : 'radio',
        ),
        toggleLatticeVignette: () => useLatticeSettingsStore.getState().handleToggleLatticeVignette(
            !useLatticeSettingsStore.getState().latticeVignette,
        ),
        toggleLatticeBadgeCurrentOnly: () => useLatticeSettingsStore.getState().handleToggleLatticeBadgeCurrentOnly(
            !useLatticeSettingsStore.getState().latticeBadgeCurrentOnly,
        ),
        toggleReduceLatticeMotion: () => {
            const motion = useMotionSettingsStore.getState();
            motion.handleToggleReducedMotionSurface('lattice', !motion.reducedMotionSurfaces.lattice);
        },
        toggleFollowSystemReducedMotion: () => {
            const motion = useMotionSettingsStore.getState();
            motion.handleToggleFollowSystemReducedMotion(!motion.followSystemReducedMotion);
        },
        toggleLatticeAutoFocusOnSongChange: () => useLatticeSettingsStore.getState().handleToggleAutoFocusOnSongChange(
            !useLatticeSettingsStore.getState().autoFocusOnSongChange,
        ),
        latticePosterTintEnabled: lattice.latticePosterTintEnabled,
        latticePosterTintUseCustomColor: lattice.latticePosterTintUseCustomColor,
        latticePosterTintColor: lattice.latticePosterTintColor,
        latticePosterTintIntensity: lattice.latticePosterTintIntensity,
        setLatticePosterTintEnabled: lattice.handleToggleLatticePosterTint,
        setLatticePosterTintUseCustomColor: lattice.handleToggleLatticePosterTintCustomColor,
        setLatticePosterTintColor: lattice.handleSetLatticePosterTintColor,
        setLatticePosterTintIntensity: lattice.handleSetLatticePosterTintIntensity,
        toggleAlwaysShowTrackSwitchButtons: () => chrome.handleToggleAlwaysShowTrackSwitchButtons(
            !usePlayerChromeSettingsStore.getState().alwaysShowTrackSwitchButtons,
        ),
        toggleAlwaysShowMainWindowTitlebar: () => chrome.handleToggleAlwaysShowMainWindowTitlebar(
            !usePlayerChromeSettingsStore.getState().alwaysShowMainWindowTitlebar,
        ),
        toggleTitlebarSide: () => {
            const current = usePlayerChromeSettingsStore.getState();
            current.handleSetTitlebarSide(current.titlebarSide === 'left' ? 'right' : 'left');
        },
        toggleProgressBarChorusMarker: () => chrome.handleToggleProgressBarChorusMarker(
            !usePlayerChromeSettingsStore.getState().progressBarChorusMarker,
        ),
        togglePlayerHeaderBlur: () => chrome.handleTogglePlayerHeaderBlur(
            !usePlayerChromeSettingsStore.getState().playerHeaderBlur,
        ),
        toggleHideFullscreenButton: () => chrome.handleToggleHideFullscreenButton(
            !usePlayerChromeSettingsStore.getState().hideFullscreenButton,
        ),
        toggleNativeMacFullscreenButton: () => chrome.handleToggleNativeMacFullscreenButton(
            !usePlayerChromeSettingsStore.getState().useNativeMacFullscreenButton,
        ),
        toggleNativeMacTrafficLights: () => chrome.handleToggleNativeMacTrafficLights(
            !usePlayerChromeSettingsStore.getState().useNativeMacTrafficLights,
        ),
        toggleAutoHideCursorWithPlayerChrome: () => chrome.handleToggleAutoHideCursorWithPlayerChrome(
            !usePlayerChromeSettingsStore.getState().autoHideCursorWithPlayerChrome,
        ),
        toggleHideCursorWhenIdle: () => chrome.handleToggleHideCursorWhenIdle(
            !usePlayerChromeSettingsStore.getState().hideCursorWhenIdle,
        ),
        toggleAutoPlayOnLaunch: () => audio.handleToggleAutoPlayOnLaunch(
            !useAudioSettingsStore.getState().autoPlayOnLaunch,
        ),
        toggleTranscodeFallback: () => audio.handleToggleTranscodeFallback(
            !useAudioSettingsStore.getState().enableTranscodeFallback,
        ),
        togglePlaybackFade: () => audio.handleTogglePlaybackFade(
            !useAudioSettingsStore.getState().playbackFadeEnabled,
        ),
        toggleAutoSkipUnplayable: () => audio.handleToggleAutoSkipUnplayable(
            !useAudioSettingsStore.getState().autoSkipUnplayable,
        ),
        toggleShuffleRoundNoRepeat: () => audio.handleToggleShuffleRoundNoRepeat(
            !useAudioSettingsStore.getState().shuffleRoundNoRepeat,
        ),
        toggleTrackClickFilteredQueue: () => {
            const state = useAudioSettingsStore.getState();
            state.handleToggleTrackClickPlaysFilteredOnly(!state.trackClickPlaysFilteredOnly);
        },
        canAutoScanLocalLibrary: isLocalLibraryAutoScanSupported,
        toggleLocalLibraryAutoScan: () => useLocalLibrarySettingsStore.getState().toggleAutoScan(),
        toggleLocalLibraryAutoMatch: key => useLocalLibrarySettingsStore.getState().toggleAutoMatchSetting(key),
        canFillMissingLocalMetadata,
        fillMissingLocalMetadata: fillAllMissingLocalMetadata,
        requestRestoreLocalMetadata: () => {
            useLocalLibraryRestoreRequestStore.getState().request();
            modal.openSettings('options', 'localLibrary', null, 'localLibraryOnlineFill');
        },
        canReportPlayback: () => isPlaybackReportReady(),
        offersPlaybackReport: () => isPlaybackReportOffered(),
        // The setting of the source that takes reports (stored per source, Folium 2.0 S1).
        togglePlaybackReport: () => {
            const providerId = getPlaybackReportSettingProviderId();
            if (providerId) audio.handleSetPlaybackReport(providerId, !isPlaybackReportEnabled(useAudioSettingsStore.getState(), providerId));
        },
        toggleAutoAiLyricSegmentation: () => {
            const lyric = useLyricSettingsStore.getState();
            lyric.handleToggleAutoAiLyricSegmentation(!lyric.autoAiLyricSegmentation);
        },
        toggleKeepProviderWordTiming: () => {
            const lyric = useLyricSettingsStore.getState();
            lyric.handleToggleKeepProviderWordTiming(!lyric.keepProviderWordTiming);
        },
        toggleLyricFallback: () => useLyricFallbackSettingsStore.getState().toggleEnabled(),
        voiceInputPauseSupported: deps.voiceInputPauseSupported,
        modSystemEnabled: desktop.modSystemEnabled,
        toggleCommunityMods: () => {
            void desktop.handleToggleCommunityMods(!useDesktopSettingsStore.getState().modCommunityEnabled);
        },
        toggleVoiceInputPause: () => desktop.handleToggleVoiceInputPause(
            !useDesktopSettingsStore.getState().voiceInputPauseEnabled,
        ),
        togglePreventDisplaySleepDuringPlayback: () => desktop.handleTogglePreventDisplaySleepDuringPlayback(
            !useDesktopSettingsStore.getState().preventDisplaySleepDuringPlayback,
        ),
        toggleBackgroundThrottling: () => desktop.handleToggleBackgroundThrottling(
            !useDesktopSettingsStore.getState().backgroundThrottling,
        ),
        toggleUiZoom: () => desktop.handleToggleUiZoom(
            !useDesktopSettingsStore.getState().uiZoomEnabled,
        ),
        stepUiZoom: direction => desktop.handleStepUiZoom(direction),
        toggleWallpaperMode: () => desktop.handleToggleWallpaperMode(
            !useDesktopSettingsStore.getState().wallpaperMode,
        ),
        toggleCloseToTray: () => desktop.handleToggleCloseToTray(
            !useDesktopSettingsStore.getState().closeToTray,
        ),
        toggleHideRemoteControlTitlebar: () => desktop.handleToggleHideRemoteControlTitlebar(
            !useDesktopSettingsStore.getState().hideRemoteControlTitlebar,
        ),
        toggleRemoteControlExpandCover: () => desktop.handleToggleRemoteControlExpandCover(
            !useDesktopSettingsStore.getState().remoteControlExpandCover,
        ),
        toggleRemoteControlTextShade: () => desktop.handleToggleRemoteControlTextShade(
            !useDesktopSettingsStore.getState().remoteControlTextShade,
        ),
        toggleRemoteLyricPairs: () => {
            const layout = useDesktopSettingsStore.getState().remoteControlLyricLayout;
            desktop.handleSetRemoteControlLyricLayout(withRemoteLyricPairs(layout, layout.pairs === 2 ? 1 : 2));
        },
        unlockRemoteControl: () => desktop.handleToggleRemoteControlClickThrough(false),
        toggleObsKeepMainWindowAnimation: () => useStageSettingsStore.getState().handleToggleObsKeepMainWindowAnimation(
            !useStageSettingsStore.getState().obsKeepMainWindowAnimation,
        ),
        toggleTrackCardInObs: () => useStageSettingsStore.getState().handleToggleStageTrackPillInObs(
            !useStageSettingsStore.getState().stageTrackPillInObs,
        ),
        toggleWallpaperMacAutohideDock: () => desktop.handleToggleWallpaperMacAutohideDock(
            !useDesktopSettingsStore.getState().wallpaperMacAutohideDock,
        ),
        gpuPreference: () => useDesktopSettingsStore.getState().gpuPreference,
        setGpuPreference: desktop.handleSetGpuPreference,
        toggleNativeSmtc: () => desktop.handleToggleNativeSmtc(
            !useDesktopSettingsStore.getState().nativeSmtc,
        ),
        nativeSmtcEnabled: () => useDesktopSettingsStore.getState().nativeSmtc,
        nativeSmtcCoverSize: () => useDesktopSettingsStore.getState().nativeSmtcCoverSize,
        setNativeSmtcCoverSize: desktop.handleSetNativeSmtcCoverSize,
        sleepTimerEnabled: sleepTimer.sleepTimerEnabled,
        setSleepTimerEnabled: sleepTimer.handleToggleSleepTimer,
        sleepTimerHours: sleepTimer.sleepTimerHours,
        setSleepTimerHours: sleepTimer.handleSetSleepTimerHours,
        sleepTimerMinutes: sleepTimer.sleepTimerMinutes,
        setSleepTimerMinutes: sleepTimer.handleSetSleepTimerMinutes,
        sleepTimerDeadlineMs: sleepTimer.sleepTimerDeadlineMs,
        canGenerateAITheme: deps.canGenerateAITheme,
        isGeneratingTheme: deps.isGeneratingTheme,
        generateAITheme: deps.generateAITheme,
        openThemeQuickEditor: themeQuickEditor.openEditor,
        canOpenThemeQuickEditor: themeQuickEditor.canOpenEditor,
        themeGenerationSource: deps.themeGenerationSource,
        canSelectAiThemeSource: () => useThemeSettingsStore.getState().aiApiKeyStatus === 'configured',
        setThemeGenerationSource: deps.setThemeGenerationSource,
        lyricStaffPolicy: useLyricSettingsStore.getState().lyricStaffPolicy,
        cycleLyricStaffPolicy: deps.cycleLyricStaffPolicy,
        lyricStaffAbsorbMode: useLyricSettingsStore.getState().lyricStaffAbsorbMode,
        cycleLyricStaffAbsorbMode: deps.cycleLyricStaffAbsorbMode,
        automixEnabled: automix.automixEnabled,
        transitionMode: automix.transitionMode,
        transitionPerformance: automix.transitionPerformance,
        toggleAutomix: () => automix.handleToggleAutomix(!useAutomixSettingsStore.getState().automixEnabled),
        setTransitionMode: automix.handleSetTransitionMode,
        toggleTransitionPerformance: () => automix.handleToggleTransitionPerformance(
            !useAutomixSettingsStore.getState().transitionPerformance,
        ),
        canUseTransitionPerformance: deps.canUseTransitionPerformance,
        toggleStemMixer: () => {
            const mixer = useStemMixerStore.getState();
            mixer.handleToggleStemMixer(!mixer.stemMixerEnabled);
        },
        applyStemMixerPreset: (preset) => {
            const mixer = useStemMixerStore.getState();
            mixer.handleApplyStemMixerPreset(preset);
            // 原样不用开：开了也只是透传。
            if (!mixer.stemMixerEnabled && preset !== 'reset') mixer.handleToggleStemMixer(true);
        },
        canUseStemMixer: () => stemMixerDeviceBlock() === null,
        // Read at the press, like the settings page: none of these rebuild the context.
        isHifiSupported: () => useHifiEngineStore.getState().supported,
        isHifiEnabled: () => useHifiSettingsStore.getState().enabled,
        isHifiVolumeConfirmed: () => useHifiSettingsStore.getState().volumeConfirmed,
        setHifiEnabled: enabled => useHifiSettingsStore.getState().setEnabled(enabled),
        toggleHifiExclusive: () => {
            const hifi = useHifiSettingsStore.getState();
            hifi.setExclusive(!hifi.exclusive);
        },
        toggleHifiNavidrome: () => {
            const hifi = useHifiSettingsStore.getState();
            hifi.setNavidrome(!hifi.navidrome);
        },
        toggleHifiSoftwareVolume: () => {
            const hifi = useHifiSettingsStore.getState();
            hifi.setSoftwareVolume(!hifi.softwareVolume);
        },
        // The HiFi page's runtime row asks the same questions (runtimeState.ts).
        canRedetectHifiRuntime: () => {
            const engine = useHifiEngineStore.getState();
            return engine.supported && !isRuntimeInstalling(engine.runtime, engine.installProgress);
        },
        redetectHifiRuntime: () => hifiEngine.detect(),
        canInstallHifiRuntime: () => {
            const engine = useHifiEngineStore.getState();
            return engine.supported && canOfferRuntimeDownload(engine.runtime, engine.installProgress, HIFI_PLATFORM);
        },
        installHifiRuntime: () => hifiEngine.install(),
    };
};
