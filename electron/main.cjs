const { app, BrowserWindow, globalShortcut, ipcMain, session, screen, dialog, shell, nativeImage, webContents: electronWebContents, Menu, Tray, nativeTheme, powerSaveBlocker, safeStorage, protocol, crashReporter, net: electronNet } = require('electron');
// 必须先于其它模块加载：TEMP / TMP 里没展开的 %USERPROFILE% 会让 os.tmpdir() 变成相对路径（#690）。
for (const repair of require('./tempDirEnvironment.cjs').repairTempDirEnvironment()) {
  console.warn(`[TempDir] expanded ${repair.key}: ${repair.from} -> ${repair.to}`);
}
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const Store = require('electron-store').default || require('electron-store');
const crypto = require('crypto');
const { createStageApi } = require('./stageApi.cjs');
const { resolveStageConnectionFilePath } = require('./stageConnectionFile.cjs');
const { MAIN_WINDOW_CLICK_THROUGH_UNLOCK_HOTSPOT, isCursorInsideUnlockHotspot, createUnlockHoverRequests, resolveUnlockHotspot } = require('./mainWindowClickThrough.cjs');
const { shouldHideToTrayOnClose } = require('./closeToTray.cjs');
const { shouldRebuildBeforeMacWallpaper, shouldRebuildAfterMacWallpaper } = require('./nativeTrafficLights.cjs');
const { createModSystem } = require('./modSystem/modSystem.cjs');
const { createDesktopLyricFallbackRelay } = require('./lyricFallbackRelay.cjs');
const { resolveNativeFile } = require('./modSystem/nativeFiles.cjs');
const { COMMUNITY_MODS_SETTING_KEY, migrateCommunityModsSetting } = require('./modSystem/communityMods.cjs');
const { MOD_SYSTEM_STORE_NAME, isFreshProfile: judgeFreshProfile } = require('./modSystem/freshProfile.cjs');
const { MOD_PROTOCOL_PRIVILEGED_SCHEME, legacyMediaPrivilegedSchemes } = require('./modSystem/modProtocol.cjs');
const { BUILTIN_LEGACY_MEDIA_SCHEMES } = require('./modSystem/builtinSources.cjs');
const { createWindowPlaybackHandoffStore } = require('./windowPlaybackHandoff.cjs');
const { applyTileMemoryBudget } = require('./tileMemoryBudget.cjs');
const { BACKGROUND_THROTTLING_SETTING_KEY, createBackgroundThrottling } = require('./backgroundThrottling.cjs');
const {
  GPU_PREFERENCE_SETTING_KEY,
  applyGpuPreference,
  createActiveGpuReader,
  logGpuPreference,
  normalizeGpuPreference,
} = require('./gpuPreference.cjs');
const {
  REMOTE_CONTROL_HIDE_TITLEBAR_SETTING_KEY,
  REMOTE_CONTROL_CLICK_THROUGH_SETTING_KEY,
  REMOTE_CONTROL_EXPAND_COVER_SETTING_KEY,
  REMOTE_CONTROL_TEXT_SHADE_SETTING_KEY,
  REMOTE_CONTROL_WINDOW_POSITION_SETTING_KEY,
  readRemoteControlWindowSettings,
  shouldShowRemoteUnlockTrayItem,
  applyRemoteControlMouseIgnore,
} = require('./remoteControlWindowSettings.cjs');
const {
  REMOTE_CONTROL_WINDOW_WIDTH,
  REMOTE_CONTROL_WINDOW_HEIGHT,
  getInitialRemoteControlWindowPosition,
  isPointOverRemoteControlStrip,
  clampRemoteControlWindowX,
  resolveRemoteControlWindowPosition,
  getRemoteControlQueueExpansion,
  getRemoteControlWindowBounds,
  getRemoteControlCardPosition,
} = require('./remoteControlWindowGeometry.cjs');
const wallpaperWatchdogModule = require('./wallpaper/wallpaperWatchdog.cjs');
const { requestWallpaperEntryConfirmation, toggleWallpaperModeFromTray } = require('./wallpaper/wallpaperEntryRequest.cjs');
const windowsWallpaperModule = require('./wallpaper/windowsWallpaperController.cjs');
const { createWindowsWallpaperTargetResolver } = require('./wallpaper/windowsWallpaperTarget.cjs');
const { createWindowsWallpaperMouseInjector } = require('./wallpaper/windowsWallpaperMouse.cjs');
const macWallpaperModule = require('./wallpaper/macWallpaperController.cjs');
const {
  MAX_HIT_PANELS,
  coversWholeWallpaper,
  createMacWallpaperHitPanels,
  readStageManagerDesktop,
  toScreenHitRects,
} = require('./wallpaper/macWallpaperHitPanels.cjs');
const { createMacDesktopClickGuard, isAccessibilityTrusted } = require('./wallpaper/macDesktopClickGuard.cjs');
const { createTextInputOverlay, registerTextInputOverlayIpc } = require('./wallpaper/textInputOverlay.cjs');
const {
  WALLPAPER_DISPLAY_SETTING_KEY,
  normalizeWallpaperDisplayChoice,
  resolveWallpaperDisplay,
  isSameDisplay,
  shouldMoveWallpaper,
  describeWallpaperDisplays,
} = require('./wallpaper/wallpaperDisplay.cjs');
const { createExternalUrlOpener } = require('./externalUrlPolicy.cjs');
const { createSenderGuardedHandler } = require('./ipcAccessGuard.cjs');
const { DEFAULT_DISCORD_APPLICATION_ID, createDiscordPresenceController } = require('./discordPresence.cjs');
const { createVoiceInputPauseMonitor } = require('./voiceInputPause.cjs');
const { createWindowSystemMenuGuard } = require('./windowSystemMenu.cjs');
const {
  isSameAppPage,
  isAllowedMainWindowPermission,
  isTrustedMainWindowRequest: evaluateTrustedMainWindowRequest,
} = require('./mainWindowPermission.cjs');
const { createMacDockMenu } = require('./macDockMenu.cjs');
const { createWindowsThumbar } = require('./windowsThumbar.cjs');
const { createDisplaySleepBlocker } = require('./displaySleepBlocker.cjs');
const { createVideoExportFileWriter } = require('./videoExportFileWriter.cjs');
const { finalizeVideoExportFile } = require('./videoExportMp4.cjs');
const { createExportFfmpegResolver } = require('./alphaExport/exportFfmpeg.cjs');
const { registerAlphaExportIpc } = require('./alphaExport/alphaExportIpc.cjs');
const { createLyricApi } = require('./lyricApi.cjs');
const { createLocalCoverAssetStore, getLocalCoverAssetDirectory } = require('./localCoverAssets.cjs');
const {
  compareVersions,
  getReleaseUrl,
  getUpdateDiscoveryConfig,
  getUpdateProviderConfig,
  resolveReleaseChannel,
} = require('./updateChannels.cjs');
const { discoverUpdateVersion, settleWithin } = require('./updateCheckMirrors.cjs');
const { readNetRequestText } = require('./netRequestText.cjs');
const { bindSafeNetFetch } = require('./safeNetFetch.cjs');

// Electron's net.fetch, except that a status no Response can hold rejects instead of crashing main (safeNetFetch.cjs).
const safeNetFetch = bindSafeNetFetch(electronNet);
const { createUpdateDownloadPhase } = require('./updateDownloadPhase.cjs');
const { describeCachedBlockmapCheck, getUpdaterCacheDir, removeStaleCachedBlockmap } = require('./updateCachedBlockmap.cjs');
const { createUpdateLog } = require('./updateLog.cjs');
const { createSourcePruneLimit, resolveCacheLimit, selectEvictions, sourceCacheEntries, sourceCacheEntryOf } = require('./audioCachePrune.cjs');
const { removeAudioCacheFileOfSize } = require('./audioCacheRemove.cjs');
const { createAnalysisHost } = require('./analysis/host.cjs');
const { createAcousticsHost } = require('./acoustics/host.cjs');
const { steamAudioLibraryPath } = require('./acoustics/phonon.cjs');
const { createSceneScreenHost } = require('./scenes/screenCapture.cjs');
const { createDebugHost, runtimeLine } = require('./debug/debugHost.cjs');
const { createPerfCheckHost } = require('./perfCheck.cjs');
const { createCrashLog, installCrashHandlers, flushPageStorage } = require('./debug/crashLog.cjs');
const { measureLeftovers, removeDownloadedLeftovers } = require('./analysis/modelPaths.cjs');
const { resolveLinuxPasswordStore } = require('./linuxPasswordStore.cjs');
const { resolveLinuxVulkanChoice, logLinuxVulkanChoice } = require('./linuxVulkan.cjs');
const { isWindowAlwaysOnTopSupported, resolveLinuxOzonePlatform } = require('./windowAlwaysOnTopSupport.cjs');
const { createGlobalShortcutController, usesGlobalShortcutsPortal } = require('./globalShortcuts.cjs');
const { createMacFullScreenHideDeferrer, isSkipTaskbarEffective, resolveMainWindowToggle } = require('./mainWindowToggle.cjs');
const { isWindowInFront } = require('./windowInFront.cjs');
const { createTranscodeService } = require('./transcode/service.cjs');
const { TRANSCODE_PROTOCOL_SCHEME } = require('./transcode/protocol.cjs');
const { createMpvRuntime } = require('./hifi/mpvRuntime.cjs');
const { createMpvRuntimeInstaller } = require('./hifi/mpvRuntimeInstaller.cjs');
const { createSourceBridge } = require('./hifi/sourceBridge.cjs');
const { createMpvSession } = require('./hifi/mpvSession.cjs');
const { registerHifiIpc } = require('./hifi/hifiIpc.cjs');
const { createPipewireProbe, collectOwnPids } = require('./hifi/pipewireProbe.cjs');
const { createApprovedMpvPathStore, isReservedHifiSettingKey } = require('./hifi/approvedMpvPath.cjs');
const { registerMprisIpc } = require('./hifi/mpris/mprisIpc.cjs');
const { NATIVE_SMTC_SETTING_KEY, applyNativeSmtcSetting, probeWinrt } = require('./systemMediaControls/nativeSmtcSetting.cjs');
const { registerSmtcIpc } = require('./systemMediaControls/smtcIpc.cjs');
const { sanitizeDualTheme: sanitizeGeneratedDualTheme } = require('../shared/themeSanitizer.cjs');
const {
  aiProviderLabel,
  runAiConnectionTest,
  runAiJsonCompletion,
  runGeminiThemeCompletion,
} = require('./aiTextClient.cjs');
const { registerAiModelDiscovery } = require('./ai/modelDiscoveryIpc.cjs');
const { createAiCredentialStore, isAiCredentialKey, isReservedAiCredentialKey } = require('./aiCredentialStore.cjs');
const {
  SEGMENTATION_GEMINI_SCHEMA,
  SEGMENTATION_JSON_SCHEMA,
  SEGMENTATION_MAX_OUTPUT_TOKENS,
  SEGMENTATION_SCHEMA_NAME,
  buildSegmentationSourcePrompt,
  buildSegmentationSystemPrompt,
  parseSegmentationResponse,
} = require('../shared/lyricSegmentationPrompt.cjs');
const useLinuxGraphicsDebugMode = process.env.ELECTRON_LINUX_PACKAGED_GRAPHICS === 'true';
const isAppImageRuntime =
  process.platform === 'linux' &&
  (Boolean(process.env.APPIMAGE) || Boolean(process.env.APPDIR) || useLinuxGraphicsDebugMode);
const linuxGraphicsMode =
  process.platform !== 'linux'
    ? 'system'
    : (process.env.FOLIA_LINUX_GRAPHICS_MODE || (isAppImageRuntime ? 'swiftshader' : 'system'));

// Every custom scheme must be registered in this one call: each
// registerSchemesAsPrivileged call overwrites the fetch/secure/cors scheme
// command-line switches, so a second call silently strips those privileges
// from the schemes registered earlier.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'folia-cover',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    scheme: TRANSCODE_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  MOD_PROTOCOL_PRIVILEGED_SCHEME,
  // Old media addresses of built-in sources that saved data may still hold (a platform's folia-<id>://): the
  // mod system answers them from the mod's _media routes (builtinSources.cjs's legacyMediaSchemes).
  ...legacyMediaPrivilegedSchemes(BUILTIN_LEGACY_MEDIA_SCHEMES),
]);

// Certificate errors are refused, TLS checks kept everywhere, except where a source declares a host.
app.on('certificate-error', (event, _webContents, requestUrl, error, _certificate, callback) => {
  // Folium 2.0: a running source mod's manifest may name hosts whose certificate name mismatch is accepted
  // (`sources[].certificateExceptions`, listed in its enable confirmation).
  const isDeclaredBySourceMod = (() => {
    try {
      const parsedUrl = new URL(requestUrl);
      return parsedUrl.protocol === 'https:'
        && error === 'net::ERR_CERT_COMMON_NAME_INVALID'
        && Boolean(modSystem?.allowsCertificateException(parsedUrl.hostname));
    } catch {
      return false;
    }
  })();

  if (isDeclaredBySourceMod) {
    event.preventDefault();
    callback(true);
    return;
  }

  callback(false);
});

// Logged once the debug host captures the console, so the decision also reaches the in-app log.
const linuxVulkan = resolveLinuxVulkanChoice({
  ozonePlatform: app.commandLine.getSwitchValue('ozone-platform'),
  graphicsMode: linuxGraphicsMode,
});

// Fix for Arch Linux / Wayland & Vulkan compatibility issues
if (process.platform === 'linux') {
  // Must run before the ready event: Chromium reads the password backend once while initialising
  // OSCrypt, and the default detection leaves unrecognised desktops without any real encryption.
  const linuxPasswordStore = resolveLinuxPasswordStore();
  if (linuxPasswordStore) {
    app.commandLine.appendSwitch('password-store', linuxPasswordStore);
  }

  if (linuxVulkan.enabled) {
    appendChromiumFeature('Vulkan');
  } else {
    app.commandLine.appendSwitch('disable-vulkan');
    appendChromiumFeature('Vulkan', 'disable-features');
  }
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  app.commandLine.appendSwitch('log-level', '3');

  // Native Wayland cannot grab keys, so the global playback shortcuts go through the desktop's
  // GlobalShortcuts portal; the listener binds them in their desktop's settings (globalShortcuts.cjs).
  if (usesGlobalShortcutsPortal({ ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') })) {
    appendChromiumFeature('GlobalShortcutsPortal');
  }

  if (linuxGraphicsMode === 'software') {
    // Hard fallback: safest, but usually slower.
    app.disableHardwareAcceleration();
  } else if (linuxGraphicsMode === 'swiftshader') {
    // AppImage is the only runtime showing broken blur/opacity plus GPU crashes.
    // Prefer software GL here so Chromium keeps its compositor pipeline
    // without relying on the host Vulkan / GPU stack.
    app.commandLine.appendSwitch('use-gl', 'angle');
    app.commandLine.appendSwitch('use-angle', 'swiftshader');
    app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  } else {
    appendChromiumFeature('WaylandWindowDecorations');
  }
}

// Chromium starts the video capture service to enumerate video inputs whenever the renderer calls
// enumerateDevices() -- which the playback settings panel must do to list audio outputs -- and does
// not release it afterwards (crbug 377749384), leaving a utility process and an OS privacy
// indicator behind. This feature adds an idle timer that shuts the video source provider down about
// a minute after the last use.
//
// The flag alone is inert: Chromium only re-checks whether the provider is still needed when a
// device-change subscription is dropped, and enumerating never schedules that check. The renderer
// therefore subscribes to `devicechange` while the device picker is open and unsubscribes when it
// closes, purely to trigger the timer -- see src/hooks/useAudioOutputDevices.ts. Removing that
// subscription re-pins the capture service for the lifetime of the process.
// Pass 'disable-features' as switchName to turn a feature off the same way.
function appendChromiumFeature(featureName, switchName = 'enable-features') {
  // base::CommandLine keeps one value per switch, so a plain appendSwitch would drop features the
  // user passed on the command line, or any appended earlier here.
  const listedFeatures = app.commandLine.getSwitchValue(switchName);
  app.commandLine.appendSwitch(
    switchName,
    listedFeatures ? `${listedFeatures},${featureName}` : featureName,
  );
}

if (process.platform === 'win32' || process.platform === 'darwin') {
  appendChromiumFeature('ReleaseVideoSourceProviderIfNotInUse');
}

// macOS: GPU 加速优化，解决 Intel Mac + AMD 独显在 Retina 屏幕下的渲染卡顿
if (process.platform === 'darwin' && process.arch === 'x64') {
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.commandLine.appendSwitch('use-angle', 'gl');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
}

const store = new Store({ projectName: 'Folia' });
// Read before anything writes either store: a fresh profile (freshProfile.cjs: this config store and the mod-system
// store both empty) is asked which sources it uses on the start prompt (Folium 2.0 plan §5.3, modSystem.cjs) and
// starts with community mods on. One that only lost its config store still has its mod records, and is not fresh.
const isFreshProfile = judgeFreshProfile({
  readConfigStore: () => store,
  readModSystemStore: () => new Store({ name: MOD_SYSTEM_STORE_NAME }),
});
// Folium 2.0: the community mods switch, given once to a profile that has none (communityMods.cjs), before
// anything reads it or the mod system's master switch (on by default from Folium 2.0): on for a fresh profile.
const communityModsMigrated = migrateCommunityModsSetting(store, { freshProfile: isFreshProfile });
if (communityModsMigrated !== null) {
  const why = isFreshProfile ? ' (a fresh profile)' : communityModsMigrated ? ' (the mod system was on)' : '';
  console.info(`[Mods] community mods switch recorded for this profile: ${communityModsMigrated ? 'on' : 'off'}${why}`);
}
// Before ready: the GPU process reads its switches when it starts.
const gpuPreferenceApplied = applyGpuPreference({ app, store });
// Before ready as well (#1506): when Folia registers the Windows SMTC itself, Chromium's own one is switched off.
const nativeSmtcStatus = applyNativeSmtcSetting({ store, appendFeature: appendChromiumFeature, probe: probeWinrt });
const readActiveGpu = createActiveGpuReader(app);
const transcodeService = createTranscodeService({
  app,
  protocol,
  net: { fetch: safeNetFetch },
  onCacheWrite: pruneMediaCache,
});
// HiFi: an mpv child plays local and Navidrome songs bit-perfectly. Main only spawns it, relays the
// main window's commands and pushes state back, with error codes and no text of its own. The
// 127.0.0.1 source bridge starts on the first load, mpv on the first load or device listing.
let hifiIpc = null;
const hifiRuntimeManifest = require('../shared/mpvRuntimeManifest.json');
const getHifiUserDataPath = () => app.getPath('userData');
const hifiSystemVersion = process.platform === 'darwin' ? process.getSystemVersion() : null;
// 原生毛玻璃在 Windows 上靠 Acrylic 背景材质，Windows 11 22H2（build 22621）起才有；更早的系统上
// 存着的开关当作关，免得窗口背景被设成全透明却没有材质（preload 的 nativeBlurSupported 同一判断）。
const NATIVE_BLUR_SUPPORTED = process.platform !== 'win32'
  || Number(String(require('os').release()).split('.')[2]) >= 22621;
const hifiInstaller = createMpvRuntimeInstaller({
  manifest: hifiRuntimeManifest,
  getUserDataPath: getHifiUserDataPath,
  fetchFn: safeNetFetch,
  systemVersion: hifiSystemVersion,
  onProgress: progress => hifiIpc?.broadcastInstallProgress(progress),
});
const hifiRuntime = createMpvRuntime({
  manifest: hifiRuntimeManifest,
  getUserDataPath: getHifiUserDataPath,
  isInstalling: () => hifiInstaller.isInstalling(),
  systemVersion: hifiSystemVersion,
});
const hifiBridge = createSourceBridge({
  http,
  fetchFn: safeNetFetch,
  requestRead: (ownerId, request) => hifiIpc.requestRead(ownerId, request),
  randomBytes: crypto.randomBytes,
});
const hifiSession = createMpvSession({
  resolveRuntime: () => hifiIpc.resolveRuntime(),
  bridge: hifiBridge,
  randomBytes: crypto.randomBytes,
  onState: state => hifiIpc?.broadcastState(state),
  onClock: update => hifiIpc?.broadcastClock(update),
  onError: event => hifiIpc?.broadcastError(event),
});
// The manual mpv path main itself got from the system file dialog. The renderer can only use or
// clear it through hifi:configure, never name a program for main to run. It lives in a file of its
// own under userData/hifi-runtime/, out of the shared store that save-settings writes.
const hifiApprovedMpvPath = createApprovedMpvPathStore({ getUserDataPath: getHifiUserDataPath });
// Linux: what PipeWire reports (pw-dump) about mpv's stream on its way to the device. Only what
// PipeWire says; whether the DAC really gets that rate is for a person to confirm on the hardware.
// Folia's own processes (main plus every Electron child) mark its own streams, such as the web
// engine's.
const hifiOutputProbe = createPipewireProbe({
  getOwnPids: () => collectOwnPids(process.pid, app.getAppMetrics()),
});
hifiIpc = registerHifiIpc({
  ipcMain,
  isTrustedSender: event => isTrustedMainWindowContents(event.sender),
  session: hifiSession,
  runtime: hifiRuntime,
  installer: hifiInstaller,
  outputProbe: hifiOutputProbe,
  dialog,
  getMainWindow: () => mainWindow,
  webContentsFromId: id => electronWebContents.fromId(id),
  getApprovedMpvPath: () => hifiApprovedMpvPath.get(),
  setApprovedMpvPath: value => hifiApprovedMpvPath.set(value),
});
// Linux: while HiFi plays, main registers MPRIS on the session bus itself. A silent keep-alive in
// the page would be a Chromium stream on the same PipeWire device, and PipeWire switches the
// device's sample rate only while nothing else plays on it (#835). Windows and macOS keep the
// keep-alive: their shared outputs never switch rates.
const hifiMpris = process.platform === 'linux'
  ? registerMprisIpc({
    ipcMain,
    isTrustedSender: event => isTrustedMainWindowContents(event.sender),
    getMainWindow: () => mainWindow,
    getArtworkDirectory: () => path.join(app.getPath('userData'), 'mpris-artwork'),
  })
  : null;
// Windows (#1506, opt-in): main registers the SMTC itself (on a hidden window of its own), for the web and the
// HiFi route alike, so other programs get the cover at the chosen size instead of Chromium's 150 px thumbnail.
const nativeSmtc = registerSmtcIpc({
  ipcMain,
  isTrustedSender: event => isTrustedMainWindowContents(event.sender),
  getMainWindow: () => mainWindow,
  status: nativeSmtcStatus,
  nativeImage,
  fetch: safeNetFetch,
});
if (nativeSmtcStatus.active) {
  console.info('[SMTC] Folia registers the system media controls itself; Chromium\'s are off for this run');
}
// Last resort for every way out, app.exit() included: an mpv left behind would keep playing.
process.on('exit', () => hifiSession.killSync());
// AI API keys are sealed with safeStorage instead of sitting in config.json as plaintext, and never
// leave the main process: the renderer only sees AI_API_KEYS_CONFIGURED (#586).
const aiCredentials = createAiCredentialStore({ store, safeStorage });

// --- Desktop wallpaper mode (Wayland layer-shell via windowtolayer / X11 desktop window) ---
// Settings keys follow the existing electron-store key/value chain; values are normalized here in
// the main process so stale or dirty stored values never reach the windowtolayer CLI.
const WALLPAPER_MODE_SETTING_KEY = 'wallpaper_mode';
// Renderer-recorded: the one-time "entering wallpaper mode" warning has been accepted. The tray
// reads it to skip asking the renderer for a confirmation dialog that would not be shown anyway.
const WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY = 'wallpaper_entry_confirmed';
// Windows-only helper switches; both default to on (missing = enabled).
const WALLPAPER_FORWARD_MOUSE_SETTING_KEY = 'wallpaper_forward_mouse';
const WALLPAPER_ZGUARD_SETTING_KEY = 'wallpaper_zguard';
// macOS-only: auto-hide the Dock while a wallpaper session is active. Hiding only ever applies to a
// bottom-edge Dock (side Docks stay untouched); the on/off switch is the override — turning it off
// disables even a bottom Dock. Exiting wallpaper mode or quitting restores the user's original Dock
// state either way.
const WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY = 'wallpaper_mac_autohide_dock';
// Set once Folia has asked macOS for the Accessibility grant (issue #698), so a user who declined
// is not asked again on every launch.
const WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY = 'wallpaper_mac_accessibility_asked';

// Thin wrappers over electron/wallpaper/wallpaperWatchdog.cjs so the call sites across the file keep their
// existing signatures while the predicates stay a single source of truth in the module.
function isWallpaperModeEnabled() {
  return wallpaperWatchdogModule.isWallpaperModeEnabled(store);
}

// Wallpaper mode ships only where the window can be sunk into a desktop layer
// (X11/Wayland/Windows/macOS desktop-level sink); tray/settings surfaces gate on this.
function isWallpaperModeSupportedPlatform() {
  return process.platform === 'linux' || process.platform === 'win32' || process.platform === 'darwin';
}

// X11 wallpaper mode: the main window is a _NET_WM_WINDOW_TYPE_DESKTOP window. It shares the
// desktop layer with the KDE desktop window, and because desktop windows are rendered unredirected
// there is no composited backdrop behind them. Click-through is therefore unavailable there: it
// would let clicks reach the KDE desktop window, which KWin then raises above Folia (both are
// desktop-type, the topmost wins), covering the wallpaper.
function isX11WallpaperMode() {
  return wallpaperWatchdogModule.isX11WallpaperMode({
    platform: process.platform,
    env: process.env,
    store,
  });
}

// The wrapped child keeps FOLIA_WRAPPED_BY_WINDOWTOLAYER=1; it must never wrap itself again.
function isWallpaperWrapped() {
  return wallpaperWatchdogModule.isWallpaperWrapped(process.env);
}

// The binary ships as resources/windowtolayer (built by packaging/linux/build-windowtolayer.mjs).
// FOLIA_WINDOWTOLAYER_PATH overrides it for non-packaged (dev) runs; the dev:electron* scripts
// inject `build/windowtolayer` (produced by `npm run build:windowtolayer`) so wallpaper mode also
// works outside an electron-builder package. A missing binary just disables wallpaper mode.
function resolveWindowToLayerPath() {
  const override = process.env.FOLIA_WINDOWTOLAYER_PATH;
  if (override) {
    return fs.existsSync(override) ? override : null;
  }
  const candidate = path.join(process.resourcesPath, 'windowtolayer');
  return fs.existsSync(candidate) ? candidate : null;
}

// app.exit() does not wait for the pages' storage (localStorage, a sign-in among it) to reach the
// disk: it is asked to be written first (crashLog.cjs `flushPageStorage`). That only asks, so the
// exit is not held. `what` names the exit in the line that says the asking failed.
const exitAfterAskingStorageWritten = (code, what) => {
  try {
    flushPageStorage();
  } catch (error) {
    console.error(`[Wallpaper] Failed to ask for the pages' storage to be written before the ${what}`, error);
  }
  hifiSession.killSync();
  app.exit(code);
};

// Enables wallpaper mode on Wayland: spawn windowtolayer wrapping a fresh Folia child, then the
// old process exits once the wrapper has spawned. Spawn failure (ENOENT/EACCES) arrives on the
// async 'error' event, never as a synchronous throw, so we revert the setting instead of crashing.
function launchWrappedSelf({ onError } = {}) {
  const wtl = resolveWindowToLayerPath();
  if (!wtl) {
    console.warn('[Wallpaper] windowtolayer missing, cannot enable wallpaper mode');
    store.set(WALLPAPER_MODE_SETTING_KEY, false);
    onError?.(new Error('windowtolayer binary is missing'));
    return Promise.resolve('missing');
  }

  return new Promise((resolve) => {
    const child = spawn(wtl, ['--layer=bottom', '--interactivity=all',
      process.execPath, ...process.argv.slice(1)],
      {
        env: { ...process.env, FOLIA_WRAPPED_BY_WINDOWTOLAYER: '1', FOLIA_RELAUNCH: '1' },
        stdio: 'inherit',
      });
    child.once('error', (err) => {
      console.error('[Wallpaper] windowtolayer spawn failed, reverting wallpaper mode', err);
      store.set(WALLPAPER_MODE_SETTING_KEY, false);
      onError?.(err);
      resolve('error');
    });
    child.once('spawn', () => {
      resolve('spawned');
      // app.exit() skips `before-quit`. For the mods' start note this restart is a normal way
      // out: taken up here, or the wrapped copy would find it and ask about a start that failed.
      try {
        modSystem?.noteNormalQuit();
      } catch (error) {
        console.error('[Mods] Failed to take up the start note', error);
      }
      exitAfterAskingStorageWritten(0, 'restart');
    });
  });
}

// Watchdog: liveness probe + recovery-to-normal-window live in electron/wallpaper/wallpaperWatchdog.cjs
// (dependency-injected here so the same logic is unit-testable and simulatable headless).
const wallpaperWatchdog = wallpaperWatchdogModule.createWallpaperWatchdog({
  store,
  env: process.env,
  spawnFn: spawn,
  execPath: () => process.execPath,
  argv: () => process.argv.slice(1),
  getPpid: () => process.ppid,
  // As at the restart above: the pages' storage is asked to be written before app.exit().
  exit: (code) => exitAfterAskingStorageWritten(code, 'relaunch'),
  killFn: process.kill.bind(process),
  probeIntervalMs: 2000,
});

// --- Windows wallpaper mode (WorkerW parenting via folia-wallpaper-helper.exe) ---
// Unlike the Linux paths there is no relaunch: the helper parents the existing window into the
// WorkerW layer at runtime. Mode toggles recreate the window in place with a playback handoff.

// Windows wallpaper mode: the main window is parented below the desktop icons. Click-through
// is refused here as well — after SetParent the clicks never reach the window anyway, so an
// ignore-mouse state would only leave the UI answering clicks that cannot happen.
function isWindowsWallpaperMode() {
  return process.platform === 'win32' && wallpaperWatchdogModule.isWallpaperModeEnabled(store);
}

// Desktop architecture the wallpaper helper last attached to, as reported by its `attached`
// event ('raised' = Win11 24H2+ layered shell view, 'classic' = Win10/early Win11). Persisted
// because it is a per-machine property: the window builder needs it before the first attach.
// A transparent Electron window only keeps presenting after SetParent on the raised desktop —
// on classic the WS_EX_LAYERED redirection surface dies with the re-parent and the wallpaper
// presents black (renderer keeps painting; only the window surface is lost, verified on
// Win10 17763), so classic-mode wallpaper windows are always built opaque.
const WALLPAPER_WINDOWS_ATTACH_MODE_KEY = 'wallpaper_windows_attach_mode';
let wallpaperWindowsAttachMode = store.get(WALLPAPER_WINDOWS_ATTACH_MODE_KEY) === 'raised' ? 'raised' : 'classic';

function isWindowsWallpaperTransparentSupported() {
  return wallpaperWindowsAttachMode === 'raised';
}

// The user preference (TRANSPARENT_PLAYER_BACKGROUND) is independent of what the current
// window can render: wallpaper mode on the classic desktop derives an opaque window. After an
// attach reports a different architecture than the window was built for, bring them back in
// sync with one rebuild. This often lands right after the rebuild that entered wallpaper mode,
// while the new page is still restoring: the playback handoff carries the session on regardless.
function reconcileWindowsWallpaperWindowTransparency() {
  const needsRebuild = () => {
    if (process.platform !== 'win32' || !isWindowsWallpaperMode() || !mainWindow || mainWindow.isDestroyed()) {
      return false;
    }
    const desiredTransparent = isTransparentPlayerBackgroundEnabled() && isWindowsWallpaperTransparentSupported();
    return mainWindow.__wallpaperWindowTransparent !== desiredTransparent;
  };
  if (!needsRebuild()) {
    return;
  }
  void rebuildMainWindowWithPlaybackHandoff('wallpaper window transparency', needsRebuild);
}

// The helper ships as resources/folia-wallpaper-helper.exe (built by
// packaging/windows/build-wallpaper-helper.mjs). FOLIA_WALLPAPER_HELPER_PATH overrides it for
// non-packaged (dev) runs, mirroring FOLIA_WINDOWTOLAYER_PATH. A missing binary just disables
// wallpaper mode (attach reports 'missing' and the renderer learns via wallpaper-mode-changed).
function resolveWallpaperHelperPath() {
  const override = process.env.FOLIA_WALLPAPER_HELPER_PATH;
  if (override) {
    return fs.existsSync(override) ? override : null;
  }
  const candidate = path.join(process.resourcesPath, 'folia-wallpaper-helper.exe');
  return fs.existsSync(candidate) ? candidate : null;
}
function refreshWindowsDesktopWallpaper() {
  if (process.platform !== 'win32') {
    return;
  }
  const helperPath = resolveWallpaperHelperPath();
  if (!helperPath) {
    return;
  }
  try {
    const child = spawn(helperPath, ['refresh'], { stdio: 'ignore', detached: true });
    child.on('error', (err) => {
      console.warn('[WallpaperWin] desktop wallpaper refresh failed:', err.message);
    });
    child.unref();
  } catch (err) {
    console.warn('[WallpaperWin] desktop wallpaper refresh could not be spawned:', err?.message);
  }
}

function getMainWindowNativeHwnd() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return null;
  }
  try {
    const handle = mainWindow.getNativeWindowHandle();
    return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
  } catch {
    return null;
  }
}

// Target display of the wallpaper session: the monitor the wallpaper window fills. Resolution
// order (display chosen in Settings → live ordinary window → session target → WINDOW_BOUNDS →
// primary) lives in electron/wallpaper/windowsWallpaperTarget.cjs.
const windowsWallpaperTarget = createWindowsWallpaperTargetResolver({
  screen,
  getStoredBounds: () => getStoredWindowState().bounds,
  getMainWindow: () => mainWindow,
  getDisplayChoice: () => getWallpaperDisplayChoice(),
});

// Bounds of the display the wallpaper fills. The primary display is the last resort so a window is
// never created with an unusable geometry.
function getWallpaperTargetBounds() {
  return (windowsWallpaperTarget.resolve() ?? screen.getPrimaryDisplay()).bounds;
}

// --- Windows wallpaper mode mouse injection (sendInputEvent) ---
// The helper reports desktop mouse input (move + left button) as JSONL events in *physical* screen
// pixels (it is per-monitor DPI aware, see the helper's main.rs); the injector converts them into
// Chromium's DIP space with screen.screenToDipPoint, makes them window-relative and injects them at
// the Chromium input-pipeline level. Posting WM_MOUSEMOVE/WM_LBUTTONDOWN to the window directly is
// not an option: Chromium arms TrackMouseEvent on the first processed WM_MOUSEMOVE, but the real
// cursor physically sits on the desktop icon layer above the wallpaper window, so the system
// instantly answers WM_MOUSELEAVE and hover is torn down between every forwarded move (measured
// 300–500 enter/leave pairs per second). See electron/wallpaper/windowsWallpaperMouse.cjs.
const windowsWallpaperMouse = createWindowsWallpaperMouseInjector({
  screen,
  getMainWindow: () => mainWindow,
});

// Injects one helper mouse event into the main window's renderer.
function forwardWallpaperMouseInput(event) {
  windowsWallpaperMouse.forward(event);
}

// Helper process lifecycle + heartbeat watchdog + crash-loop breaker. The recovery callbacks
// rebuild the main window when the helper cannot keep it (window destroyed with its WorkerW,
// renderer crash, repeated failures) — degrade clears wallpaper_mode and comes back as a
// normal window without an app relaunch.
const windowsWallpaper = windowsWallpaperModule.createWindowsWallpaperController({
  store,
  helperPath: () => resolveWallpaperHelperPath(),
  getHwnd: getMainWindowNativeHwnd,
  onDegrade: () => {
    refreshWindowsDesktopWallpaper();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
    }
    void rebuildMainWindowWithPlaybackHandoff('wallpaper mode given up');
  },
  onReattachNeeded: () => {
    rebuildWindowsWallpaperSession();
  },
  onAttachMode: (mode) => {
    if (mode !== 'raised' && mode !== 'classic') {
      return;
    }
    if (mode === wallpaperWindowsAttachMode) {
      return;
    }
    wallpaperWindowsAttachMode = mode;
    store.set(WALLPAPER_WINDOWS_ATTACH_MODE_KEY, mode);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
    }
    reconcileWindowsWallpaperWindowTransparency();
  },
  onMouseInput: forwardWallpaperMouseInput,
});

// Renderer crash / WorkerW teardown broke the wallpaper session: attach the helper to a live
// window, or rebuild one first when the Folia window was destroyed together with the WorkerW.
function rebuildWindowsWallpaperSession() {
  if (process.platform !== 'win32' || !isWindowsWallpaperMode()) {
    return;
  }
  windowsWallpaper.killHelper();
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = null;
    createWindow();
  }
  windowsWallpaper.attach();
}

// Runtime change (save-settings IPC): relaunch the whole process so the new mode takes effect.
// The store value is already written by the save-settings handler before this runs.
async function relaunchForWallpaperModeChange(nextEnabled, expectedGeneration = null) {
  // macOS: in-place toggle — the live window is sunk/raised with no relaunch and no window
  // rebuild, so the renderer (and its audio / visualizer state) survives untouched.
  if (process.platform === 'darwin') {
    if (expectedGeneration !== null && expectedGeneration !== wallpaperModeRelaunchGeneration) {
      return;
    }
    if (nextEnabled) {
      // A window whose level was ever touched through Electron's setAlwaysOnTop cannot
      // present simple full screen correctly anymore (measured: content 33pt low, empty
      // menu-bar strip above the wallpaper — sticky for the life of the window). Rebuild
      // it so the entry runs on a fresh window, like the always-correct startup path.
      // 带系统红绿灯的窗口同样重建：壁纸模式要完全无边框的窗口，这时设置已写入，重建出来的就没有红绿灯。
      // 进不去（桥不可用、没有输入监控权限）或还在原生全屏时不重建，见 nativeTrafficLights.cjs。
      const hasLiveWindow = mainWindow && !mainWindow.isDestroyed();
      const wallpaperController = getMacWallpaperController();
      const rebuildForTrafficLights = hasLiveWindow && shouldRebuildBeforeMacWallpaper({
        nativeTrafficLights: mainWindow.__nativeTrafficLights === true,
        canEnterWallpaper: Boolean(wallpaperController && wallpaperController.isAvailable() && wallpaperController.hasPermission()),
        fullscreen: mainWindow.isFullScreen(),
      });
      if (hasLiveWindow && (mainWindow.__macAlwaysOnTopElectronTouched === true || rebuildForTrafficLights)) {
        await rebuildMainWindowForMacWallpaper();
      }
      enterMacWallpaperMode();
    } else {
      exitMacWallpaperMode();
      // 壁纸会话用的是无边框窗口；开着「原生红绿灯」时退出后重建一次，红绿灯才回得来。
      if (mainWindow && !mainWindow.isDestroyed() && shouldRebuildAfterMacWallpaper({
        settingEnabled: readStoredBoolean(USE_NATIVE_MAC_TRAFFIC_LIGHTS_SETTING_KEY, false),
        nativeTrafficLights: mainWindow.__nativeTrafficLights === true,
      })) {
        await rebuildMainWindowForMacWallpaper();
      }
    }
    return;
  }
  // Windows: the window must be RECREATED with the wallpaper option set, not just re-parented.
  // A normal window is built with thickFrame:true; once the helper parents it into the WorkerW,
  // Chromium keeps the client-frame compensation it computed at creation, and the rendered
  // content sits inside a ~10px gap (measured at 150% scaling). Startup with the setting on
  // creates the window borderless (thickFrame:false) and has no gap — so the runtime toggle
  // recreates the window to match, and the playback handoff carries the session across the
  // renderer reload.
  if (process.platform === 'win32') {
    const handoff = await requestWindowPlaybackHandoff();
    if (expectedGeneration !== null && expectedGeneration !== wallpaperModeRelaunchGeneration) {
      return;
    }
    if (!nextEnabled) {
      // Release the helper before its hwnd is destroyed (the recreate path would only kill it).
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const safety = setTimeout(done, 500);
        if (typeof safety?.unref === 'function') {
          safety.unref();
        }
        const hadHelper = windowsWallpaper.detach({
          onDetached: () => {
            clearTimeout(safety);
            done();
          },
        });
        if (!hadHelper) {
          clearTimeout(safety);
          done();
        }
      });
    }
    if (!nextEnabled) {
      // The session is over: the next entry re-derives its monitor from wherever the app window
      // then is, rather than from where this wallpaper session ran.
      windowsWallpaperTarget.clear();
    }
    recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
    return;
  }
  if (nextEnabled) {
    if (isWallpaperWrapped()) {
      return; // already a wallpaper session, nothing to do
    }
    if (Boolean(process.env.WAYLAND_DISPLAY)) {
      void launchWrappedSelf({
        onError: () => {
          setMainWindowClickThroughEnabled(false);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
          }
        },
      });
    } else {
      wallpaperWatchdog.relaunchSelfNormal(); // X11: plain relaunch; the fresh window picks up type:'desktop'
    }
  } else {
    wallpaperWatchdog.relaunchSelfNormal();
  }
}

// Rebuilds the main window before a mac wallpaper entry (or after a session exits) so the
// wallpaper always runs on a window that has never had its level touched through Electron's
// setAlwaysOnTop — such a window cannot present simple full screen correctly anymore
// (measured: content presented 33pt below the window top). The playback handoff carries
// audio/visualizer state across the renderer reload; if wallpaper mode was turned back on
// before the new window is ready, the recreate path re-sinks it.
async function rebuildMainWindowForMacWallpaper() {
  try {
    const handoff = await requestWindowPlaybackHandoff();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
  } catch (error) {
    console.warn('[WallpaperMac] window rebuild for wallpaper failed:', error && error.message);
  }
}

// Coalesce rapid UI toggles into one relaunch. The generation check also prevents a stale
// handoff request from launching an older mode after the user changes the switch again.
function scheduleWallpaperModeRelaunch(nextEnabled) {
  wallpaperModeRelaunchGeneration += 1;
  const generation = wallpaperModeRelaunchGeneration;
  if (wallpaperModeRelaunchTimer) {
    clearTimeout(wallpaperModeRelaunchTimer);
  }

  wallpaperModeRelaunchTimer = setTimeout(async () => {
    wallpaperModeRelaunchTimer = null;
    // Windows detaches/recreates the window in place (no process relaunch); the playback
    // handoff inside keeps the session alive across the renderer reload.
    if (process.platform === 'win32') {
      if (generation !== wallpaperModeRelaunchGeneration) {
        return;
      }
      await relaunchForWallpaperModeChange(nextEnabled, generation);
      return;
    }
    if (process.platform === 'darwin') {
      // macOS switches in place — no handoff, no relaunch; the window is never destroyed.
      if (generation !== wallpaperModeRelaunchGeneration) {
        return;
      }
      await relaunchForWallpaperModeChange(nextEnabled, generation);
      return;
    }
    await requestWindowPlaybackHandoff();
    if (generation !== wallpaperModeRelaunchGeneration) {
      return;
    }
    relaunchForWallpaperModeChange(nextEnabled);
  }, 300);
}

// --- Wallpaper display choice (Settings → Desktop; the rules are in electron/wallpaper/wallpaperDisplay.cjs) ---

// The display the user chose for wallpaper mode; null is the automatic rule.
function getWallpaperDisplayChoice() {
  return normalizeWallpaperDisplayChoice(store.get(WALLPAPER_DISPLAY_SETTING_KEY));
}

// macOS and X11: the chosen display while it is connected, else the primary display, which is
// where the wallpaper went before there was a choice. Windows has its own order
// (windowsWallpaperTarget.cjs).
function getChosenOrPrimaryWallpaperDisplay() {
  const choice = getWallpaperDisplayChoice();
  if (choice) {
    try {
      const chosen = resolveWallpaperDisplay(screen.getAllDisplays(), choice);
      if (chosen) {
        return chosen;
      }
    } catch (error) {
      // The display list is changing; the primary display is the answer for now.
    }
  }
  return screen.getPrimaryDisplay();
}

// X11: { id, bounds } of the display the desktop window was built on, kept to tell later whether
// the wallpaper has to move (applyWallpaperDisplayChoice).
let x11WallpaperDisplay = null;

function getX11WallpaperBounds() {
  const display = getChosenOrPrimaryWallpaperDisplay();
  x11WallpaperDisplay = { id: display.id, bounds: display.bounds };
  return display.bounds;
}

// What the settings page draws: the connected displays, the stored choice, and the display the
// wallpaper is on, or would be on if it were entered now.
function getWallpaperDisplaysState() {
  const choice = getWallpaperDisplayChoice();
  try {
    const active = process.platform === 'win32'
      ? (windowsWallpaperTarget.peek() ?? screen.getPrimaryDisplay())
      : getChosenOrPrimaryWallpaperDisplay();
    return describeWallpaperDisplays({
      displays: screen.getAllDisplays(),
      primaryId: screen.getPrimaryDisplay().id,
      choice,
      active,
    });
  } catch (error) {
    // Screen lookups can throw while the display topology is changing; the change event that
    // follows sends the list again.
    return describeWallpaperDisplays({ displays: [], primaryId: null, choice, active: null });
  }
}

function notifyWallpaperDisplaysChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('wallpaper-displays-changed', getWallpaperDisplaysState());
  }
  // The tray lists the same choice, so it follows every change the settings page is told of.
  refreshTrayMenu();
}

// The tray's copy of the settings row: the same choice, offered under the same rule (more than
// one display, on Windows, macOS or Linux X11; Wayland places the layer itself), and the displays
// named and numbered as the settings map does (left to right, then top to bottom). null when there
// is nothing to choose.
function buildWallpaperDisplayTrayItem(locale) {
  const offered = process.platform === 'win32' || process.platform === 'darwin'
    || (process.platform === 'linux' && !process.env.WAYLAND_DISPLAY);
  if (!offered) {
    return null;
  }
  const state = getWallpaperDisplaysState();
  if (state.displays.length < 2) {
    return null;
  }
  const ordered = [...state.displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  return {
    label: locale.trayWallpaperDisplay,
    submenu: [
      {
        label: locale.trayWallpaperDisplayAuto,
        type: 'radio',
        checked: state.choice === null,
        click: () => setWallpaperDisplayChoice(null),
      },
      ...ordered.map((display, index) => ({
        label: [
          index + 1,
          `${Math.round(display.bounds.width * display.scaleFactor)} × ${Math.round(display.bounds.height * display.scaleFactor)}`,
          display.primary ? locale.trayWallpaperDisplayPrimary : '',
          display.label,
        ].filter(Boolean).join(', '),
        type: 'radio',
        // A chosen display that is not connected leaves every entry unchecked, as on the settings map.
        checked: state.choice !== null && state.chosenId === display.id,
        click: () => setWallpaperDisplayChoice(display.id),
      })),
    ],
  };
}

// Moves a running wallpaper after the choice or the display list changed, each platform through
// the path it already has for putting its wallpaper window on a display: macOS re-runs the frame
// step; Windows rebuilds the window on the new display and re-attaches the helper (the helper
// fills the display the window is on when it attaches, so the window has to be built there
// first); X11 relaunches. Resolves true when it did that, false when the wallpaper is not up or
// is where it belongs.
//
// Where it belongs depends on what changed. A newly chosen display (`choiceChanged`) gets the
// wallpaper at once. Back to "automatic", macOS and X11 return to the primary display; on Windows
// "automatic" follows the app window, so a wallpaper that is up stays where it is. A display change moves the
// wallpaper only for a chosen display that was unplugged or came back (shouldMoveWallpaper);
// without a choice it leaves the wallpaper where it is, as before.
let wallpaperDisplayApplyGeneration = 0;
async function applyWallpaperDisplayChoice({ choiceChanged = false } = {}) {
  if (process.platform === 'darwin') {
    // A deferred entry owns the frame until the full-screen exit lands, and reads the choice then.
    if (!isMacWallpaperActive || macWallpaperPendingEnter || !mainWindow || mainWindow.isDestroyed()) {
      return false;
    }
    applyMacWallpaperFrame(); // no-op when the window already fills the display it belongs on
    applyMacAmbientLevel();
    return true;
  }
  const onWindows = isWindowsWallpaperMode();
  if (!onWindows && !isX11WallpaperMode()) {
    return false;
  }
  const hasToMove = () => {
    try {
      const current = onWindows ? windowsWallpaperTarget.current() : x11WallpaperDisplay;
      if (choiceChanged) {
        // Windows, back to automatic: that rule follows the app window, and with the wallpaper up
        // there is no app window to follow. The wallpaper stays where it is; the next entry
        // follows the window again.
        if (onWindows && !getWallpaperDisplayChoice()) {
          return false;
        }
        const target = onWindows ? windowsWallpaperTarget.peek() : getChosenOrPrimaryWallpaperDisplay();
        return Boolean(current && target) && !isSameDisplay(target, current);
      }
      return shouldMoveWallpaper(screen.getAllDisplays(), getWallpaperDisplayChoice(), current);
    } catch (error) {
      return false;
    }
  };
  if (!hasToMove()) {
    return false;
  }
  wallpaperDisplayApplyGeneration += 1;
  const generation = wallpaperDisplayApplyGeneration;
  const handoff = await requestWindowPlaybackHandoff();
  // The page took a moment to answer: a newer change, a mode toggle or another rebuild may have
  // settled this one meanwhile.
  if (generation !== wallpaperDisplayApplyGeneration || !hasToMove()) {
    return false;
  }
  if (onWindows) {
    if (!isWindowsWallpaperMode()) {
      return false;
    }
    console.log('[WallpaperWin] the wallpaper belongs on another display now, rebuilding its window there');
    recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
    return true;
  }
  if (!isX11WallpaperMode()) {
    return false;
  }
  console.log('[Wallpaper] the wallpaper belongs on another display now, relaunching');
  wallpaperWatchdog.relaunchSelfNormal();
  return true;
}

// Stores the display the settings page picked (null: automatic) and applies it to a running
// wallpaper. The page names the display by id only: geometry and label are taken from the
// connected display itself, and an id that is not connected changes nothing.
function setWallpaperDisplayChoice(displayId) {
  let nextChoice = null;
  if (displayId !== null) {
    try {
      nextChoice = normalizeWallpaperDisplayChoice(screen.getAllDisplays().find((display) => display.id === displayId));
    } catch (error) {
      nextChoice = null;
    }
    if (!nextChoice) {
      console.warn('[Wallpaper] display choice refused: no connected display has id', displayId);
      return getWallpaperDisplaysState();
    }
  }
  store.set(WALLPAPER_DISPLAY_SETTING_KEY, nextChoice);
  console.log('[Wallpaper] display choice:', nextChoice
    ? `display ${nextChoice.id}, ${nextChoice.bounds.width}x${nextChoice.bounds.height} at ${nextChoice.bounds.x},${nextChoice.bounds.y}`
    : 'automatic');
  applyWallpaperDisplayChoice({ choiceChanged: true }).catch((error) => {
    console.warn('[Wallpaper] applying the display choice failed:', error && error.message);
  });
  notifyWallpaperDisplaysChanged();
  return getWallpaperDisplaysState();
}

// --- macOS wallpaper mode (in-place desktop-level sink; no helper / no relaunch) ---
// Unlike Windows (helper re-parent) and Linux (windowtolayer / X11 desktop window), macOS sinks
// the LIVE main window below the Finder icons with a koffi NSWindow setLevel: call, then uses a
// listen-only CGEventTap to forward clicks that macOS routes to the bare desktop into the
// renderer. All of the FFI + Dock logic lives in macWallpaperController.cjs; this file only wires
// it to the Electron window and to the same wallpaper_mode setting the other platforms use.
let macWallpaperControllerInstance = null;
let isMacWallpaperActive = false;
let isMacWallpaperInteractionEnabled = false;
let macWallpaperTapFailures = 0;
let macWallpaperTapRetryTimer = null;
let macWallpaperSavedState = null; // { bounds, resizable, movable, maximizable, nativeBlurEnabled }
let macWallpaperMouseDownAt = { at: 0, x: 0, y: 0 };
let macWallpaperPendingDrag = null;
let macWallpaperDragTimer = null;
// Deferred-entry state: entering wallpaper mode while the window is in native (Space-based)
// full screen must wait for the exit animation to land before sinking the window (see
// deferMacWallpaperEnterUntilFullScreenExit). These timers/flags are single-flight and bounded
// so they can never reschedule themselves off resize events (that looped once before).
let macWallpaperPendingEnter = false; // posture deferred until a full-screen exit has landed
let macWallpaperEnterPollElapsed = 0;
let macWallpaperEnterPollTimer = null;
let macWallpaperSettleTimer = null;
let macWallpaperSettleAttempts = 0;
// Click catchers over the wallpaper's controls, so a click on them never reaches Finder's desktop
// and Stage Manager does not react to it (issue #698; macWallpaperHitPanels.cjs). The renderer
// reports the controls' rects (viewport CSS px).
let macWallpaperHitPanelsInstance = null;
let macWallpaperHitRects = [];
// Stage Manager (issue #698). With the desktop items hidden while it is on: one catcher over the
// whole wallpaper (macWallpaperHitPanels.cjs), no grant needed. With the icons shown: the click
// guard library (macDesktopClickGuard.cjs) once Folia holds the Accessibility grant, else the
// catchers over the controls only and a one-time hint. Stage Manager's settings and the grant are
// re-read on a slow timer while the wallpaper takes input, so changes apply without a restart.
let macWallpaperStageState = { enabled: false, hidesDesktopItems: false, trusted: false };
let macWallpaperStageManagerTimer = null;
let macWallpaperClickGuardInstance = null;
let macWallpaperAccessibilityHinted = false;
const MAC_WALLPAPER_STAGE_MANAGER_POLL_MS = 3000;
const MAC_WALLPAPER_TAP_RETRY_DELAY_MS = 2000;
const MAC_WALLPAPER_TAP_FAILURE_THRESHOLD = 3;
const MAC_WALLPAPER_DRAG_FLUSH_MS = 16;
const MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS = 250;
const MAC_WALLPAPER_FULLSCREEN_EXIT_MAX_WAIT_MS = 6000;
const MAC_WALLPAPER_FRAME_SETTLE_DELAY_MS = 1000;
const MAC_WALLPAPER_FRAME_SETTLE_MAX_ATTEMPTS = 4;

function isMacWallpaperMode() {
  return process.platform === 'darwin' && isWallpaperModeEnabled();
}

// The controller needs app.getPath('userData') (Dock crash marker), which is only available
// after app ready; it is created lazily on first use.
function getMacWallpaperController() {
  if (process.platform !== 'darwin') {
    return null;
  }
  if (!macWallpaperControllerInstance) {
    try {
      macWallpaperControllerInstance = macWallpaperModule.createMacWallpaperController({
        store,
        userDataPath: () => app.getPath('userData'),
      });
    } catch (error) {
      console.warn('[WallpaperMac] controller init failed:', error && error.message);
      macWallpaperControllerInstance = null;
    }
  }
  return macWallpaperControllerInstance;
}

function isMacSimpleFullScreen(win) {
  if (!win || win.isDestroyed() || typeof win.isSimpleFullScreen !== 'function') {
    return false;
  }
  try {
    return win.isSimpleFullScreen();
  } catch (error) {
    return false;
  }
}

// Ambient wallpaper posture: present on every Space, sunk below the Finder icons, click-through.
// The all-spaces + FullScreenAuxiliary collection bits come from Electron's own API here; a raw
// koffi setCollectionBehavior(81) would clobber the FullScreenAuxiliary bit (controller note).
function applyMacAmbientLevel() {
  const controller = getMacWallpaperController();
  if (!controller || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  try {
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch (error) {
    // ignore
  }
  controller.setLevel(mainWindow, controller.desktopLevel());
  try {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
  } catch (error) {
    // ignore
  }
  return true;
}

// True full-bleed: a plain setBounds(display.bounds) is clamped to the workArea on macOS, so a
// menu-bar strip and dock gap would leak the real wallpaper. Simple full screen covers the whole
// display. The caller re-asserts the ambient level afterwards (the presentation change rewrites
// it). NOTE: simple full screen must be entered FIRST — setBounds(display.bounds) beforehand is
// clamped by macOS to (0, menuBarHeight, displayW, displayH) (full height, bottom off-screen),
// and the origin-shift animation into simple full screen can leave the web-contents view offset
// by the menu-bar height inside the window (measured: the page paints full height, the screen
// shows an empty menu-bar strip of the desktop behind it).
function applyMacWallpaperFrame() {
  const controller = getMacWallpaperController();
  if (!controller || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  try {
    // The display chosen in Settings while it is connected, else the primary display.
    const target = getChosenOrPrimaryWallpaperDisplay().bounds;
    const current = mainWindow.getBounds();
    const frameChanged = current.x !== target.x
      || current.y !== target.y
      || current.width !== target.width
      || current.height !== target.height;
    if (!isMacSimpleFullScreen(mainWindow)) {
      // Enters simple full screen in ONE animation straight from the current frame: Electron
      // frames the window to the full display itself, so no workArea-clamped intermediate
      // frame exists for the content view to get stuck on.
      mainWindow.setSimpleFullScreen(true);
    }
    if (frameChanged && isMacSimpleFullScreen(mainWindow)) {
      // The window is in simple full screen at another frame than the target display's (a
      // display chosen in Settings, or a changed display): re-framing it is safe (setBounds is
      // not blocked in simple full screen).
      mainWindow.setBounds(target, false);
    }
    return true;
  } catch (error) {
    console.warn('[WallpaperMac] apply wallpaper frame failed:', error && error.message);
    return false;
  }
}

// Drops every deferred-entry / settle timer the entry may have left behind. Called from the
// exit path (toggle off, rollback, window closed) so a cancelled entry can never sink the
// window after the fact.
function clearMacWallpaperDeferredState() {
  macWallpaperPendingEnter = false;
  macWallpaperEnterPollElapsed = 0;
  if (macWallpaperEnterPollTimer) {
    clearTimeout(macWallpaperEnterPollTimer);
    macWallpaperEnterPollTimer = null;
  }
  if (macWallpaperSettleTimer) {
    clearTimeout(macWallpaperSettleTimer);
    macWallpaperSettleTimer = null;
  }
  macWallpaperSettleAttempts = 0;
}

// One bounded, timer-driven re-assert of the full-bleed frame after the wallpaper posture
// lands: the simple-full-screen entry animates, and any residual clamping shows up a beat
// later. Single-flight and capped so it can never loop (a resize-event-driven re-assert was
// an infinite loop once — never schedule this off events).
function scheduleMacWallpaperFrameSettleVerify() {
  if (macWallpaperSettleTimer) {
    clearTimeout(macWallpaperSettleTimer);
    macWallpaperSettleTimer = null;
  }
  if (macWallpaperSettleAttempts >= MAC_WALLPAPER_FRAME_SETTLE_MAX_ATTEMPTS) {
    return;
  }
  macWallpaperSettleTimer = setTimeout(() => {
    macWallpaperSettleTimer = null;
    if (!isMacWallpaperActive || macWallpaperPendingEnter || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isFullScreen()) {
      return; // a full-screen transition owns the frame; nothing to settle
    }
    macWallpaperSettleAttempts += 1;
    try {
      const target = getChosenOrPrimaryWallpaperDisplay().bounds;
      const current = mainWindow.getBounds();
      const frameMatches = current.x === target.x
        && current.y === target.y
        && current.width === target.width
        && current.height === target.height;
      if (!frameMatches) {
        applyMacWallpaperFrame(); // no-op when the frame already matches
        applyMacAmbientLevel(); // the presentation change rewrites the level
        scheduleMacWallpaperFrameSettleVerify();
      }
    } catch (error) {
      // ignore
    }
    // The window may have moved to another display at the same size: the renderer reports no new
    // rects then, so the catchers follow the frame here.
    syncMacWallpaperHitPanels();
  }, MAC_WALLPAPER_FRAME_SETTLE_DELAY_MS);
}

// The wallpaper posture part of the entry: window locks, vibrancy drop, ambient level +
// full-bleed frame, Dock auto-hide, interaction tap, stored flag + renderer notify. Runs
// inline for an already-normal window, or exactly once after a full-screen exit has landed
// (see enterMacWallpaperMode / deferMacWallpaperEnterUntilFullScreenExit) — never while the
// exit animation is still in flight.
function applyMacWallpaperPosture(controller) {
  if (!controller || !isMacWallpaperActive || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  try {
    if (mainWindow.isFullScreen() || isMacSimpleFullScreen(mainWindow)) {
      return false; // the full-screen exit has not landed yet; the caller retries later
    }
    if (!macWallpaperSavedState) {
      // Deferred entry: capture the true normal state only now, once the full-screen exit
      // restored the window's own frame (capturing earlier, while native-fullscreen, records
      // the full-screen Space frame that exitMacWallpaperMode would then restore).
      macWallpaperSavedState = {
        bounds: mainWindow.getBounds(),
        resizable: mainWindow.isResizable(),
        movable: mainWindow.isMovable(),
        maximizable: mainWindow.isMaximizable(),
        nativeBlurEnabled: store.get('enable_player_page_native_blur') === true,
      };
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    }
    mainWindow.setResizable(false);
    mainWindow.setMovable(false);
    // Wallpaper geometry is dictated by the display; stop persisting window bounds while it
    // spans the screen (same guard the Windows/X11 geometry windows use).
    mainWindow.__wallpaperGeometry = true;
    // vibrancy at the desktop layer renders behind the icons (the "wallpaper stuck" AppKit trap);
    // drop it for the session and restore it on exit if the user had native blur on.
    if (macWallpaperSavedState.nativeBlurEnabled) {
      try {
        mainWindow.setVibrancy(null);
      } catch (error) {
        // ignore
      }
    }
    // Enter the full-bleed simple-full-screen frame BEFORE sinking the window: the
    // all-spaces + FullScreenAuxiliary collection behavior applied by applyMacAmbientLevel
    // makes macOS treat the window as a full-screen auxiliary surface whose content the
    // system insets below the menu bar (measured: an empty menu-bar strip on top of the
    // wallpaper) when it is set while the window is already in simple full screen.
    applyMacWallpaperFrame();
    applyMacAmbientLevel();
    // Hide the Dock while the wallpaper is up when the decision says so (default: only a bottom
    // Dock, overridable by an explicit user on/off). The window already spans the full display and
    // a visible Dock draws above it either way.
    if (shouldMacWallpaperAutohideDock(controller)) {
      void controller.setDockAutohide(true);
    }
    isMacWallpaperInteractionEnabled = store.get(WALLPAPER_FORWARD_MOUSE_SETTING_KEY) !== false;
    startMacWallpaperInteraction();
    store.set(WALLPAPER_MODE_SETTING_KEY, true);
    notifyMacWallpaperModeChanged();
    scheduleMacWallpaperFrameSettleVerify();
    return true;
  } catch (error) {
    console.warn('[WallpaperMac] enter wallpaper mode failed:', error && error.message);
    try {
      exitMacWallpaperMode();
    } catch (exitError) {
      // ignore
    }
    return false;
  }
}

// Entering wallpaper mode while the window is in native (Space-based) full screen used to
// sink the window while the exit animation was still in flight; Electron's simple-full-screen
// frame then gets overridden by the tail of the native exit, leaving the window stuck at the
// visible frame (a menu-bar strip of the real desktop shows through the translucent menu bar)
// with the simple-full-screen flag already set and no later event to re-assert it — measured
// on-device. The posture is therefore deferred until the exit has fully landed.
// 'leave-full-screen' is the primary signal; a bounded poller is the fallback when the event
// never arrives (e.g. an exit the system cancelled mid-flight).
function deferMacWallpaperEnterUntilFullScreenExit() {
  if (!isMacWallpaperActive || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  macWallpaperPendingEnter = true;
  macWallpaperEnterPollElapsed = 0;
  let leftFullScreenSeen = false;
  let masksClearSince = 0; // timestamp once both full-screen kinds report off
  const applyPosture = () => {
    if (!macWallpaperPendingEnter || !isMacWallpaperActive || !mainWindow || mainWindow.isDestroyed()) {
      return false;
    }
    if (mainWindow.isFullScreen() || isMacSimpleFullScreen(mainWindow)) {
      return false;
    }
    macWallpaperPendingEnter = false;
    if (macWallpaperEnterPollTimer) {
      clearTimeout(macWallpaperEnterPollTimer);
      macWallpaperEnterPollTimer = null;
    }
    macWallpaperEnterPollElapsed = 0;
    const controller = getMacWallpaperController();
    return applyMacWallpaperPosture(controller);
  };
  const onLeftFullScreen = () => {
    if (!macWallpaperPendingEnter || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    leftFullScreenSeen = true;
    applyPosture();
  };
  mainWindow.once('leave-full-screen', onLeftFullScreen);
  if (mainWindow.isFullScreen()) {
    mainWindow.setFullScreen(false);
  }
  if (isMacSimpleFullScreen(mainWindow)) {
    mainWindow.setSimpleFullScreen(false);
  }
  const poll = () => {
    macWallpaperEnterPollTimer = null;
    if (!macWallpaperPendingEnter || !isMacWallpaperActive || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const nativeOn = mainWindow.isFullScreen();
    const simpleOn = isMacSimpleFullScreen(mainWindow);
    if (nativeOn || simpleOn) {
      masksClearSince = 0;
    } else if (masksClearSince === 0) {
      masksClearSince = Date.now();
    }
    // Apply once the exit has fully landed: the leave event, or masks clear AND stable for a
    // beat (the native exit animation can outlive the mask flip by a few hundred ms — applying
    // during it is exactly the stuck-frame state this deferral exists to avoid).
    if (!nativeOn && !simpleOn) {
      if (leftFullScreenSeen || Date.now() - masksClearSince >= 1000) {
        applyPosture();
      }
    }
    if (!macWallpaperPendingEnter) {
      return; // the posture ran (or rolled back); stop polling
    }
    macWallpaperEnterPollElapsed += MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS;
    if (macWallpaperEnterPollElapsed >= MAC_WALLPAPER_FULLSCREEN_EXIT_MAX_WAIT_MS) {
      // The exit never settled: do not sink the window mid-transition (the exact failure this
      // deferral exists to avoid) — roll the mode back instead of leaving it half-entered.
      console.warn('[WallpaperMac] full-screen exit did not settle, wallpaper mode rolled back');
      macWallpaperPendingEnter = false;
      try {
        exitMacWallpaperMode();
      } catch (error) {
        // ignore
      }
      return;
    }
    macWallpaperEnterPollTimer = setTimeout(poll, MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS);
  };
  macWallpaperEnterPollTimer = setTimeout(poll, MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS);
}

function notifyMacWallpaperModeChanged() {
  refreshTrayMenu();
  // macOS switches wallpaper mode in place, not always through save-settings: every change ends here.
  backgroundThrottling.refresh();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
  }
}

// Input Monitoring is required to forward desktop clicks/hover into the wallpaper window. When it
// is missing the renderer shows a toast pointing at System Settings (mirrors the Windows
// wallpaper-transparent-refused prompt pattern).
function notifyMacWallpaperInputMonitoringNeeded() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('wallpaper-input-monitor-requested', null);
  }
}

// Dock auto-hide during a wallpaper session is position-aware: the Dock is hidden only while it
// sits at the bottom edge (where it overlaps the wallpaper's lower content); side Docks are never
// touched. The stored on/off switch is the override — off disables even a bottom Dock. Whatever
// the decision, exit/quit restore the user's original Dock state.
function shouldMacWallpaperAutohideDock(controller) {
  if (!controller) {
    return false;
  }
  if (store.get(WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY) === false) {
    return false;
  }
  try {
    return controller.isDockAtBottom();
  } catch (error) {
    return false;
  }
}

function enterMacWallpaperMode() {
  if (process.platform !== 'darwin' || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  if (isMacWallpaperActive) {
    return true;
  }
  // Every failure path below rolls the setting back: the renderer keys its chrome off of the
  // stored wallpaper_mode, so leaving a stale true would strip the titlebar controls from a
  // window that is not actually acting as a wallpaper.
  const revertStoredWallpaperMode = () => {
    store.set(WALLPAPER_MODE_SETTING_KEY, false);
    notifyMacWallpaperModeChanged();
  };
  const controller = getMacWallpaperController();
  if (!controller || !controller.isAvailable()) {
    console.warn('[WallpaperMac] FFI bridge unavailable, wallpaper mode stays off');
    revertStoredWallpaperMode();
    return false;
  }
  // Interactivity is the point of the mac wallpaper (the sunk window can only be reached through
  // the tap); refuse entry instead of leaving a dead, unclickable wallpaper behind the icons.
  if (!controller.hasPermission()) {
    try {
      controller.requestPermission(); // surfaces the macOS Input Monitoring prompt
    } catch (error) {
      // ignore
    }
    notifyMacWallpaperInputMonitoringNeeded();
    revertStoredWallpaperMode();
    return false;
  }
  try {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    if (!mainWindow.isVisible()) {
      // The toggle can come from the tray while the window is hidden-to-tray; the wallpaper must
      // still appear. showInactive keeps focus on whatever the user is doing (the sunk window
      // never takes key focus anyway).
      try {
        mainWindow.showInactive();
      } catch (error) {
        mainWindow.show();
      }
    }
    // Mark active BEFORE the mutating calls so a mid-setup throw is rolled back by
    // exitMacWallpaperMode (which clears the flag and restores whatever it can).
    isMacWallpaperActive = true;
    setMainWindowClickThroughEnabled(false);
    // Wallpaper mode owns the z-order (FFI level sink below the icons), so an always-on-top
    // preference cannot survive the session. Flip the STORED flag only — calling Electron's
    // setAlwaysOnTop here (or from the tray before the entry) poisons the simple-full-screen
    // presentation of this window (measured: content presented 33pt low, empty menu-bar
    // strip above the wallpaper).
    if (mainWindowAlwaysOnTop) {
      mainWindowAlwaysOnTop = false;
      store.set(MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY, false);
    }
    if (mainWindow.isFullScreen() || isMacSimpleFullScreen(mainWindow)) {
      // Leaving native (Space-based) full screen is async, and any geometry we set while the
      // exit animation is in flight gets overwritten by it — leaving the window stuck at the
      // visible frame (measured: menu-bar strip of real desktop above the wallpaper, no later
      // event to re-assert). Defer the whole posture until the exit has fully landed.
      deferMacWallpaperEnterUntilFullScreenExit();
      return true;
    }
    macWallpaperSavedState = {
      bounds: mainWindow.getBounds(),
      resizable: mainWindow.isResizable(),
      movable: mainWindow.isMovable(),
      maximizable: mainWindow.isMaximizable(),
      nativeBlurEnabled: store.get('enable_player_page_native_blur') === true,
    };
    return applyMacWallpaperPosture(controller);
  } catch (error) {
    console.warn('[WallpaperMac] enter wallpaper mode failed:', error && error.message);
    try {
      exitMacWallpaperMode();
    } catch (exitError) {
      // ignore
    }
    return false;
  }
}

// Electron's simple-full-screen entry sets APP-LEVEL AutoHideDock|AutoHideMenuBar options
// (they apply whenever this app is frontmost) and its exit restores the value captured at
// entry. When a window is destroyed while still in simple full screen (window close /
// transparent-toggle rebuild), no exit runs and the bits survive; the next session then
// captures them as "the value to restore", stranding macOS in auto-hide every time this app
// is focused. After every wallpaper teardown, clear exactly those two bits. Only ever called
// once the window is restored/gone — never during a full-screen transition, and never with
// the FullScreen bit (clearing that mid-transition made an earlier fix loop).
function clearMacWallpaperAutoHideLeftovers() {
  const controller = getMacWallpaperController();
  if (!controller || typeof controller.clearAutoHidePresentationOptions !== 'function') {
    return false;
  }
  try {
    return controller.clearAutoHidePresentationOptions();
  } catch (error) {
    return false;
  }
}

function exitMacWallpaperMode() {
  if (process.platform !== 'darwin') {
    return false;
  }
  const controller = getMacWallpaperController();
  // These are system/process state: they must be restored even when the window is already gone.
  if (macWallpaperTapRetryTimer) {
    clearTimeout(macWallpaperTapRetryTimer);
    macWallpaperTapRetryTimer = null;
  }
  if (macWallpaperDragTimer) {
    clearTimeout(macWallpaperDragTimer);
    macWallpaperDragTimer = null;
  }
  macWallpaperPendingDrag = null;
  isMacWallpaperInteractionEnabled = false;
  macWallpaperTapFailures = 0;
  // A deferred entry (full-screen exit still in flight) must not sink the window after a
  // toggle-off / rollback / window close; stop its timers and pending latch.
  clearMacWallpaperDeferredState();
  if (controller) {
    try {
      controller.stop();
    } catch (error) {
      // ignore
    }
    try {
      void controller.restoreDock();
    } catch (error) {
      // ignore
    }
  }
  const wasActive = isMacWallpaperActive;
  isMacWallpaperActive = false;
  macWallpaperHitRects = [];
  syncMacWallpaperHitPanels(); // takes the click catchers down
  if (!mainWindow || mainWindow.isDestroyed()) {
    macWallpaperSavedState = null;
    if (wasActive) {
      store.set(WALLPAPER_MODE_SETTING_KEY, false);
      notifyMacWallpaperModeChanged();
    }
    // A destroyed window never ran Electron's simple-full-screen exit, so the app-level
    // AutoHide bits it set on entry survive unless cleared here.
    clearMacWallpaperAutoHideLeftovers();
    return wasActive;
  }
  if (!wasActive) {
    clearMacWallpaperAutoHideLeftovers();
    return false;
  }
  try {
    if (controller) {
      controller.setLevel(mainWindow, controller.normalLevel());
    }
    try {
      mainWindow.setVisibleOnAllWorkspaces(false);
    } catch (error) {
      // ignore
    }
    try {
      mainWindow.setIgnoreMouseEvents(false);
    } catch (error) {
      // ignore
    }
    // Resolve the frame to restore BEFORE leaving simple full screen: Electron's simple-full-
    // screen exit animates the window back to the frame that was current when it ENTERED —
    // which is the clamped pre-wallpaper display frame (setBounds is clamped to the workArea
    // on macOS), not the user's window. Restoring the bounds after the exit call races and
    // loses to that animation, leaving the window at the clamped full-display frame (measured
    // on-device: (0, menuBarHeight, displayW, displayH) — bottom off-screen). Pointing the
    // exit at the real restore frame first (setBounds updates Electron's recorded original
    // frame) makes the exit animation land exactly there.
    let macWallpaperRestoreBounds = null;
    if (macWallpaperSavedState && macWallpaperSavedState.bounds) {
      // Entering wallpaper from native full screen records the full-display frame; macOS
      // restores the real pre-fullscreen frame only for the window itself, so fall back to the
      // persisted normal bounds when the saved frame looks like a full-display rect.
      macWallpaperRestoreBounds = macWallpaperSavedState.bounds;
      try {
        const displayBounds = screen.getPrimaryDisplay().bounds;
        const looksLikeFullDisplay = macWallpaperRestoreBounds.x === displayBounds.x
          && macWallpaperRestoreBounds.y === displayBounds.y
          && macWallpaperRestoreBounds.width === displayBounds.width
          && macWallpaperRestoreBounds.height === displayBounds.height;
        if (looksLikeFullDisplay) {
          const storedNormal = getStoredWindowState();
          if (storedNormal.bounds && !storedNormal.isMaximized) {
            macWallpaperRestoreBounds = storedNormal.bounds;
          }
        }
      } catch (error) {
        // ignore
      }
    }
    if (isMacSimpleFullScreen(mainWindow)) {
      if (macWallpaperRestoreBounds) {
        try {
          // Updates Electron's recorded original frame so its exit animation lands here.
          mainWindow.setBounds(macWallpaperRestoreBounds, false);
        } catch (error) {
          // ignore
        }
      }
      try {
        mainWindow.setSimpleFullScreen(false);
      } catch (error) {
        // ignore
      }
    }
    if (macWallpaperSavedState) {
      mainWindow.setResizable(macWallpaperSavedState.resizable);
      mainWindow.setMovable(macWallpaperSavedState.movable);
      // setResizable(false) + simple full screen flip maximizable as an AppKit side effect and
      // neither setter restores it; put it back explicitly (after setResizable, which rewrites
      // the zoom-button style mask).
      try {
        mainWindow.setMaximizable(macWallpaperSavedState.maximizable !== false);
      } catch (error) {
        // ignore
      }
      if (!isTransparentPlayerBackgroundEnabled() && store.get('enable_player_page_native_blur') === true) {
        try {
          mainWindow.setVibrancy('fullscreen-ui');
        } catch (error) {
          // ignore
        }
      }
    } else {
      mainWindow.setResizable(true);
      mainWindow.setMovable(true);
      try {
        mainWindow.setMaximizable(true);
      } catch (error) {
        // ignore
      }
    }
    if (macWallpaperRestoreBounds) {
      mainWindow.setBounds(macWallpaperRestoreBounds, false);
    }
    // Restore the geometry guard only after the saved bounds are back, so the restore-induced
    // move/resize events cannot persist an intermediate geometry.
    mainWindow.__wallpaperGeometry = false;
    mainWindow.show();
    mainWindow.focus();
  } catch (error) {
    console.warn('[WallpaperMac] exit wallpaper mode restore issue:', error && error.message);
  } finally {
    macWallpaperSavedState = null;
    store.set(WALLPAPER_MODE_SETTING_KEY, false);
    notifyMacWallpaperModeChanged();
    // Runs after Electron's simple-full-screen exit restored its (possibly stale) capture;
    // this is the last word on the app-level AutoHide bits.
    clearMacWallpaperAutoHideLeftovers();
  }
  return true;
}

// The transparent-background toggle rebuilds the main window (the `transparent` flag is fixed at
// window creation), destroying the window the wallpaper session was sunk into. The session's
// per-window state — level, geometry, click-through, saved state — dies with it, so re-assert the
// full wallpaper posture on the replacement. Without this the window comes back as an ordinary
// window while the stored wallpaper_mode stays on: the renderer keeps its wallpaper chrome but the
// mode is visually gone (the in-place macOS path otherwise never rebuilds the window).
function rebindMacWallpaperSessionToCurrentWindow() {
  const controller = getMacWallpaperController();
  if (process.platform !== 'darwin' || !isMacWallpaperActive || !controller || !controller.isAvailable()) {
    return false;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  if (macWallpaperTapRetryTimer) {
    clearTimeout(macWallpaperTapRetryTimer);
    macWallpaperTapRetryTimer = null;
  }
  if (macWallpaperDragTimer) {
    clearTimeout(macWallpaperDragTimer);
    macWallpaperDragTimer = null;
  }
  macWallpaperPendingDrag = null;
  // The replacement window starts clean; drop any deferred-entry/settle timers the destroyed
  // window's session may still carry.
  clearMacWallpaperDeferredState();
  try {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    if (!mainWindow.isVisible()) {
      try {
        mainWindow.showInactive();
      } catch (error) {
        mainWindow.show();
      }
    }
    // Capture the replacement's normal state before mutating it — the recorded state from the
    // destroyed wallpaper window describes a frame that no longer exists.
    macWallpaperSavedState = {
      bounds: mainWindow.getBounds(),
      resizable: mainWindow.isResizable(),
      movable: mainWindow.isMovable(),
      maximizable: mainWindow.isMaximizable(),
      nativeBlurEnabled: store.get('enable_player_page_native_blur') === true,
    };
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    }
    if (isMacSimpleFullScreen(mainWindow)) {
      mainWindow.setSimpleFullScreen(false);
    }
    mainWindow.setResizable(false);
    mainWindow.setMovable(false);
    // The wallpaper frame is dictated by the display; never persist the replacement's geometry
    // while it spans the screen (same guard enterMacWallpaperMode sets).
    mainWindow.__wallpaperGeometry = true;
    // vibrancy at the desktop layer renders behind the icons (the "wallpaper stuck" AppKit trap);
    // drop it for the session and restore it on exit if the user had native blur on.
    if (macWallpaperSavedState.nativeBlurEnabled) {
      try {
        mainWindow.setVibrancy(null);
      } catch (error) {
        // ignore
      }
    }
    // Frame first, then ambient — same order the posture uses (see applyMacWallpaperPosture).
    applyMacWallpaperFrame();
    applyMacAmbientLevel();
    if (shouldMacWallpaperAutohideDock(controller)) {
      void controller.setDockAutohide(true);
    }
    // Re-arm the tap against the replacement window. When interactivity was already disabled
    // this degrades gracefully instead of failing the rebind.
    startMacWallpaperInteraction();
    scheduleMacWallpaperFrameSettleVerify();
    return true;
  } catch (error) {
    console.warn('[WallpaperMac] re-sink wallpaper after window swap failed:', error && error.message);
    return false;
  }
}

// Bare-desktop events only matter where the wallpaper window actually is. The tap is session-wide,
// so on a multi-display setup the other screens' bare desktop would otherwise start gestures that
// this window (spanning one display only) must never receive.
function macWallpaperWindowHitTest(x, y) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  try {
    const b = mainWindow.getBounds();
    return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
  } catch (error) {
    return false;
  }
}

// Toggle the "click the wallpaper directly" behaviour (default ON in wallpaper mode). Starts or
// stops the listen-only mouse tap. Needs the Input Monitoring grant; until it is granted the
// wallpaper stays on but non-interactive.
function startMacWallpaperInteraction() {
  const controller = getMacWallpaperController();
  if (!isMacWallpaperActive || !controller || !controller.isAvailable()) {
    return false;
  }
  if (!isMacWallpaperInteractionEnabled) {
    controller.stop();
    return false;
  }
  if (!controller.hasPermission()) {
    try {
      controller.requestPermission();
    } catch (error) {
      // ignore
    }
    isMacWallpaperInteractionEnabled = false;
    // The grant may have been revoked mid-session: catchers without a tap would leave the
    // controls dead to every click.
    syncMacWallpaperHitPanels();
    notifyMacWallpaperInputMonitoringNeeded();
    return false;
  }
  const started = controller.start(forwardMacWallpaperMouse, macWallpaperWindowHitTest);
  if (!started) {
    macWallpaperTapFailures += 1;
    if (macWallpaperTapFailures >= MAC_WALLPAPER_TAP_FAILURE_THRESHOLD) {
      // Repeated failure -> degrade to a non-interactive wallpaper instead of a retry loop.
      console.warn('[WallpaperMac] event tap keeps failing, wallpaper is now non-interactive');
      isMacWallpaperInteractionEnabled = false;
      controller.stop();
      syncMacWallpaperHitPanels();
      notifyMacWallpaperInputMonitoringNeeded();
      return false;
    }
    if (!macWallpaperTapRetryTimer) {
      macWallpaperTapRetryTimer = setTimeout(() => {
        macWallpaperTapRetryTimer = null;
        if (isMacWallpaperActive && isMacWallpaperInteractionEnabled) {
          startMacWallpaperInteraction();
        }
      }, MAC_WALLPAPER_TAP_RETRY_DELAY_MS);
      if (typeof macWallpaperTapRetryTimer?.unref === 'function') {
        macWallpaperTapRetryTimer.unref();
      }
    }
    return false;
  }
  macWallpaperTapFailures = 0;
  syncMacWallpaperHitPanels();
  return true;
}

function stopMacWallpaperInteraction() {
  isMacWallpaperInteractionEnabled = false;
  const controller = getMacWallpaperController();
  if (controller) {
    try {
      controller.stop();
    } catch (error) {
      // ignore
    }
  }
  syncMacWallpaperHitPanels();
}

function getMacWallpaperHitPanels(controller) {
  if (!macWallpaperHitPanelsInstance) {
    macWallpaperHitPanelsInstance = createMacWallpaperHitPanels({
      // One above the Finder icons (the wallpaper sits one below them): above the desktop,
      // below every normal window, the Dock and the menu bar.
      level: controller.desktopLevel() + 2,
      primaryHeight: () => screen.getPrimaryDisplay().bounds.height,
    });
  }
  return macWallpaperHitPanelsInstance;
}

// Puts the click catchers over the controls the renderer last reported (or one over the whole
// wallpaper while Stage Manager hides the desktop items), or takes them all down.
// They are only up while the tap runs: a catcher takes the click away from Finder, and only the
// tap hands it on to the wallpaper, so without it the controls would go dead.
function syncMacWallpaperHitPanels() {
  if (process.platform !== 'darwin') {
    return;
  }
  const controller = getMacWallpaperController();
  const live = isMacWallpaperActive
    && isMacWallpaperInteractionEnabled
    && !macWallpaperPendingEnter
    && controller
    && controller.isRunning()
    && mainWindow
    && !mainWindow.isDestroyed();
  if (!live) {
    if (macWallpaperStageManagerTimer) {
      clearInterval(macWallpaperStageManagerTimer);
      macWallpaperStageManagerTimer = null;
    }
    if (macWallpaperClickGuardInstance) {
      macWallpaperClickGuardInstance.stop();
    }
    if (macWallpaperHitPanelsInstance) {
      macWallpaperHitPanelsInstance.clear();
    }
    return;
  }
  if (!macWallpaperStageManagerTimer) {
    macWallpaperStageState = readMacWallpaperStageState();
    macWallpaperStageManagerTimer = setInterval(() => {
      const next = readMacWallpaperStageState();
      const prev = macWallpaperStageState;
      if (next.enabled !== prev.enabled || next.hidesDesktopItems !== prev.hidesDesktopItems || next.trusted !== prev.trusted) {
        macWallpaperStageState = next;
        syncMacWallpaperHitPanels();
      }
    }, MAC_WALLPAPER_STAGE_MANAGER_POLL_MS);
    if (typeof macWallpaperStageManagerTimer.unref === 'function') {
      macWallpaperStageManagerTimer.unref();
    }
  }
  try {
    const bounds = mainWindow.getBounds();
    const frame = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    const stage = macWallpaperStageState;
    const coversWhole = coversWholeWallpaper(stage);
    const wantsGuard = stage.enabled && !stage.hidesDesktopItems;
    let guardRunning = false;
    if (wantsGuard && stage.trusted) {
      guardRunning = getMacWallpaperClickGuard().start(frame);
    } else if (macWallpaperClickGuardInstance) {
      macWallpaperClickGuardInstance.stop();
    }
    // Granted while Folia was running: macOS can report the grant but refuse the tap until Folia
    // restarts. Same one-time hint, which says to restart Folia.
    const staleGrant = wantsGuard && stage.trusted && !guardRunning
      && macWallpaperClickGuardInstance?.lastFailure() === 'tap-failed';
    if (staleGrant && !macWallpaperAccessibilityHinted) {
      macWallpaperAccessibilityHinted = true;
      notifyMacWallpaperAccessibilitySuggested();
    }
    if (wantsGuard && !stage.trusted && !macWallpaperAccessibilityHinted
      && store.get(WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY) !== true) {
      macWallpaperAccessibilityHinted = true;
      store.set(WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY, true);
      getMacWallpaperClickGuard().requestAccess();
      notifyMacWallpaperAccessibilitySuggested();
    }
    const rects = coversWhole
      ? [frame]
      : toScreenHitRects(macWallpaperHitRects, bounds, mainWindow.webContents.getZoomFactor());
    getMacWallpaperHitPanels(controller).apply(rects);
  } catch (error) {
    console.warn('[WallpaperMac] hit panel sync failed:', error && error.message);
  }
}

// Stage Manager's switch and "hide desktop items", plus whether Folia holds the Accessibility
// grant the click guard needs. Both cheap: CFPreferences and AXIsProcessTrusted, no child process.
function readMacWallpaperStageState() {
  const stage = readStageManagerDesktop() || { enabled: false, hidesDesktopItems: false };
  return {
    enabled: stage.enabled === true,
    hidesDesktopItems: stage.hidesDesktopItems === true,
    trusted: stage.enabled === true && stage.hidesDesktopItems !== true && isAccessibilityTrusted(),
  };
}

// Packaged: Resources/libfolia_click_guard.dylib (built by packaging/macos/build-desktop-click-guard.mjs).
// FOLIA_DESKTOP_CLICK_GUARD_PATH overrides it for local runs.
function resolveMacDesktopClickGuardPath() {
  if (process.env.FOLIA_DESKTOP_CLICK_GUARD_PATH) {
    return process.env.FOLIA_DESKTOP_CLICK_GUARD_PATH;
  }
  return path.join(process.resourcesPath, 'libfolia_click_guard.dylib');
}

function getMacWallpaperClickGuard() {
  if (!macWallpaperClickGuardInstance) {
    macWallpaperClickGuardInstance = createMacDesktopClickGuard({ libraryPath: resolveMacDesktopClickGuardPath });
  }
  return macWallpaperClickGuardInstance;
}

// Stage Manager is on with the desktop icons shown and Folia lacks the Accessibility grant: clicks
// on the bare wallpaper still send the stage aside. Asked once per session; never turns the
// wallpaper off.
function notifyMacWallpaperAccessibilitySuggested() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('wallpaper-accessibility-suggested', null);
  }
}

function flushMacWallpaperPendingDrag() {
  if (macWallpaperDragTimer) {
    clearTimeout(macWallpaperDragTimer);
    macWallpaperDragTimer = null;
  }
  if (!macWallpaperPendingDrag) {
    return;
  }
  const dragEvent = macWallpaperPendingDrag;
  macWallpaperPendingDrag = null;
  sendMacWallpaperMouseEvent(dragEvent);
}

// The tap only reports events it verified as bare-desktop, so nothing an app/Dock/window owns is
// ever hijacked. Down/up/scroll pass through immediately; drag events are coalesced to the latest
// position and flushed at ~display rate so the main -> renderer IPC does not flood.
function forwardMacWallpaperMouse(event) {
  if (!isMacWallpaperActive || !isMacWallpaperInteractionEnabled) {
    return;
  }
  if (event.kind === 'drag' || event.kind === 'rdrag') {
    macWallpaperPendingDrag = event; // only the most recent position survives
    if (!macWallpaperDragTimer) {
      macWallpaperDragTimer = setTimeout(flushMacWallpaperPendingDrag, MAC_WALLPAPER_DRAG_FLUSH_MS);
    }
    return;
  }
  flushMacWallpaperPendingDrag(); // emit any pending move first (event order + final position)
  sendMacWallpaperMouseEvent(event);
}

// Inject one screen-space desktop mouse event into the wallpaper renderer via sendInputEvent
// (the behind-icons window never receives these natively). Screen point -> window content point.
function sendMacWallpaperMouseEvent(event) {
  if (!isMacWallpaperActive || !isMacWallpaperInteractionEnabled || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  try {
    const bounds = mainWindow.getBounds();
    const x = Math.round(event.x - bounds.x);
    const y = Math.round(event.y - bounds.y);
    const webContents = mainWindow.webContents;
    switch (event.kind) {
      case 'down': {
        // clickCount must be synthesised: injected events bypass the OS multi-click detector.
        const now = Date.now();
        const isDoubleClick = now - macWallpaperMouseDownAt.at < 500
          && Math.abs(event.x - macWallpaperMouseDownAt.x) <= 8
          && Math.abs(event.y - macWallpaperMouseDownAt.y) <= 8;
        macWallpaperMouseDownAt = { at: now, x: event.x, y: event.y };
        webContents.sendInputEvent({
          type: 'mouseDown',
          x,
          y,
          button: 'left',
          clickCount: isDoubleClick ? 2 : 1,
          modifiers: ['leftbuttondown'],
        });
        return;
      }
      case 'up':
        webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        return;
      case 'drag': {
        // Injected mouseMove events carry no button state of their own; the modifier is what
        // keeps MouseEvent.buttons=1 so Chromium does not tear the drag down mid-gesture.
        webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['leftbuttondown'] });
        return;
      }
      case 'rdrag': {
        // Right-drag mirrors the left-drag case with the right-button modifier (buttons=2).
        webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['rightbuttondown'] });
        return;
      }
      case 'rdown':
        webContents.sendInputEvent({
          type: 'mouseDown',
          x,
          y,
          button: 'right',
          clickCount: 1,
          modifiers: ['rightbuttondown'],
        });
        return;
      case 'rup':
        webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'right', clickCount: 1 });
        return;
      case 'move': {
        if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
          return; // nothing to hover outside the window
        }
        webContents.sendInputEvent({ type: 'mouseMove', x, y });
        return;
      }
      case 'scroll': {
        if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
          return;
        }
        // Quartz line deltas scale to CSS px for Chromium's mouseWheel (calibrated with the same
        // multiplier the reference implementation uses on-device).
        webContents.sendInputEvent({
          type: 'mouseWheel',
          x,
          y,
          deltaX: (event.dx || 0) * 16,
          deltaY: (event.dy || 0) * 16,
          canScroll: true,
        });
        return;
      }
      default:
        break;
    }
  } catch (error) {
    // ignore
  }
}

// Startup wrapper: only the main process reaches main.cjs (GPU/renderer children start with
// --type=... and exit before this). The jumpboard takes the single-instance lock before spawning
// windowtolayer; the wrapped child uses FOLIA_RELAUNCH to retry after the jumpboard exits.
const wallpaperMode = isWallpaperModeEnabled();
const onWayland = Boolean(process.env.WAYLAND_DISPLAY);
// False on the native Wayland backend: setAlwaysOnTop there is silently ignored (issue #657), so every
// always-on-top switch is greyed out instead of showing a state the compositor never received.
const windowAlwaysOnTopSupported = isWindowAlwaysOnTopSupported({
  ozonePlatform: app.commandLine.getSwitchValue('ozone-platform'),
});
if (!windowAlwaysOnTopSupported) {
  console.info('[Window] always-on-top unavailable: running on the native Wayland backend');
}

// Serializes ownership, wrapper launch, and crash-loop accounting.
async function prepareMainProcessStartup() {
  const gotSingleInstanceLock = await acquireSingleInstanceLock();
  if (!gotSingleInstanceLock) {
    return 'duplicate';
  }

  app.on('second-instance', () => {
    focusMainWindow();
  });

  if (isWallpaperWrapped()) {
    wallpaperWatchdog.recordWrappedLaunch();
    wallpaperWatchdog.startParentLivenessProbe({ parentPid: process.ppid });
    return 'ready';
  }

  if (!wallpaperMode || !onWayland) {
    wallpaperWatchdog.resetWrappedCrashCount();
    return 'ready';
  }

  if (wallpaperWatchdog.shouldDisableWallpaperMode()) {
    // Repeated wrapped sessions crashed before the watchdog could fire; turn the mode off and
    // run as a plain window this time instead of re-entering the wrap loop.
    console.warn('[Wallpaper] repeated wrapped crashes, disabling wallpaper mode');
    store.set(WALLPAPER_MODE_SETTING_KEY, false);
    wallpaperWatchdog.resetWrappedCrashCount();
    return 'fallback';
  }

  const wrapperResult = await launchWrappedSelf();
  if (wrapperResult !== 'spawned') {
    wallpaperWatchdog.resetWrappedCrashCount();
    return 'fallback';
  }
  return wrapperResult;
}

const mainProcessStartupPromise = prepareMainProcessStartup();

// --- Electron main process locale map ---
const APP_LOCALE_KEY = 'APP_LOCALE';
const mainLocale = {
  'zh-CN': {
    dockNotPlaying: '未播放',
    dockRepeat: '循环模式：{mode}',
    dockRepeatOff: '关闭循环',
    dockRepeatAll: '列表循环',
    dockRepeatOne: '单曲循环',
    dockPrevious: '上一首',
    dockPlay: '播放',
    dockPause: '暂停',
    dockNext: '下一首',
    trayShowWindow: '显示窗口',
    trayHideWindow: '隐藏窗口',
    trayOpenRemote: '遥控窗口',
    trayUnlockRemote: '解锁遥控窗口',
    trayTransparentBackground: '透明背景',
    trayToggleClickThrough: '点击穿透',
    trayAlwaysOnTop: '窗口置顶',
    trayAlwaysOnTopUnavailable: '窗口置顶（Wayland 下不可用）',
    trayHideTaskbar: '隐藏任务栏图标',
    trayDesktopLyricMode: '桌面歌词',
    trayToggleWallpaperMode: '壁纸模式',
    trayWallpaperDisplay: '壁纸显示器',
    trayWallpaperDisplayAuto: '自动',
    trayWallpaperDisplayPrimary: '主显示器',
    trayResetWindow: '重置窗口',
    trayQuit: '退出',
    dialogImportTitle: '无法导入此文件夹',
    dialogImportMessage: '不能直接导入系统目录或常用用户目录。\n请选择一个专门存放音乐的文件夹。',
    dialogChooseOther: '选择其他文件夹',
    dialogCancel: '取消',
    crashTitle: 'Folia 遇到了问题',
    crashMessage: '程序发生了一次崩溃，日志已保存。把它发给开发者能帮助定位问题。',
    crashBlockedStartMessage: '页面进程刚启动就被结束了，通常是安全软件拦下了 Folia。',
    crashBlockedStartDetail: '卡巴斯基不认识 Folia.exe 时，会把它放进受限制的组，由「系统监控」拦下页面进程。\n\n办法：在卡巴斯基的「受信任的应用程序」里添加 Folia.exe，并勾选「不监控应用程序活动」。只把信任组改成「受信任」不管用。其他安全软件请把 Folia.exe 加进信任名单或排除项。\n\n改完后退出 Folia 再重新打开。日志已保存在下面的位置，还是不行请把它发给开发者。',
    crashQuit: '退出 Folia',
    crashOpenFolder: '打开日志所在文件夹',
    crashClose: '关闭',
  },
  'zh-TW': {
    dockNotPlaying: '未播放',
    dockRepeat: '迴圈模式：{mode}',
    dockRepeatOff: '關閉迴圈',
    dockRepeatAll: '清單迴圈',
    dockRepeatOne: '單曲迴圈',
    dockPrevious: '上一首',
    dockPlay: '播放',
    dockPause: '暫停',
    dockNext: '下一首',
    trayShowWindow: '顯示視窗',
    trayHideWindow: '隱藏視窗',
    trayOpenRemote: '遙控視窗',
    trayUnlockRemote: '解鎖遙控視窗',
    trayTransparentBackground: '透明背景',
    trayToggleClickThrough: '點選穿透',
    trayAlwaysOnTop: '視窗置頂',
    trayAlwaysOnTopUnavailable: '視窗置頂（Wayland 下不可用）',
    trayHideTaskbar: '隱藏工作列圖示',
    trayDesktopLyricMode: '桌面歌詞',
    trayToggleWallpaperMode: '桌布模式',
    trayWallpaperDisplay: '桌布顯示器',
    trayWallpaperDisplayAuto: '自動',
    trayWallpaperDisplayPrimary: '主顯示器',
    trayResetWindow: '重置視窗',
    trayQuit: '退出',
    dialogImportTitle: '無法匯入此資料夾',
    dialogImportMessage: '不能直接匯入系統目錄或常用使用者目錄。\n請選擇一個專門存放音樂的資料夾。',
    dialogChooseOther: '選擇其他資料夾',
    dialogCancel: '取消',
    crashTitle: 'Folia 遇到了問題',
    crashMessage: '程式發生了一次崩潰，日誌已儲存。把它發給開發者能幫助定位問題。',
    crashBlockedStartMessage: '頁面程序剛啟動就被結束了，通常是安全軟體攔下了 Folia。',
    crashBlockedStartDetail: '卡巴斯基不認識 Folia.exe 時，會把它放進受限制的組，由「系統監控」攔下頁面程序。\n\n辦法：在卡巴斯基的「受信任的應用程式」裡新增 Folia.exe，並勾選「不監控應用程式活動」。只把信任組改成「受信任」不管用。其他安全軟體請把 Folia.exe 加進信任名單或排除項。\n\n改完後退出 Folia 再重新開啟。日誌已儲存在下面的位置，還是不行請把它發給開發者。',
    crashQuit: '退出 Folia',
    crashOpenFolder: '開啟日誌所在資料夾',
    crashClose: '關閉',
  },
  en: {
    dockNotPlaying: 'Not Playing',
    dockRepeat: 'Repeat: {mode}',
    dockRepeatOff: 'Off',
    dockRepeatAll: 'All',
    dockRepeatOne: 'One',
    dockPrevious: 'Previous Track',
    dockPlay: 'Play',
    dockPause: 'Pause',
    dockNext: 'Next Track',
    trayShowWindow: 'Show Window',
    trayHideWindow: 'Hide Window',
    trayOpenRemote: 'Remote Window',
    trayUnlockRemote: 'Unlock Remote Window',
    trayTransparentBackground: 'Transparent Background',
    trayToggleClickThrough: 'Click-Through',
    trayAlwaysOnTop: 'Always on Top',
    trayAlwaysOnTopUnavailable: 'Always on Top (unavailable on Wayland)',
    trayHideTaskbar: 'Hide Taskbar Icon',
    trayDesktopLyricMode: 'Desktop Lyrics',
    trayToggleWallpaperMode: 'Wallpaper Mode',
    trayWallpaperDisplay: 'Wallpaper Display',
    trayWallpaperDisplayAuto: 'Automatic',
    trayWallpaperDisplayPrimary: 'Primary',
    trayResetWindow: 'Reset Window',
    trayQuit: 'Quit',
    dialogImportTitle: 'Cannot import this folder',
    dialogImportMessage: 'Cannot directly import system or common user directories.\nPlease choose a dedicated music folder.',
    dialogChooseOther: 'Choose Another Folder',
    dialogCancel: 'Cancel',
    crashTitle: 'Folia ran into a problem',
    crashMessage: 'The app crashed and a log has been saved. Sending it to the developer helps track the problem down.',
    crashBlockedStartMessage: 'The page process was ended as soon as it started. Security software is usually what blocks it.',
    crashBlockedStartDetail: 'When Kaspersky does not recognize Folia.exe, it puts it in a restricted group and its System Watcher stops the page process.\n\nWhat helps: in Kaspersky, add Folia.exe to "Trusted applications" and tick "Do not monitor application activity". Moving it to the Trusted group alone does not help. In other security software, add Folia.exe to the trusted list or the exclusions.\n\nThen quit Folia and open it again. A log has been saved at the path below; if this keeps happening, send it to the developer.',
    crashQuit: 'Quit Folia',
    crashOpenFolder: 'Open Log Folder',
    crashClose: 'Close',
  },
  in: {
    dockNotPlaying: 'Tidak diputar',
    dockRepeat: 'Ulangi: {mode}',
    dockRepeatOff: 'Nonaktif',
    dockRepeatAll: 'Semua',
    dockRepeatOne: 'Satu',
    dockPrevious: 'Lagu Sebelumnya',
    dockPlay: 'Putar',
    dockPause: 'Jeda',
    dockNext: 'Lagu Berikutnya',
    trayShowWindow: 'Tampilkan Jendela',
    trayHideWindow: 'Sembunyikan Jendela',
    trayOpenRemote: 'Jendela Remote',
    trayUnlockRemote: 'Buka Kunci Jendela Remote',
    trayTransparentBackground: 'Latar Belakang Transparan',
    trayToggleClickThrough: 'Click-Through',
    trayAlwaysOnTop: 'Selalu di Atas',
    trayAlwaysOnTopUnavailable: 'Selalu di Atas (tidak tersedia di Wayland)',
    trayHideTaskbar: 'Sembunyikan Ikon Taskbar',
    trayDesktopLyricMode: 'Lirik Desktop',
    trayToggleWallpaperMode: 'Mode Wallpaper',
    trayWallpaperDisplay: 'Layar Wallpaper',
    trayWallpaperDisplayAuto: 'Otomatis',
    trayWallpaperDisplayPrimary: 'Utama',
    trayResetWindow: 'Atur Ulang Jendela',
    trayQuit: 'Keluar',
    dialogImportTitle: 'Tidak dapat mengimpor folder ini',
    dialogImportMessage: 'Folder sistem atau folder pengguna umum tidak dapat diimpor langsung.\nPilih folder khusus untuk menyimpan musik.',
    dialogChooseOther: 'Pilih Folder Lain',
    dialogCancel: 'Batal',
    crashTitle: 'Folia mengalami masalah',
    crashMessage: 'Aplikasi mengalami crash dan log telah disimpan. Mengirimkannya ke pengembang membantu menemukan masalahnya.',
    crashBlockedStartMessage: 'Proses halaman dihentikan begitu dimulai, biasanya karena perangkat lunak keamanan memblokir Folia.',
    crashBlockedStartDetail: 'Jika Kaspersky tidak mengenali Folia.exe, aplikasi ini dimasukkan ke grup terbatas dan System Watcher menghentikan proses halaman.\n\nSolusinya: di Kaspersky, tambahkan Folia.exe ke "Aplikasi tepercaya" dan centang "Jangan pantau aktivitas aplikasi". Hanya memindahkannya ke grup Tepercaya tidak membantu. Di perangkat lunak keamanan lain, tambahkan Folia.exe ke daftar tepercaya atau pengecualian.\n\nSetelah itu keluar dari Folia dan buka lagi. Log telah disimpan di lokasi di bawah ini; jika masih terjadi, kirimkan ke pengembang.',
    crashQuit: 'Keluar dari Folia',
    crashOpenFolder: 'Buka Folder Log',
    crashClose: 'Tutup',
  },
  vi: {
    dockNotPlaying: 'Không phát',
    dockRepeat: 'Lặp lại: {mode}',
    dockRepeatOff: 'Tắt',
    dockRepeatAll: 'Tất cả',
    dockRepeatOne: 'Một bài',
    dockPrevious: 'Bài trước',
    dockPlay: 'Phát',
    dockPause: 'Tạm dừng',
    dockNext: 'Bài tiếp theo',
    trayShowWindow: 'Hiện cửa sổ',
    trayHideWindow: 'Ẩn cửa sổ',
    trayOpenRemote: 'Cửa sổ điều khiển',
    trayUnlockRemote: 'Mở khóa cửa sổ điều khiển',
    trayTransparentBackground: 'Nền trong suốt',
    trayToggleClickThrough: 'Nhấp xuyên qua',
    trayAlwaysOnTop: 'Luôn trên cùng',
    trayAlwaysOnTopUnavailable: 'Luôn trên cùng (không khả dụng trên Wayland)',
    trayHideTaskbar: 'Ẩn biểu tượng thanh tác vụ',
    trayDesktopLyricMode: 'Lời bài hát màn hình chính',
    trayToggleWallpaperMode: 'Chế độ hình nền',
    trayWallpaperDisplay: 'Màn hình hiển thị hình nền',
    trayWallpaperDisplayAuto: 'Tự động',
    trayWallpaperDisplayPrimary: 'Màn hình chính',
    trayResetWindow: 'Đặt lại cửa sổ',
    trayQuit: 'Thoát',
    dialogImportTitle: 'Không thể nhập thư mục này',
    dialogImportMessage: 'Không thể nhập trực tiếp thư mục hệ thống hoặc thư mục người dùng thông thường.\nVui lòng chọn một thư mục chuyên lưu nhạc.',
    dialogChooseOther: 'Chọn thư mục khác',
    dialogCancel: 'Hủy',
    crashTitle: 'Folia đã gặp sự cố',
    crashMessage: 'Ứng dụng đã gặp sự cố và tệp nhật ký đã được lưu. Gửi nhật ký cho nhà phát triển sẽ giúp giải quyết vấn đề.',
    crashBlockedStartMessage: 'Tiến trình trang bị kết thúc ngay khi vừa khởi động, thường là do phần mềm bảo mật chặn Folia.',
    crashBlockedStartDetail: 'Khi Kaspersky không nhận ra Folia.exe, nó xếp ứng dụng vào nhóm bị hạn chế và System Watcher chặn tiến trình trang.\n\nCách khắc phục: trong Kaspersky, thêm Folia.exe vào "Ứng dụng tin cậy" và chọn "Không giám sát hoạt động của ứng dụng". Chỉ chuyển sang nhóm Tin cậy thì không có tác dụng. Với phần mềm bảo mật khác, hãy thêm Folia.exe vào danh sách tin cậy hoặc danh sách loại trừ.\n\nSau đó thoát Folia và mở lại. Nhật ký đã được lưu ở vị trí bên dưới; nếu vẫn lỗi, hãy gửi nhật ký cho nhà phát triển.',
    crashQuit: 'Thoát Folia',
    crashOpenFolder: 'Mở thư mục nhật ký',
    crashClose: 'Đóng',
  },
};

// Maps an arbitrary BCP 47 tag onto one of the five locales the main process ships.
// Returns null for unsupported tags so callers can keep walking the preference list.
function normalizeMainLocaleKey(value) {
  if (typeof value !== 'string' || !value) {
    return null;
  }

  const lowered = value.toLowerCase();
  if (lowered === 'in' || lowered.startsWith('id')) {
    return 'in';
  }
  if (lowered === 'vi' || lowered.startsWith('vi-')) {
    return 'vi';
  }
  // Same script/region split the renderer applies in src/i18n/config.ts: an explicit
  // Hant / TW / HK / MO subtag means traditional, a bare `zh` stays simplified.
  if (lowered.startsWith('zh')) {
    const subtags = lowered.split('-').slice(1);
    return subtags.some(tag => tag === 'hant' || tag === 'tw' || tag === 'hk' || tag === 'mo')
      ? 'zh-TW'
      : 'zh-CN';
  }
  if (lowered.startsWith('en')) {
    return 'en';
  }
  return null;
}

// Used before the renderer has ever pushed APP_LOCALE, so a fresh install shows
// tray and dialog text in the system language instead of hard-defaulting to English.
// Both Electron locale APIs require `ready`, which every caller here is past.
function detectSystemLocaleKey() {
  const candidates = [];

  if (typeof app.getPreferredSystemLanguages === 'function') {
    try {
      candidates.push(...app.getPreferredSystemLanguages());
    } catch (error) {
      console.warn('[Electron] Failed to read preferred system languages', error);
    }
  }

  try {
    candidates.push(app.getLocale());
  } catch (error) {
    console.warn('[Electron] Failed to read app locale', error);
  }

  for (const candidate of candidates) {
    const normalized = normalizeMainLocaleKey(candidate);
    if (normalized) {
      return normalized;
    }
  }

  return 'en';
}

// The locale key the main process should speak in, honouring the app setting
// and falling back to the system locale. Split out from getMainLocale so
// modules with their own dialog copy (the mod loader) can ask for the key.
function getMainLocaleKey() {
  const stored = store.get(APP_LOCALE_KEY);
  if (stored === 'zh-CN' || stored === 'zh-TW' || stored === 'en' || stored === 'in' || stored === 'vi') {
    return stored;
  }
  return detectSystemLocaleKey();
}

function getMainLocale() {
  return mainLocale[getMainLocaleKey()];
}

// Crash reporting. Installed here rather than at the end of the file because everything below it
// runs before `ready`, and a startup failure is exactly the crash a user cannot diagnose alone.
// Writes to `logs` beside the executable where that is writable — see resolveCrashLogDir for the
// platforms where it is not, and where the reports land instead.
const crashLog = createCrashLog({
  app,
  dialog,
  shell,
  getLocale: getMainLocale,
  onLine: runtimeLine,
});
// Keep native crash dumps beside the text reports so one folder contains the evidence needed
// to identify the faulting module. Dumps stay on this machine until the user shares them.
if (crashLog.dir) {
  const crashDumpDir = path.join(crashLog.dir, 'crash-dumps');
  try {
    fs.mkdirSync(crashDumpDir, { recursive: true });
    app.setPath('crashDumps', crashDumpDir);
  } catch (error) {
    console.warn('[Crash] Could not place crash dumps beside logs', error);
  }
}
try {
  crashReporter.start({ uploadToServer: false });
} catch (error) {
  console.warn('[Crash] Native crash dumps are unavailable', error);
}

const RENDERER_CRASH_RELOAD_WINDOW_MS = 60_000;
const MAX_RENDERER_CRASH_RELOADS = 2;

// Limit automatic reloads to avoid trapping the user in a crash loop.
function shouldReloadMainRenderer(win, details) {
  if (details?.reason !== 'crashed' || !win || win.isDestroyed() || isWallpaperModeEnabled()) {
    return false;
  }
  const now = Date.now();
  win.__rendererCrashReloads = (win.__rendererCrashReloads || [])
    .filter(at => now - at < RENDERER_CRASH_RELOAD_WINDOW_MS);
  return win.__rendererCrashReloads.length < MAX_RENDERER_CRASH_RELOADS;
}

// A window that stays stuck after "keep waiting" is asked about again after this long: the
// `unresponsive` event itself comes once per time the window stops answering.
const UNRESPONSIVE_ASK_AGAIN_MS = 30_000;

/*
 * The main window stopped answering while mods are running: one of them may be stuck, and a
 * stuck page cannot ask anything itself. Offers to keep waiting or to reopen the window without
 * mods. "Reopen" holds for this run of the app only and writes no setting (safeStart.cjs).
 */
async function offerReopenWithoutMods(win) {
  if (win !== mainWindow || win.isDestroyed() || win.__unresponsivePrompt || !modSystem?.hasRunningMods()) {
    return;
  }
  const prompt = new AbortController();
  win.__unresponsivePrompt = prompt;
  let reopen = false;
  try {
    reopen = await modSystem.askReopenWithoutMods(win, prompt.signal);
  } catch (error) {
    console.warn('[Mods] Could not ask about the window that stopped answering', error);
  }
  win.__unresponsivePrompt = null;
  // Answering again in the meantime (the question was closed for the user), or gone.
  if (win.isDestroyed() || prompt.signal.aborted) {
    return;
  }
  if (reopen) {
    console.log('[Mods] Reopening the window without mods for this run');
    modSystem.skipForThisRun();
    // Electron's own recipe for a page that no longer answers: end its process, then load it
    // again in a new one. This is not a crash to announce or to recover from by other means.
    win.__reopeningWithoutMods = true;
    win.webContents.once('did-finish-load', () => {
      win.__reopeningWithoutMods = false;
    });
    win.webContents.forcefullyCrashRenderer();
    win.webContents.reload();
    return;
  }
  // One timer per window: a second stall inside the wait must not make the question come early.
  clearTimeout(win.__unresponsiveAskAgain);
  win.__unresponsiveAskAgain = setTimeout(() => {
    win.__unresponsiveAskAgain = null;
    if (!win.isDestroyed() && win.__stoppedAnswering) {
      void offerReopenWithoutMods(win);
    }
  }, UNRESPONSIVE_ASK_AGAIN_MS);
}

/*
 * The page of this window is no longer stuck: it answers again, or its process has ended (a crash,
 * a kill from outside, the reopen above) and there is nothing left to wait for. An open question
 * about it is taken down, and it is not asked again. Without the second case a page that crashed
 * while stuck, and was loaded again, would be asked about every 30 seconds for good: Electron
 * need not send `responsive` for a page whose process is gone.
 */
function noteWindowNotStuck(win) {
  win.__stoppedAnswering = false;
  clearTimeout(win.__unresponsiveAskAgain);
  win.__unresponsiveAskAgain = null;
  win.__unresponsivePrompt?.abort();
}

installCrashHandlers({
  app,
  crashLog,
  // 壁纸模式沿用自己的恢复路径；普通主窗口短时间内最多自动重载两次。
  // 恢复期间仍写日志，但不弹出会打断恢复的提示框。
  // 用户选了「不带模组重新打开」时页面进程是有意结束的（offerReopenWithoutMods），同样不弹。
  isRendererCrashRecovered: (details, contents) => (
    (contents === mainWindow?.webContents && mainWindow?.__reopeningWithoutMods === true)
    || (details?.reason === 'crashed' && (
      isWallpaperModeEnabled()
      || (contents === mainWindow?.webContents && shouldReloadMainRenderer(mainWindow, details))
    ))
  ),
  beforeExit: () => hifiSession.killSync(),
});


let mainWindow = null;
let modSystem = null;
// macOS only; off macOS every call on it does nothing.
const macDockMenu = createMacDockMenu({
  app,
  Menu,
  isSupported: process.platform === 'darwin',
  getMainWindow: () => mainWindow,
  getLocale: () => getMainLocale(),
  sendTransport: (action) => sendThumbarAction(action),
});
let remoteControlWindow = null;
let appTray = null;
let latestRemoteControlSnapshot = null;
let obsBrowserSourceServer = null;
let latestObsBrowserSourceConfig = null;
let latestObsBrowserSourceClock = null;
let latestObsBrowserSourceAudio = null;
const obsBrowserSourceClients = new Set();
let remoteControlAlwaysOnTop = false;
let remoteControlSkipTaskbarEnabled = false;
let remoteControlHideTitlebarEnabled = false;
let remoteControlClickThroughEnabled = false;
let remoteControlExpandCoverEnabled = true;
let remoteControlTextShadeEnabled = false;
let mainWindowAlwaysOnTop = false;
let mainWindowClickThroughEnabled = false;
let mainWindowClickThroughUnlockHover = false;
let mainWindowClickThroughUnlockHoverTimer = null;
let mainWindowSkipTaskbarEnabled = false;
let videoExportWindowRestoreState = null;
// The 后台节流 switch; refresh() wherever one of its stand-down reasons can change.
const backgroundThrottling = createBackgroundThrottling({
  isEnabled: () => readStoredBoolean(BACKGROUND_THROTTLING_SETTING_KEY, false),
  getStandDownReason: () => {
    if (isWallpaperModeEnabled()) return 'wallpaper mode';
    if (videoExportWindowRestoreState) return 'video export';
    if (obsBrowserSourceClients.size > 0) return 'OBS browser source';
    return null;
  },
});
// Chromium's fragmented MP4 leaves the movie duration at the first fragment (#549); patch it
// from the fragment timeline once recording ends.
const videoExportFileWriter = createVideoExportFileWriter({ finalizeFile: finalizeVideoExportFile });
// The ffmpeg of the transparent export (the user's choice in Settings, else a checked search), shared by
// the host's own export and the mods' api.render.exportVideo.
const exportFfmpegResolver = createExportFfmpegResolver({ store, appGetAppPath: () => app.getAppPath() });
let autoUpdater = null;
// The updater's own check of GitHub is running: its failure is handled where it was started (the
// mirrors get asked), so the updater's 'error' event leaves the state alone meanwhile.
let updaterCheckRunning = false;
// The updater's requests have no working timeout in Electron (it hangs its timer on a 'socket' event
// Electron's net requests never fire), so a stalled connection to GitHub would hold the check forever.
const UPDATER_CHECK_TIMEOUT_MS = 20000;
// Backed by the settings store so a handoff survives a full process relaunch (wallpaper mode)
const windowPlaybackHandoffStore = createWindowPlaybackHandoffStore({
  storage: store,
  ttlMs: 60_000,
});
const pendingWindowPlaybackHandoffRequests = new Map();
// When the main window was last asked for its playback: a window that read a handoff after that and
// never answered was asked before its page listened (see recreateMainWindowWithTransparencyMode).
let lastWindowPlaybackHandoffRequestAt = Number.POSITIVE_INFINITY;
let pendingWindowStateSave = null;
let windowStateSaveTimer = null;
let wallpaperModeRelaunchTimer = null;
let wallpaperModeRelaunchGeneration = 0;
const x11WallpaperWindows = new WeakSet();
const MAIN_WINDOW_CLICK_THROUGH_UNLOCK_HOVER_INTERVAL_MS = 150;
const DEFAULT_WINDOW_BOUNDS = {
  width: 1200,
  height: 800,
};
const WINDOW_STATE_SAVE_DEBOUNCE_MS = 300;
const CACHE_DIRECTORY_SETTING_KEY = 'CACHE_DIRECTORY';
// The 模型目录 earlier versions (up to 0.7.20) let the listener choose for automix's downloads. Never
// written now; read once to offer deleting what is left there, then cleared (legacy-models-*).
const LEGACY_MODELS_DIRECTORY_SETTING_KEY = 'MODELS_DIRECTORY';
const ENABLE_UPDATE_CHECK_SETTING_KEY = 'ENABLE_UPDATE_CHECK';
const ENABLE_AUTO_UPDATE_SETTING_KEY = 'ENABLE_AUTO_UPDATE';
const UPDATE_CHANNEL_SETTING_KEY = 'UPDATE_CHANNEL';
const LAST_SEEN_UPDATE_VERSION_SETTING_KEY = 'LAST_SEEN_UPDATE_VERSION';
const STAGE_MODE_ENABLED_SETTING_KEY = 'STAGE_MODE_ENABLED';
const STAGE_MODE_SOURCE_SETTING_KEY = 'STAGE_MODE_SOURCE';
const STAGE_API_TOKEN_SETTING_KEY = 'STAGE_API_TOKEN';
const STAGE_API_PORT_SETTING_KEY = 'STAGE_API_PORT';
const OBS_BROWSER_SOURCE_ENABLED_SETTING_KEY = 'OBS_BROWSER_SOURCE_ENABLED';
const OBS_BROWSER_SOURCE_TOKEN_SETTING_KEY = 'OBS_BROWSER_SOURCE_TOKEN';
const OBS_BROWSER_SOURCE_PORT_SETTING_KEY = 'OBS_BROWSER_SOURCE_PORT';
const LYRIC_API_ENABLED_SETTING_KEY = 'LYRIC_API_ENABLED';
const DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY = 'DISCORD_RICH_PRESENCE_ENABLED';
const MINIMIZE_TO_TRAY_SETTING_KEY = 'MINIMIZE_TO_TRAY';
const CLOSE_TO_TRAY_SETTING_KEY = 'CLOSE_TO_TRAY';
const HIDE_TASKBAR_ICON_SETTING_KEY = 'HIDE_TASKBAR_ICON';
const REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY = 'REMOTE_CONTROL_ALWAYS_ON_TOP';
const REMOTE_CONTROL_SKIP_TASKBAR_SETTING_KEY = 'REMOTE_CONTROL_SKIP_TASKBAR';
const MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY = 'MAIN_WINDOW_ALWAYS_ON_TOP';
const TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY = 'TRANSPARENT_PLAYER_BACKGROUND';
// macOS 原生红绿灯（设置 → 桌面）：默认关，开了才把自绘的最小化/最大化/关闭换成系统红绿灯。
const USE_NATIVE_MAC_TRAFFIC_LIGHTS_SETTING_KEY = 'USE_NATIVE_MAC_TRAFFIC_LIGHTS';
const VOICE_INPUT_PAUSE_ENABLED_SETTING_KEY = 'VOICE_INPUT_PAUSE_ENABLED';
const PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_SETTING_KEY = 'PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK';
// Master switch for the experimental mod system. Off by default: with it off no
// mod is discovered, activated or reachable over IPC, so the mod system costs
// nothing to anyone who has not opted in.
const MOD_SYSTEM_ENABLED_SETTING_KEY = 'MOD_SYSTEM_ENABLED';

const DEFAULT_STAGE_API_PORT = 32107;
const DEFAULT_OBS_BROWSER_SOURCE_PORT = 32108;
const DEFAULT_LYRIC_API_PORT = 32109;
const FOLIA_RELEASES_URL = 'https://github.com/chthollyphile/folia-major/releases';
const FOLIA_GITHUB_REPOSITORY = {
  owner: 'chthollyphile',
  repo: 'folia-major',
};
const WINDOWS_APP_USER_MODEL_ID = 'top.izuna.foliamajor';
const REMOTE_CONTROL_WINDOW_TITLE = 'Folia Remote';
const WINDOW_PLAYBACK_HANDOFF_REQUEST_TIMEOUT_MS = 800;
const bundledAppIconPath = path.join(__dirname, '../build/icon.png');
const extraResourceIconPath = path.join(process.resourcesPath, 'icon.png');
const bundledMacTrayIconPath = path.join(__dirname, '../build/trayTemplate.png');
const bundledMacTrayIcon2xPath = path.join(__dirname, '../build/trayTemplate@2x.png');
const extraResourceMacTrayIconPath = path.join(process.resourcesPath, 'trayTemplate.png');
const extraResourceMacTrayIcon2xPath = path.join(process.resourcesPath, 'trayTemplate@2x.png');
const APP_ICON_PATH = fs.existsSync(bundledAppIconPath) ? bundledAppIconPath : extraResourceIconPath;
const THUMBAR_ICON_DIR = path.join(__dirname, '../build/thumbar');

function loadThumbarIcon(name) {
  if (!nativeImage || typeof nativeImage.createFromPath !== 'function') {
    return null;
  }

  return nativeImage.createFromPath(path.join(THUMBAR_ICON_DIR, name)).resize({
    width: 16,
    height: 16,
    quality: 'best',
  });
}

const THUMBAR_BUTTON_ICONS = process.platform === 'win32'
  ? {
    previous: loadThumbarIcon('previous.png'),
    play: loadThumbarIcon('play.png'),
    pause: loadThumbarIcon('pause.png'),
    next: loadThumbarIcon('next.png'),
  }
  : null;

// Windows only; off Windows every call on it does nothing.
const windowsThumbar = createWindowsThumbar({
  isSupported: process.platform === 'win32',
  getWindow: () => mainWindow,
  icons: THUMBAR_BUTTON_ICONS,
  sendAction: (action) => sendThumbarAction(action),
});

// macOS menu bar icons should be monochrome template images with transparent backgrounds.
function createTrayIconImage() {
  if (process.platform !== 'darwin') {
    return APP_ICON_PATH;
  }

  if (!nativeImage || typeof nativeImage.createFromPath !== 'function') {
    return APP_ICON_PATH;
  }

  const trayImagePath = fs.existsSync(bundledMacTrayIconPath)
    ? bundledMacTrayIconPath
    : extraResourceMacTrayIconPath;
  const trayImage2xPath = fs.existsSync(bundledMacTrayIcon2xPath)
    ? bundledMacTrayIcon2xPath
    : extraResourceMacTrayIcon2xPath;
  const trayImage = nativeImage.createFromPath(trayImagePath);

  if (trayImage.isEmpty()) {
    return APP_ICON_PATH;
  }

  const retinaImage = nativeImage.createFromPath(trayImage2xPath);
  if (!retinaImage.isEmpty()) {
    trayImage.addRepresentation({
      scaleFactor: 2.0,
      width: 32,
      height: 32,
      buffer: retinaImage.toPNG(),
    });
  }

  if (typeof trayImage.setTemplateImage === 'function') {
    trayImage.setTemplateImage(true);
  }

  return trayImage;
}

function readStoredBoolean(settingKey, fallback = false) {
  const value = store.get(settingKey);

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
  }

  if (typeof value === 'number') {
    return value !== 0;
  }

  return fallback;
}

function getPublicSettings() {
  return {
    ...aiCredentials.toPublicSettings(store.store),
    [MINIMIZE_TO_TRAY_SETTING_KEY]: readStoredBoolean(MINIMIZE_TO_TRAY_SETTING_KEY, false),
    [CLOSE_TO_TRAY_SETTING_KEY]: readStoredBoolean(CLOSE_TO_TRAY_SETTING_KEY, false),
    [HIDE_TASKBAR_ICON_SETTING_KEY]: readStoredBoolean(HIDE_TASKBAR_ICON_SETTING_KEY, false),
    [REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY]: readStoredBoolean(REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY, true),
    [REMOTE_CONTROL_SKIP_TASKBAR_SETTING_KEY]: readStoredBoolean(REMOTE_CONTROL_SKIP_TASKBAR_SETTING_KEY, false),
    [REMOTE_CONTROL_HIDE_TITLEBAR_SETTING_KEY]: readStoredBoolean(REMOTE_CONTROL_HIDE_TITLEBAR_SETTING_KEY, false),
    [REMOTE_CONTROL_CLICK_THROUGH_SETTING_KEY]: readStoredBoolean(REMOTE_CONTROL_CLICK_THROUGH_SETTING_KEY, false),
    [REMOTE_CONTROL_EXPAND_COVER_SETTING_KEY]: readStoredBoolean(REMOTE_CONTROL_EXPAND_COVER_SETTING_KEY, true),
    [REMOTE_CONTROL_TEXT_SHADE_SETTING_KEY]: readStoredBoolean(REMOTE_CONTROL_TEXT_SHADE_SETTING_KEY, false),
    [MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY]: readStoredBoolean(MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY, false),
    [TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY]: readStoredBoolean(TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY, false),
    [DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY]: readStoredBoolean(DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY, false),
    [LYRIC_API_ENABLED_SETTING_KEY]: readStoredBoolean(LYRIC_API_ENABLED_SETTING_KEY, false),
    [VOICE_INPUT_PAUSE_ENABLED_SETTING_KEY]: readStoredBoolean(VOICE_INPUT_PAUSE_ENABLED_SETTING_KEY, false),
    [PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_SETTING_KEY]: readStoredBoolean(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_SETTING_KEY, false),
    // On by default from Folium 2.0; a profile that switched it off keeps it off.
    [MOD_SYSTEM_ENABLED_SETTING_KEY]: readStoredBoolean(MOD_SYSTEM_ENABLED_SETTING_KEY, true),
    // Shown only: it is written through folia-mods:set-community (a native confirmation), never save-settings.
    [COMMUNITY_MODS_SETTING_KEY]: readStoredBoolean(COMMUNITY_MODS_SETTING_KEY, false),
    [BACKGROUND_THROTTLING_SETTING_KEY]: readStoredBoolean(BACKGROUND_THROTTLING_SETTING_KEY, false),
    [UPDATE_CHANNEL_SETTING_KEY]: getCurrentReleaseChannel().id,
    'enable_player_page_native_blur': NATIVE_BLUR_SUPPORTED && store.get('enable_player_page_native_blur') === true,
    'wallpaper_attach_mode': process.platform === 'win32' ? wallpaperWindowsAttachMode : null,
    [GPU_PREFERENCE_SETTING_KEY]: normalizeGpuPreference(store.get(GPU_PREFERENCE_SETTING_KEY)),
    [NATIVE_SMTC_SETTING_KEY]: nativeSmtcStatus.supported && readStoredBoolean(NATIVE_SMTC_SETTING_KEY, false),
    [WALLPAPER_MODE_SETTING_KEY]: isWallpaperModeEnabled(),
    [WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY]: readStoredBoolean(WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY, false),
    [WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY]: readStoredBoolean(WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY, true),
    // Not a stored setting: whether always-on-top can take effect in this process at all.
    'window_always_on_top_supported': windowAlwaysOnTopSupported,
  };
}

function getConfiguredObsBrowserSourcePort() {
  const storedPort = Number(store.get(OBS_BROWSER_SOURCE_PORT_SETTING_KEY));
  if (Number.isInteger(storedPort) && storedPort > 0 && storedPort <= 65535) {
    return storedPort;
  }
  return DEFAULT_OBS_BROWSER_SOURCE_PORT;
}

function isObsBrowserSourceEnabled() {
  return Boolean(store.get(OBS_BROWSER_SOURCE_ENABLED_SETTING_KEY));
}

function getObsBrowserSourceToken({ generateIfMissing = false } = {}) {
  const existing = store.get(OBS_BROWSER_SOURCE_TOKEN_SETTING_KEY);
  if (typeof existing === 'string' && existing.trim()) {
    return existing;
  }

  if (!generateIfMissing) {
    return null;
  }

  const nextToken = crypto.randomBytes(32).toString('base64url');
  store.set(OBS_BROWSER_SOURCE_TOKEN_SETTING_KEY, nextToken);
  return nextToken;
}

function buildObsBrowserSourceUrl() {
  const token = getObsBrowserSourceToken({ generateIfMissing: isObsBrowserSourceEnabled() });
  if (!token) {
    return null;
  }

  return `http://127.0.0.1:${getConfiguredObsBrowserSourcePort()}/obs?obs=1&token=${encodeURIComponent(token)}`;
}

function buildObsBrowserSourceStatus() {
  const token = getObsBrowserSourceToken({ generateIfMissing: isObsBrowserSourceEnabled() });
  return {
    enabled: isObsBrowserSourceEnabled(),
    port: getConfiguredObsBrowserSourcePort(),
    token,
    url: token ? buildObsBrowserSourceUrl() : null,
    clientCount: obsBrowserSourceClients.size,
  };
}

function broadcastObsBrowserSourceStatus() {
  backgroundThrottling.refresh();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('obs-browser-source-status-changed', buildObsBrowserSourceStatus());
  }
}

mainWindowSkipTaskbarEnabled = readStoredBoolean(HIDE_TASKBAR_ICON_SETTING_KEY, false);
remoteControlAlwaysOnTop = readStoredBoolean(REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY, true);
remoteControlSkipTaskbarEnabled = readStoredBoolean(REMOTE_CONTROL_SKIP_TASKBAR_SETTING_KEY, false);
{
  const remoteWindowSettings = readRemoteControlWindowSettings(readStoredBoolean);
  remoteControlHideTitlebarEnabled = remoteWindowSettings.hideTitlebar;
  remoteControlClickThroughEnabled = remoteWindowSettings.clickThrough;
  remoteControlExpandCoverEnabled = remoteWindowSettings.expandCover;
  remoteControlTextShadeEnabled = remoteWindowSettings.textShade;
}
mainWindowAlwaysOnTop = readStoredBoolean(MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY, false);

const stageApi = createStageApi({
  app,
  store,
  getMainWindow: () => mainWindow,
  stageModeEnabledSettingKey: STAGE_MODE_ENABLED_SETTING_KEY,
  stageModeSourceSettingKey: STAGE_MODE_SOURCE_SETTING_KEY,
  stageApiTokenSettingKey: STAGE_API_TOKEN_SETTING_KEY,
  stageApiPortSettingKey: STAGE_API_PORT_SETTING_KEY,
  defaultStageApiPort: DEFAULT_STAGE_API_PORT,
  // Local tools read the address and token from here instead of asking the user to copy the token.
  connectionFilePath: resolveStageConnectionFilePath({ userDataDir: app.getPath('userData') }),
});

const lyricApi = createLyricApi({
  store,
  getMainWindow: () => mainWindow,
  enabledSettingKey: LYRIC_API_ENABLED_SETTING_KEY,
  port: DEFAULT_LYRIC_API_PORT,
});

const discordPresence = createDiscordPresenceController({
  getApplicationId: () => DEFAULT_DISCORD_APPLICATION_ID,
  isEnabled: () => readStoredBoolean(DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY, false),
  onStatusChange: (status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('discord-presence-status-changed', status);
    }
  },
});

const voiceInputPauseMonitor = createVoiceInputPauseMonitor({
  getMainWindow: () => mainWindow,
  isEnabled: () => readStoredBoolean(VOICE_INPUT_PAUSE_ENABLED_SETTING_KEY, false),
  getOwnExePath: () => process.execPath,
});
const displaySleepBlocker = createDisplaySleepBlocker(powerSaveBlocker);
// Both models, in a child process. Registers their IPC handlers; the renderer falls back to its
// own estimators whenever they answer null, which is what the web build always gets.
// The developer debug module: the runtime log and the memory monitor, both switched from
// Settings > Developer. Created BEFORE the analysis host, which logs through it.
createDebugHost({ app, ipcMain, store, BrowserWindow, isTrustedSender: isFirstPartyWindowContents });
// The performance check's window (electron/perfCheck.cjs, src/components/perfCheck/).
const perfCheckHost = createPerfCheckHost({
  app,
  ipcMain,
  BrowserWindow,
  screen,
  preloadPath: path.join(__dirname, 'preload.cjs'),
  iconPath: APP_ICON_PATH,
  loadAppEntry,
  isolateFirstPartyWindow,
  isFirstPartyWindowContents,
  getMainWindow: () => mainWindow,
});
logLinuxVulkanChoice(linuxVulkan, linuxGraphicsMode);

createAnalysisHost({
  app, ipcMain, getModelsDir: getBundledModelsDirectory, isTrustedSender: isFirstPartyWindowContents,
});

// The scene engine's room sound (window.electron.sceneAcoustics): Steam Audio in a child process of its own,
// rooms cached under userData. Only the main window plays scenes. See electron/acoustics/host.cjs.
createAcousticsHost({
  app, ipcMain,
  isTrusted: (event) => isTrustedMainWindowContents(event.sender),
  libraryFile: steamAudioLibraryPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: path.join(__dirname, '..') }),
  getCacheDir: () => path.join(app.getPath('userData'), 'scene-acoustics'),
});
// A small picture of a scene's screen, which lights the scene (window.electron.sceneScreen). See electron/scenes/screenCapture.cjs.
createSceneScreenHost({ ipcMain, isTrusted: (event) => isTrustedMainWindowContents(event.sender) });

function buildPlaybackSyncBridgeStatus() {
  return {
    remoteControlOpen: Boolean(remoteControlWindow && !remoteControlWindow.isDestroyed()),
    discordPresenceEnabled: readStoredBoolean(DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY, false),
  };
}

function broadcastPlaybackSyncBridgeStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('playback-sync-bridge-status-changed', buildPlaybackSyncBridgeStatus());
  }
}

function getStoredWindowState() {
  const storedBounds = store.get('WINDOW_BOUNDS');
  const storedMaximized = store.get('WINDOW_IS_MAXIMIZED');

  return {
    bounds:
      storedBounds &&
        typeof storedBounds.width === 'number' &&
        typeof storedBounds.height === 'number'
        ? storedBounds
        : DEFAULT_WINDOW_BOUNDS,
    isMaximized: Boolean(storedMaximized),
  };
}

function ensureWindowBoundsVisible(bounds) {
  if (typeof bounds.x !== 'number' || typeof bounds.y !== 'number') {
    return bounds;
  }

  const displays = screen.getAllDisplays();

  if (!displays.length) {
    return bounds;
  }

  const visibleDisplay = displays.find(({ workArea }) => {
    const horizontalOverlap =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
    const verticalOverlap =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y);

    return horizontalOverlap > 0 && verticalOverlap > 0;
  });

  if (visibleDisplay) {
    return bounds;
  }

  const primaryWorkArea = screen.getPrimaryDisplay().workArea;

  return {
    width: Math.min(bounds.width, primaryWorkArea.width),
    height: Math.min(bounds.height, primaryWorkArea.height),
    x: primaryWorkArea.x + Math.max(0, Math.floor((primaryWorkArea.width - Math.min(bounds.width, primaryWorkArea.width)) / 2)),
    y: primaryWorkArea.y + Math.max(0, Math.floor((primaryWorkArea.height - Math.min(bounds.height, primaryWorkArea.height)) / 2)),
  };
}

function persistWindowStateSnapshot(snapshot) {
  if (!snapshot) {
    return;
  }

  const nextState = {
    WINDOW_IS_MAXIMIZED: snapshot.isMaximized,
  };

  if (!snapshot.isMaximized && snapshot.bounds) {
    nextState.WINDOW_BOUNDS = snapshot.bounds;
  }

  store.set(nextState);
}

function clearWindowStateSaveTimer() {
  if (windowStateSaveTimer) {
    clearTimeout(windowStateSaveTimer);
    windowStateSaveTimer = null;
  }
}

function saveWindowState(win, options = {}) {
  // A wallpaper window's geometry is dictated by the display; persisting it would clobber the
  // bounds a normal window restores to after leaving wallpaper mode (same reason as the X11
  // guards — the Windows wallpaper path just has no separate window set to check against).
  if (!win || win.isDestroyed() || isX11WallpaperMode() || x11WallpaperWindows.has(win) || win.__wallpaperGeometry === true || win.__transparentFullscreen === true) {
    return;
  }

  const isMaximized = win.isMaximized();
  const snapshot = {
    isMaximized,
    bounds: isMaximized ? null : win.getBounds(),
  };

  if (options.deferred) {
    pendingWindowStateSave = snapshot;
    clearWindowStateSaveTimer();
    windowStateSaveTimer = setTimeout(() => {
      persistWindowStateSnapshot(pendingWindowStateSave);
      pendingWindowStateSave = null;
      windowStateSaveTimer = null;
    }, WINDOW_STATE_SAVE_DEBOUNCE_MS);
    return;
  }

  pendingWindowStateSave = null;
  clearWindowStateSaveTimer();
  persistWindowStateSnapshot(snapshot);
}

// Electron sizes Windows transparent windows to the display without updating isFullScreen().
// Track that path per window so F11 can restore its original bounds on the next press.
function isMainWindowFullscreen(win) {
  return win.__transparentFullscreen === true || win.isFullScreen();
}

function setMainWindowFullscreen(win, fullscreen) {
  if (process.platform === 'win32' && win.__wallpaperWindowTransparent === true) {
    if (isMainWindowFullscreen(win) === fullscreen) {
      return;
    }
    if (fullscreen) {
      saveWindowState(win);
      win.__transparentFullscreenRestoreBounds = win.getBounds();
    }
    win.__transparentFullscreen = fullscreen;
  }
  win.setFullScreen(fullscreen);
}

function sendThumbarAction(action) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.webContents.send('thumbar-action', action);
}

// Windows builds a new taskbar button for a window shown after being hidden, and Electron forgets
// the old thumbar when the window hides (SetThumbarButtonsAdded(false) in native_window_views.cc,
// #28390), so the next write is what re-adds the buttons. Nothing writes on show, so the cached
// buttons are replayed here instead of waiting for the next playback change.
function replayMainWindowThumbarButtons() {
  return windowsThumbar.replay({ taskbarButtonVisible: !mainWindowSkipTaskbarEnabled });
}

function getDefaultCacheDirectory() {
  return path.join(app.getPath('userData'), 'media-cache');
}

function getConfiguredCacheDirectory() {
  const configured = store.get(CACHE_DIRECTORY_SETTING_KEY);
  return typeof configured === 'string' && configured.trim().length > 0
    ? configured
    : getDefaultCacheDirectory();
}

// The models ship inside the installer - Beat This! final0 and htdemucs, the WebGPU exports both
// runtimes read (electron/analysis/modelPaths.cjs) - and are read from there alone. Earlier versions
// downloaded them, or older forms of them, into userData/models; those copies are deleted once at
// startup (removeDownloadedLeftovers), as nothing reads them any more.
function getDownloadedModelsDirectory() {
  return path.join(app.getPath('userData'), 'models');
}

function getBundledModelsDirectory() {
  return path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..'), 'models');
}

function getAudioCacheDirectory() {
  return path.join(getConfiguredCacheDirectory(), 'audio');
}

function getCoverCacheDirectory() {
  return path.join(getConfiguredCacheDirectory(), 'cover');
}

const localCoverAssetStore = createLocalCoverAssetStore({
  getDirectory: () => getLocalCoverAssetDirectory(app.getPath('userData')),
  createThumbnail: async (source, requestedSize) => {
    const image = nativeImage.createFromBuffer(source);
    if (image.isEmpty()) return null;
    const dimensions = image.getSize();
    const longestEdge = Math.max(dimensions.width, dimensions.height);
    if (longestEdge <= requestedSize) return null;
    const scale = requestedSize / longestEdge;
    const resized = image.resize({
      width: Math.max(1, Math.round(dimensions.width * scale)),
      height: Math.max(1, Math.round(dimensions.height * scale)),
      quality: 'good',
    });
    return { data: resized.toJPEG(84), mimeType: 'image/jpeg' };
  },
});

function getAudioCacheBaseName(cacheKey) {
  return crypto.createHash('sha256').update(cacheKey).digest('hex');
}

function getAudioCachePaths(cacheKey) {
  const baseName = getAudioCacheBaseName(cacheKey);
  const directory = getAudioCacheDirectory();

  return {
    directory,
    dataPath: path.join(directory, `${baseName}.bin`),
    metaPath: path.join(directory, `${baseName}.json`),
  };
}

function getCoverCachePaths(cacheKey) {
  const baseName = getAudioCacheBaseName(cacheKey);
  const directory = getCoverCacheDirectory();

  return {
    directory,
    dataPath: path.join(directory, `${baseName}.bin`),
    metaPath: path.join(directory, `${baseName}.json`),
  };
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  // Asked for after a hide that still waits for macOS to leave full screen: that hide is off.
  macFullScreenHideDeferrer.cancel();

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  mainWindow.show();
  mainWindow.focus();
  refreshTrayMenu();
}

function isMainWindowVisible() {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
}

function hideMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  macFullScreenHideDeferrer.cancel();

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  mainWindow.hide();
  refreshTrayMenu();
  return true;
}

function toggleMainWindowVisibility() {
  if (isMainWindowVisible()) {
    return hideMainWindow();
  }

  focusMainWindow();
  return true;
}

function isMinimizeToTrayEnabled() {
  return readStoredBoolean(MINIMIZE_TO_TRAY_SETTING_KEY, false);
}

function setMainWindowSkipTaskbarEnabled(enabled) {
  mainWindowSkipTaskbarEnabled = Boolean(enabled);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setSkipTaskbar(mainWindowSkipTaskbarEnabled);
    if (!mainWindowSkipTaskbarEnabled) {
      // The taskbar button is back; Electron re-adds the buttons only when it remembers adding them.
      replayMainWindowThumbarButtons();
    }
  }
  refreshTrayMenu();
  return mainWindowSkipTaskbarEnabled;
}

function persistMainWindowSkipTaskbarEnabled(enabled) {
  store.set(HIDE_TASKBAR_ICON_SETTING_KEY, Boolean(enabled));
  return setMainWindowSkipTaskbarEnabled(enabled);
}

function applyRemoteControlAlwaysOnTop(win) {
  if (!win || win.isDestroyed()) {
    return false;
  }

  win.setAlwaysOnTop(remoteControlAlwaysOnTop, 'screen-saver');
  if (remoteControlAlwaysOnTop && typeof win.moveTop === 'function') {
    win.moveTop();
  }
  return remoteControlAlwaysOnTop;
}

function applyRemoteControlSkipTaskbar(win) {
  if (!win || win.isDestroyed()) {
    return false;
  }

  win.setSkipTaskbar(remoteControlSkipTaskbarEnabled);
  return remoteControlSkipTaskbarEnabled;
}

function buildRemoteControlWindowSettings() {
  return {
    hideTitlebar: remoteControlHideTitlebarEnabled,
    clickThrough: remoteControlClickThroughEnabled,
    expandCover: remoteControlExpandCoverEnabled,
    textShade: remoteControlTextShadeEnabled,
    alwaysOnTopSupported: windowAlwaysOnTopSupported,
  };
}

// Applies click-through to the remote window and tells its renderer about its switches.
function applyRemoteControlWindowPresentation(win) {
  if (!win || win.isDestroyed()) {
    return false;
  }

  syncRemoteControlMouseIgnore();
  if (!win.webContents.isDestroyed()) {
    win.webContents.send('remote-control-window-settings-changed', buildRemoteControlWindowSettings());
  }
  return true;
}

// Tray / command palette unlock path: persist, apply, and let the main renderer's store follow.
function setRemoteControlClickThroughEnabled(enabled) {
  remoteControlClickThroughEnabled = Boolean(enabled);
  store.set(REMOTE_CONTROL_CLICK_THROUGH_SETTING_KEY, remoteControlClickThroughEnabled);
  applyRemoteControlWindowPresentation(remoteControlWindow);
  refreshTrayMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
  }
  return remoteControlClickThroughEnabled;
}

function applyMainWindowAlwaysOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  mainWindow.setAlwaysOnTop(mainWindowAlwaysOnTop, 'screen-saver');
  // Electron's setAlwaysOnTop poisons this window's later simple-full-screen presentation
  // (measured on-device: content presented 33pt below the window top, empty menu-bar strip
  // above the wallpaper — sticky for the life of the window). Mark it so the mac wallpaper
  // entry rebuilds the window instead of sinking a poisoned one.
  mainWindow.__macAlwaysOnTopElectronTouched = true;
  if (mainWindowAlwaysOnTop && typeof mainWindow.moveTop === 'function') {
    mainWindow.moveTop();
  }
  return mainWindowAlwaysOnTop;
}

function setMainWindowAlwaysOnTop(enabled) {
  // Always-on-top would fight the wallpaper's desktop-layer z-order, so wallpaper mode refuses it.
  if (Boolean(enabled) && isWallpaperModeEnabled()) {
    return mainWindowAlwaysOnTop;
  }

  mainWindowAlwaysOnTop = Boolean(enabled);
  store.set(MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY, mainWindowAlwaysOnTop);
  applyMainWindowAlwaysOnTop();
  patchRemoteControlSnapshot({
    mainWindowAlwaysOnTop,
  });
  refreshTrayMenu();
  return mainWindowAlwaysOnTop;
}

function isDesktopLyricModeActive() {
  return mainWindowClickThroughEnabled
    && mainWindowAlwaysOnTop
    && isTransparentPlayerBackgroundEnabled()
    && mainWindowSkipTaskbarEnabled;
}

async function setDesktopLyricMode(enabled) {
  const nextEnabled = Boolean(enabled);
  if (nextEnabled && isWallpaperModeEnabled()) {
    return false;
  }

  // The preset has no state of its own: it only applies one exact combination of independent
  // window switches. Drop click-through before a possible window rebuild, then reapply it last.
  setMainWindowClickThroughEnabled(false);
  setMainWindowAlwaysOnTop(nextEnabled);
  persistMainWindowSkipTaskbarEnabled(nextEnabled);
  if (isTransparentPlayerBackgroundEnabled() !== nextEnabled) {
    await setMainWindowTransparentModeFromRemote(nextEnabled);
  }
  if (nextEnabled) {
    setMainWindowClickThroughEnabled(true);
  }
  return nextEnabled;
}

async function resetMainWindowPresentation() {
  return setDesktopLyricMode(false);
}

async function enableDesktopLyricsLeavingWallpaperMode() {
  store.set(WALLPAPER_MODE_SETTING_KEY, false);
  refreshTrayMenu();

  if (process.platform === 'linux') {
    mainWindowAlwaysOnTop = true;
    mainWindowSkipTaskbarEnabled = true;
    store.set(MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY, true);
    store.set(HIDE_TASKBAR_ICON_SETTING_KEY, true);
    store.set(TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY, true);
    process.env.FOLIA_PENDING_DESKTOP_LYRIC = '1';
    scheduleWallpaperModeRelaunch(false);
    return;
  }

  wallpaperModeRelaunchGeneration += 1;
  const generation = wallpaperModeRelaunchGeneration;
  if (wallpaperModeRelaunchTimer) {
    clearTimeout(wallpaperModeRelaunchTimer);
    wallpaperModeRelaunchTimer = null;
  }
  await relaunchForWallpaperModeChange(false, generation);
  await setDesktopLyricMode(true);
  refreshTrayMenu();
}

function refreshTrayMenu() {
  // The Dock menu shares the tray's triggers (locale, window coming and going); it skips unchanged menus.
  macDockMenu.refresh();
  if (!appTray) {
    return;
  }

  const locale = getMainLocale();
  const hasMainWindow = Boolean(mainWindow && !mainWindow.isDestroyed());
  const remoteOpen = Boolean(remoteControlWindow && !remoteControlWindow.isDestroyed());
  const wallpaperOn = isWallpaperModeEnabled();
  // Reset only has something to undo while the window sits in a non-default presentation.
  const canResetPresentation = hasMainWindow && (
    mainWindowClickThroughEnabled
    || mainWindowAlwaysOnTop
    || isTransparentPlayerBackgroundEnabled()
    || mainWindowSkipTaskbarEnabled
  );
  // One flat level, grouped by separators: window presence, whole-window modes, the individual
  // switches those modes are made of, then reset and quit. Every switch is one click away, and a
  // mode and its parts stay visible together so the checkboxes explain each other. The one
  // submenu is the wallpaper display: a list to pick from, not a switch.
  const wallpaperDisplayItem = isWallpaperModeSupportedPlatform() ? buildWallpaperDisplayTrayItem(locale) : null;
  const menu = Menu.buildFromTemplate([
    {
      label: isMainWindowVisible() ? locale.trayHideWindow : locale.trayShowWindow,
      enabled: hasMainWindow,
      click: () => {
        toggleMainWindowVisibility();
      },
    },
    {
      label: locale.trayOpenRemote,
      type: 'checkbox',
      checked: remoteOpen,
      click: () => {
        // Both createRemoteControlWindow and the window's 'closed' handler refresh the tray.
        if (remoteControlWindow && !remoteControlWindow.isDestroyed()) {
          remoteControlWindow.close();
        } else {
          createRemoteControlWindow();
        }
      },
    },
    ...(shouldShowRemoteUnlockTrayItem({ remoteOpen, clickThrough: remoteControlClickThroughEnabled }) ? [{
      label: locale.trayUnlockRemote,
      click: () => {
        setRemoteControlClickThroughEnabled(false);
      },
    }] : []),
    { type: 'separator' },
    {
      label: locale.trayDesktopLyricMode,
      type: 'checkbox',
      checked: isDesktopLyricModeActive(),
      enabled: hasMainWindow,
      click: () => {
        const nextEnabled = !isDesktopLyricModeActive();
        if (nextEnabled && isWallpaperModeEnabled()) {
          void enableDesktopLyricsLeavingWallpaperMode();
          return;
        }
        void setDesktopLyricMode(nextEnabled).then(() => {
          refreshTrayMenu();
        });
      },
    },
    ...(isWallpaperModeSupportedPlatform() ? [{
      label: locale.trayToggleWallpaperMode,
      type: 'checkbox',
      checked: isWallpaperModeEnabled(),
      click: () => {
        const nextEnabled = !isWallpaperModeEnabled();
        // NOTE: no Electron window calls here. Calling setAlwaysOnTop/setIgnoreMouseEvents
        // on the window right before the entry poisons the upcoming simple-full-screen
        // presentation (measured on-device: the content is presented 33pt low, leaving an
        // empty menu-bar strip above the wallpaper). The wallpaper entry asserts click-
        // through and the always-on-top state itself (state-only flip + level sink).
        const outcome = toggleWallpaperModeFromTray({
          nextEnabled,
          isEntryConfirmed: () => readStoredBoolean(WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY, false),
          requestConfirmation: () => requestWallpaperEntryConfirmation({ mainWindow, focusMainWindow, isClickThroughActive: () => mainWindowClickThroughEnabled }),
          writeWallpaperMode: enabled => store.set(WALLPAPER_MODE_SETTING_KEY, enabled),
          recordEntryConfirmed: () => store.set(WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY, true),
        });
        // When it asked, the click already flipped the checkbox; nothing is entered until the user confirms.
        refreshTrayMenu();
        if (outcome === 'switched') {
          scheduleWallpaperModeRelaunch(nextEnabled);
        }
      },
    }] : []),
    ...(wallpaperDisplayItem ? [wallpaperDisplayItem] : []),
    { type: 'separator' },
    {
      label: locale.trayTransparentBackground,
      type: 'checkbox',
      checked: isTransparentPlayerBackgroundEnabled(),
      enabled: hasMainWindow && !(process.platform === 'win32'
        && isWindowsWallpaperMode()
        && !isWindowsWallpaperTransparentSupported()),
      click: () => {
        void setMainWindowTransparentModeFromRemote(!isTransparentPlayerBackgroundEnabled()).then(() => {
          refreshTrayMenu();
        });
      },
    },
    {
      label: locale.trayToggleClickThrough,
      type: 'checkbox',
      checked: mainWindowClickThroughEnabled,
      enabled: hasMainWindow && !wallpaperOn,
      click: () => {
        setMainWindowClickThroughEnabled(!mainWindowClickThroughEnabled);
      },
    },
    {
      // Native Wayland ignores the request; the label says so, since a tray menu has no tooltip on Linux.
      label: windowAlwaysOnTopSupported ? locale.trayAlwaysOnTop : locale.trayAlwaysOnTopUnavailable,
      type: 'checkbox',
      checked: windowAlwaysOnTopSupported && mainWindowAlwaysOnTop,
      enabled: hasMainWindow && !wallpaperOn && windowAlwaysOnTopSupported,
      click: () => {
        setMainWindowAlwaysOnTop(!mainWindowAlwaysOnTop);
      },
    },
    {
      label: locale.trayHideTaskbar,
      type: 'checkbox',
      checked: mainWindowSkipTaskbarEnabled,
      enabled: hasMainWindow && !wallpaperOn,
      click: () => {
        persistMainWindowSkipTaskbarEnabled(!mainWindowSkipTaskbarEnabled);
      },
    },
    { type: 'separator' },
    {
      label: locale.trayResetWindow,
      enabled: canResetPresentation,
      click: () => {
        void resetMainWindowPresentation().then(() => {
          refreshTrayMenu();
        });
      },
    },
    { type: 'separator' },
    {
      label: locale.trayQuit,
      click: () => {
        app.quit();
      },
    },
  ]);

  appTray.setContextMenu(menu);
  appTray.setToolTip('Folia');
}

function ensureTray() {
  if (appTray) {
    refreshTrayMenu();
    return appTray;
  }

  try {
    appTray = new Tray(createTrayIconImage());
  } catch (error) {
    console.error('[Electron] Failed to create tray icon', error);
    return null;
  }

  appTray.on('click', () => {
    if (!isMainWindowVisible()) {
      focusMainWindow();
    }
  });
  refreshTrayMenu();
  return appTray;
}

// Retries the single-instance lock for a short window during a relaunch race
// (FOLIA_RELAUNCH=1): the old instance has just called app.exit() and is about to
// release the lock, so a fresh process may need a few attempts before it wins it.
function acquireSingleInstanceLock() {
  if (app.requestSingleInstanceLock()) {
    return true;
  }
  if (process.env.FOLIA_RELAUNCH !== '1') {
    return false; // ordinary second launch: behave as before (focus existing instance and quit)
  }
  const deadline = Date.now() + 10_000;
  return new Promise((resolve) => {
    const attempt = () => {
      if (app.requestSingleInstanceLock()) {
        return resolve(true);
      }
      if (Date.now() >= deadline) {
        return resolve(false);
      }
      setTimeout(attempt, 500);
    };
    attempt();
  });
}

async function ensureSystemProxySession() {
  const ses = session.defaultSession;
  await ses.setProxy({ mode: 'system' });
  await ses.forceReloadProxyConfig();
  await ses.closeAllConnections();
  return ses;
}

function isTrustedMainWindowContents(webContents) {
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    webContents &&
    webContents.id === mainWindow.webContents.id
  );
}

function isTrustedRemoteControlContents(webContents) {
  return Boolean(
    remoteControlWindow &&
    !remoteControlWindow.isDestroyed() &&
    webContents &&
    webContents.id === remoteControlWindow.webContents.id
  );
}

// The first-party predicate: the two windows that run the app with the preload - the main window and
// the remote-control window, which runs the same app and therefore the same online providers.
// Comparing webContents identity rejects every other window; it cannot stop script already running
// inside a trusted window - that is the CSP and preload layer's job, not this check's. A function
// declaration so that handlers registered anywhere in this file can name it.
function isFirstPartyWindowContents(event) {
  return isTrustedMainWindowContents(event.sender) || isTrustedRemoteControlContents(event.sender);
}

// IPC 处理函数只给第一方窗口：别的来源直接拒（D605，登记在 dev/dedicatus/ipcChannels.mjs）。
function firstParty(channel, handler) {
  return createSenderGuardedHandler({ channel, isTrusted: isFirstPartyWindowContents, handler });
}

// 带 preload 的第一方窗口不开别的窗口，也不导航到应用以外的页面（D605 复核，2026-11-08）：window.open、
// target="_blank"、中键点链接开出来的窗口会继承同一个 preload；窗口自己导航到外面的页面，那个页面同样带着
// preload，还会被上面的判断当成第一方。外面的地址一律交给系统浏览器（openExternalUrl 只放行 http(s)）。
function isolateFirstPartyWindow(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalUrl(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isSameAppPage(win.webContents.getURL(), url)) return;
    event.preventDefault();
    void openExternalUrl(url);
  });
}

function getMainWindowUrl() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return '';
  }

  return mainWindow.webContents.getURL() || '';
}

function isTrustedMainWindowRequest(webContents, permission, requestingOrigin, details) {
  return evaluateTrustedMainWindowRequest({
    isMainWindowContents: isTrustedMainWindowContents(webContents),
    webContentsPresent: Boolean(webContents),
    permission,
    mainWindowUrl: getMainWindowUrl(),
    requestingOrigin,
    details,
  });
}

function setupFileSystemAccessPermissionHandlers() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const trustedMainWindow = isTrustedMainWindowRequest(webContents, permission, requestingOrigin, details);
    const allowedPermission = isAllowedMainWindowPermission(permission, details);

    if (!trustedMainWindow || !allowedPermission) {
      return false;
    }

    return true;
  });

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const trustedMainWindow = isTrustedMainWindowRequest(webContents, permission, details?.requestingUrl, details);
    const exportingMainWindow = Boolean(videoExportWindowRestoreState) && isTrustedMainWindowContents(webContents);
    const allowedPermission = isAllowedMainWindowPermission(permission, details, exportingMainWindow);

    if (!trustedMainWindow || !allowedPermission) {
      return callback(false);
    }

    callback(true);
  });
}

function setupCorsBypassHandlers() {
  const ses = session.defaultSession;

  ses.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };
    const originUrl = details.url;

    let isTargetDomain = false;
    try {
      const parsedUrl = new URL(originUrl);
      const hostname = parsedUrl.hostname;
      isTargetDomain =
        // Folium 2.0: the rules source mods register with api.media.allow (electron/modSystem/mediaRules.cjs).
        Boolean(modSystem?.mediaRules.allows(details));
    } catch (error) {
      isTargetDomain = false;
    }

    if (isTargetDomain) {
      removeCorsResponseHeaders(responseHeaders);
      responseHeaders['Access-Control-Allow-Origin'] = ['*'];
      responseHeaders['Access-Control-Allow-Headers'] = ['*'];
      responseHeaders['Access-Control-Allow-Methods'] = ['GET, POST, OPTIONS, PUT, DELETE'];
    }

    callback({ cancel: false, responseHeaders });
  });

  ses.webRequest.onBeforeRedirect(details => {
    modSystem?.mediaRules.followRedirect(details);
  });
}

function removeCorsResponseHeaders(responseHeaders) {
  for (const headerName of Object.keys(responseHeaders)) {
    const normalizedHeaderName = headerName.toLowerCase();
    if (
      normalizedHeaderName === 'access-control-allow-origin' ||
      normalizedHeaderName === 'access-control-allow-headers' ||
      normalizedHeaderName === 'access-control-allow-methods'
    ) {
      delete responseHeaders[headerName];
    }
  }
}

function isAllowedLyricProxyHost(hostname) {
  return (
    hostname === 'api.amll.dev' ||
    // Folium 2.0: `sources[].lyricRelayHosts` of a running source mod (listed in its enable confirmation).
    Boolean(modSystem?.isLyricRelayHost(hostname))
  );
}

// AMLL TTML DB 官方 API（#515）。UA 由渲染进程按构建信息拼好放在请求头里，这里原样转发。
const AMLL_API_TIMEOUT_MS = 5000;

function isAmllDbHost(hostname) {
  return hostname === 'api.amll.dev';
}

// A request of the host's anonymous lyric fallback (`init.use === 'fallback'`): let through by the shared table only,
// for the platforms this build carries (electron/lyricFallbackRelay.cjs). It goes out through Node's fetch, which
// carries no cookie of the app's sessions. Answers rather than throws, so that the page can tell the relay's own
// refusal or failure (`relay`) from the platform's answer.
let lyricFallbackRelay = null;
function proxyLyricFallbackRequest(targetUrlStr, init) {
  lyricFallbackRelay ??= createDesktopLyricFallbackRelay({ packaged: app.isPackaged, appPath: app.getAppPath(), env: process.env });
  return lyricFallbackRelay(targetUrlStr, init);
}

async function proxyLyricRequest(targetUrlStr, init = {}) {
  if (init?.use === 'fallback') {
    return proxyLyricFallbackRequest(targetUrlStr, init);
  }
  const targetUrl = new URL(targetUrlStr);
  const hostname = targetUrl.hostname;
  const isAmllDbRequest = isAmllDbHost(hostname);

  if (!isAllowedLyricProxyHost(hostname)) {
    throw new Error(`Forbidden lyric proxy host: ${hostname}`);
  }

  if (isAmllDbRequest) {
    console.log(`[AMLL Proxy] ${typeof init?.method === 'string' ? init.method : 'GET'} ${targetUrl.toString()}`);
  }

  const headers = new Headers(init?.headers || {});
  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');
  headers.delete('origin');
  headers.delete('referer');

  const response = await fetch(targetUrl.toString(), {
    method: typeof init?.method === 'string' ? init.method : 'GET',
    headers,
    body: init?.body,
    ...(isAmllDbRequest ? { signal: AbortSignal.timeout(AMLL_API_TIMEOUT_MS) } : {}),
  });

  if (isAmllDbRequest) {
    console.log(`[AMLL Proxy] Response ${response.status} ${targetUrl.toString()}`);
  }

  const normalizedHeaders = {};
  for (const [key, value] of response.headers.entries()) {
    normalizedHeaders[key] = value;
  }

  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    headers: normalizedHeaders,
    bodyText: await response.text(),
  };
}

function normalizeDebugSelector(selector) {
  if (typeof selector !== 'string') {
    return '';
  }

  return selector.trim().slice(0, 512);
}

async function withMainWindowDebugger(task) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Main window is not available.');
  }

  const { debugger: webDebugger } = mainWindow.webContents;
  const attachedHere = !webDebugger.isAttached();

  if (attachedHere) {
    webDebugger.attach('1.3');
  }

  try {
    await webDebugger.sendCommand('DOM.enable');
    await webDebugger.sendCommand('CSS.enable');
    return await task(webDebugger);
  } finally {
    if (attachedHere && webDebugger.isAttached()) {
      webDebugger.detach();
    }
  }
}

async function getRenderedFontReport(selector) {
  const normalizedSelector = normalizeDebugSelector(selector);

  if (!normalizedSelector) {
    throw new Error('A non-empty CSS selector is required.');
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Main window is not available.');
  }

  const elementSummary = await mainWindow.webContents.executeJavaScript(`
    (() => {
      const element = document.querySelector(${JSON.stringify(normalizedSelector)});
      if (!element) {
        return null;
      }

      const style = window.getComputedStyle(element);
      return {
        selector: ${JSON.stringify(normalizedSelector)},
        tagName: element.tagName,
        className: element.className || '',
        textSample: (element.textContent || '').trim().slice(0, 160),
        declaredFontFamily: style.fontFamily,
        declaredFontSize: style.fontSize,
        declaredFontWeight: style.fontWeight,
      };
    })()
  `, true);

  if (!elementSummary) {
    throw new Error(`No element matched selector: ${normalizedSelector}`);
  }

  const platformFonts = await withMainWindowDebugger(async (webDebugger) => {
    const { root } = await webDebugger.sendCommand('DOM.getDocument', { depth: -1 });
    const { nodeId } = await webDebugger.sendCommand('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: normalizedSelector,
    });

    if (!nodeId) {
      throw new Error(`No element matched selector: ${normalizedSelector}`);
    }

    const result = await webDebugger.sendCommand('CSS.getPlatformFontsForNode', { nodeId });
    return Array.isArray(result.fonts) ? result.fonts : [];
  });

  return {
    ...elementSummary,
    platformFonts,
  };
}

async function fetchWithOptionalSystemProxy(url, options, useSystemProxy) {
  if (!useSystemProxy) {
    return fetch(url, options);
  }

  const ses = await ensureSystemProxySession();
  const proxy = await ses.resolveProxy(typeof url === 'string' ? url : url.url);
  console.log('[AI Proxy] resolved proxy for request:', proxy);
  return bindSafeNetFetch(electronNet, ses)(url, options);
}

function getUpdateCheckEnabled() {
  const configured = store.get(ENABLE_UPDATE_CHECK_SETTING_KEY);
  return configured === undefined ? true : Boolean(configured);
}

function getAutoUpdateEnabled() {
  return Boolean(store.get(ENABLE_AUTO_UPDATE_SETTING_KEY));
}

function normalizeVersion(value) {
  return typeof value === 'string' ? value.trim().replace(/^v/i, '') : '';
}

function getPackagedReleaseChannel() {
  try {
    const packageJsonPath = path.join(app.getAppPath(), 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    return packageJson.foliaReleaseChannel;
  } catch {
    return null;
  }
}

function getCurrentReleaseChannel() {
  return resolveReleaseChannel(
    app.getVersion(),
    store.get(UPDATE_CHANNEL_SETTING_KEY) || getPackagedReleaseChannel(),
  );
}

function normalizeUpdateChannelSelection(value) {
  const channel = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return channel === 'realeco' || channel === 'limo' || channel === 'cielo' ? channel : null;
}

function getUpdateCheckSupportReason() {
  return getCurrentReleaseChannel().updateEnabled ? null : 'channel';
}

function isUpdateCheckSupported() {
  return getUpdateCheckSupportReason() === null;
}

function isDevUpdatePreviewEnabled() {
  return process.env.ELECTRON_DEV === 'true' && process.env.FOLIA_DEV_UPDATE_PREVIEW === 'true';
}

// The preview's version as if GitHub could not be read and a mirror found it: the download then fails.
function isDevUpdatePreviewGithubFailed() {
  return isDevUpdatePreviewEnabled() && process.env.FOLIA_DEV_UPDATE_PREVIEW_GITHUB_FAILED === 'true';
}

// Builds a believable next patch version so the preview stays aligned with package metadata.
function getDevUpdatePreviewVersion() {
  const currentVersion = normalizeVersion(app.getVersion());
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(currentVersion);

  if (!match) {
    return '999.0.0';
  }

  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function isAutoUpdaterSupported() {
  return (
    process.platform === 'win32' &&
    isUpdateCheckSupported() &&
    app.isPackaged &&
    process.env.ELECTRON_DEV !== 'true' &&
    process.env.NODE_ENV !== 'development'
  );
}

function getAutoUpdateSupportReason() {
  if (!getCurrentReleaseChannel().updateEnabled) {
    return 'channel';
  }
  return process.platform === 'win32' ? null : 'system';
}

function isPackagedUpdateRuntime() {
  return app.isPackaged && process.env.ELECTRON_DEV !== 'true' && process.env.NODE_ENV !== 'development';
}

// Which of the updater's downloads (only the changed blocks, or the whole installer) is running.
const updateDownloadPhase = createUpdateDownloadPhase();
let lastUpdateDownloadMode = null;
let updateLog = null;

function getUpdateLog() {
  if (!updateLog) {
    updateLog = createUpdateLog({ filePath: path.join(app.getPath('userData'), 'logs', 'updater.log') });
  }
  return updateLog;
}

// Run before every download the updater starts: removes a cached blockmap that does not describe the
// cached installer, which would make the differential download fail (electron/updateCachedBlockmap.cjs).
// Not during a download, which has read its blockmap already.
function prepareUpdaterCacheForDownload() {
  if (process.platform !== 'win32' || updateState.status === 'downloading') {
    return;
  }
  const cacheDir = getUpdaterCacheDir({
    resourcesPath: process.resourcesPath,
    localAppData: process.env.LOCALAPPDATA,
    homeDir: app.getPath('home'),
  });
  if (!cacheDir) {
    return;
  }
  const line = describeCachedBlockmapCheck(removeStaleCachedBlockmap(cacheDir), app.getVersion());
  if (line) {
    getUpdateLog()[line.level](line.text);
  }
}

const updateState = {
  status: 'idle',
  currentVersion: normalizeVersion(app.getVersion()),
  availableVersion: null,
  updateUrl: FOLIA_RELEASES_URL,
  error: null,
  lastCheckedAt: null,
  downloadProgress: null,
  // Where the last found version came from: 'github', or 'mirror' when GitHub could not be read and a
  // public proxy answered instead. The updater can only download what it has read from GitHub itself.
  checkedVia: null,
  // The last request to GitHub for this update (the check, or the download) failed: the settings
  // page then offers the two network drives up front.
  githubFailed: false,
};

function getUpdateStatus() {
  const availableVersion = updateState.availableVersion;
  const isDevPreview = isDevUpdatePreviewEnabled();

  return {
    ...updateState,
    supported: isDevPreview || isAutoUpdaterSupported(),
    updateCheckSupported: isDevPreview || isUpdateCheckSupported(),
    updateCheckSupportReason: isDevPreview ? null : getUpdateCheckSupportReason(),
    platform: process.platform,
    updateCheckEnabled: getUpdateCheckEnabled(),
    autoUpdateEnabled: getAutoUpdateEnabled(),
    autoUpdateSupported: isDevPreview || isAutoUpdaterSupported(),
    autoUpdateSupportReason: isDevPreview ? null : getAutoUpdateSupportReason(),
    lastSeenVersion: store.get(LAST_SEEN_UPDATE_VERSION_SETTING_KEY) || null,
    updateSeen: Boolean(
      availableVersion &&
      store.get(LAST_SEEN_UPDATE_VERSION_SETTING_KEY) === availableVersion
    ),
  };
}

function publishUpdateStatus() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.webContents.send('update-status-changed', getUpdateStatus());
}

function setUpdateState(patch) {
  Object.assign(updateState, patch);
  publishUpdateStatus();
}

// Load electron-updater lazily so updater failures don't block the main window.
function ensureAutoUpdater() {
  if (autoUpdater !== null) {
    return autoUpdater;
  }

  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (error) {
    console.error('[Updater] Failed to load electron-updater', error);
    autoUpdater = false;
  }

  return autoUpdater || null;
}

function setupAutoUpdater() {
  const updater = ensureAutoUpdater();
  if (!updater) {
    setUpdateState({
      status: isAutoUpdaterSupported() ? 'error' : 'idle',
      error: isAutoUpdaterSupported() ? 'Failed to initialize auto updater.' : null,
      downloadProgress: null,
    });
    return;
  }

  updater.logger = getUpdateLog();
  updater.autoDownload = false;
  if (getCurrentReleaseChannel().updateEnabled) {
    configureAutoUpdaterChannel(updater);
  }
  updater.autoInstallOnAppQuit = false;

  updater.on('checking-for-update', () => {
    setUpdateState({ status: 'checking', error: null, downloadProgress: null });
  });

  updater.on('update-available', (info) => {
    const version = normalizeVersion(info?.version);
    updateDownloadPhase.setInstaller(info);
    if (updateState.status !== 'downloading') {
      // No download running: the next one, started by the updater itself when auto-update is on, is new.
      updateDownloadPhase.restart();
      lastUpdateDownloadMode = null;
    }
    setUpdateState({
      status: 'available',
      availableVersion: version || null,
      updateUrl: getReleaseUrl(getCurrentReleaseChannel().id, version, FOLIA_RELEASES_URL),
      error: null,
      lastCheckedAt: Date.now(),
      downloadProgress: null,
      checkedVia: 'github',
      githubFailed: false,
    });
  });

  updater.on('update-not-available', () => {
    setUpdateState({
      status: 'latest',
      availableVersion: null,
      updateUrl: FOLIA_RELEASES_URL,
      error: null,
      lastCheckedAt: Date.now(),
      downloadProgress: null,
      checkedVia: 'github',
      githubFailed: false,
    });
  });

  updater.on('download-progress', (progress) => {
    const { mode, fallback } = updateDownloadPhase.phaseOf(progress);
    if (mode !== null && mode !== lastUpdateDownloadMode) {
      getUpdateLog().info(fallback
        ? 'Differential download failed, downloading the full installer'
        : `Downloading the update: ${mode}`);
      lastUpdateDownloadMode = mode;
    }
    setUpdateState({
      status: 'downloading',
      error: null,
      downloadProgress: {
        percent: typeof progress.percent === 'number' ? progress.percent : 0,
        transferred: progress.transferred,
        total: progress.total,
        mode,
        fallback,
      },
      githubFailed: false,
    });
  });

  updater.on('update-downloaded', (info) => {
    setUpdateState({
      status: 'downloaded',
      availableVersion: normalizeVersion(info?.version) || updateState.availableVersion,
      error: null,
      downloadProgress: null,
      githubFailed: false,
    });
  });

  updater.on('error', (error) => {
    if (updaterCheckRunning) {
      return;
    }
    setUpdateState({
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
      downloadProgress: null,
      githubFailed: true,
    });
  });
}

// Runs the updater's check of GitHub, waiting at most UPDATER_CHECK_TIMEOUT_MS for it. A check that
// is given up on keeps running; the updater hands it to the next caller instead of starting another.
function runUpdaterCheck(updater) {
  updaterCheckRunning = true;
  const check = Promise.resolve(updater.checkForUpdates()).finally(() => {
    updaterCheckRunning = false;
  });
  return settleWithin(check, UPDATER_CHECK_TIMEOUT_MS, 'GitHub update check timed out.');
}

function configureAutoUpdaterChannel(updater) {
  const releaseChannel = getCurrentReleaseChannel();
  updater.channel = releaseChannel.updaterChannel;
  updater.allowPrerelease = releaseChannel.allowPrerelease;

  const providerConfig = getUpdateProviderConfig(releaseChannel, FOLIA_GITHUB_REPOSITORY);
  if (providerConfig) {
    updater.setFeedURL(providerConfig);
  }
}

async function downloadAvailableUpdate() {
  if (isDevUpdatePreviewEnabled()) {
    setUpdateState(isDevUpdatePreviewGithubFailed()
      ? { status: 'error', error: 'net::ERR_CONNECTION_RESET', downloadProgress: null, githubFailed: true }
      : { status: 'downloaded', error: null, downloadProgress: null });
    return getUpdateStatus();
  }

  if (!isAutoUpdaterSupported()) {
    setUpdateState({ status: 'unsupported', error: null });
    return getUpdateStatus();
  }

  const updater = ensureAutoUpdater();
  if (!updater) {
    setUpdateState({
      status: 'error',
      error: 'Failed to initialize auto updater.',
      downloadProgress: null,
    });
    return getUpdateStatus();
  }

  if (!updateState.availableVersion) {
    await checkForUpdates({ manual: true });
  } else if (updateState.checkedVia === 'mirror') {
    // The version came through a proxy: the updater downloads only against metadata it has read
    // from GitHub itself, so it reads it now. Failing here leaves the found version and the drives.
    try {
      updater.autoDownload = false;
      await runUpdaterCheck(updater);
    } catch (error) {
      console.warn('[Updater] GitHub still unreachable before download', error);
      setUpdateState({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        downloadProgress: null,
        githubFailed: true,
      });
    }
  }

  if (!updateState.availableVersion || updateState.checkedVia !== 'github') {
    return getUpdateStatus();
  }

  try {
    // The updater hands back the running download instead of starting another: only a new one starts over.
    if (updateState.status !== 'downloading') {
      prepareUpdaterCacheForDownload();
      updateDownloadPhase.restart();
      lastUpdateDownloadMode = null;
    }
    setUpdateState({ status: 'downloading', error: null, downloadProgress: null });
    await updater.downloadUpdate();
  } catch (error) {
    setUpdateState({
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
      downloadProgress: null,
      githubFailed: true,
    });
  }

  return getUpdateStatus();
}

async function checkForUpdates({ manual = false } = {}) {
  if (isDevUpdatePreviewEnabled()) {
    const availableVersion = getDevUpdatePreviewVersion();
    setUpdateState({
      status: 'available',
      availableVersion,
      updateUrl: getReleaseUrl(getCurrentReleaseChannel().id, availableVersion, FOLIA_RELEASES_URL),
      error: null,
      lastCheckedAt: Date.now(),
      downloadProgress: null,
      checkedVia: isDevUpdatePreviewGithubFailed() ? 'mirror' : 'github',
      githubFailed: isDevUpdatePreviewGithubFailed(),
    });
    return getUpdateStatus();
  }

  if (!getUpdateCheckEnabled() && !manual) {
    setUpdateState({ status: 'disabled', error: null, downloadProgress: null });
    return getUpdateStatus();
  }

  if (!isUpdateCheckSupported()) {
    setUpdateState({ status: 'unsupported', error: null, downloadProgress: null });
    return getUpdateStatus();
  }

  if (!isPackagedUpdateRuntime()) {
    setUpdateState({ status: 'idle', error: null, downloadProgress: null });
    return getUpdateStatus();
  }

  if (!isAutoUpdaterSupported()) {
    return checkForManualUpdateAvailability();
  }

  try {
    const updater = ensureAutoUpdater();
    if (!updater) {
      throw new Error('Failed to initialize auto updater.');
    }

    updater.autoDownload = getAutoUpdateEnabled();
    if (updater.autoDownload) {
      // The updater starts the download itself when the check finds an update.
      prepareUpdaterCacheForDownload();
    }
    await runUpdaterCheck(updater);
  } catch (error) {
    // GitHub could not be read: the public proxies can still say whether there is a new version.
    console.warn('[Updater] GitHub update check failed, asking the mirrors', error);
    return checkForManualUpdateAvailability({ githubError: error });
  }

  return getUpdateStatus();
}

// Reads one update metadata file through its own session, so refreshing proxy state cannot interrupt
// playback, provider requests or other live connections on the default one. Through net.request, not
// session.fetch: a mirror answering a status outside 200-599 would make Electron's fetch throw out of reach
// of any catch and take the main process down (netRequestText.cjs).
function readUpdateMetadataText(url, signal) {
  return readNetRequestText({
    net: electronNet,
    session: session.fromPartition('folia-update-check'),
    url,
    headers: {
      Accept: 'text/yaml, text/plain',
      'User-Agent': `Folia/${app.getVersion()}`,
    },
    signal,
    maxBytes: 256 * 1024,
  });
}

// Finds the newest version without the updater: from GitHub, then from the public proxies when GitHub
// cannot be read. `githubError` says the updater has just failed to read GitHub, which is not tried again.
async function checkForManualUpdateAvailability({ githubError = null } = {}) {
  const releaseChannel = getCurrentReleaseChannel();
  const discovery = getUpdateDiscoveryConfig(releaseChannel, FOLIA_GITHUB_REPOSITORY);
  if (!discovery) {
    setUpdateState({ status: 'unsupported', error: null, availableVersion: null, downloadProgress: null });
    return getUpdateStatus();
  }

  setUpdateState({ status: 'checking', error: null, downloadProgress: null });

  let found = null;
  try {
    const ses = session.fromPartition('folia-update-check');
    await ses.setProxy({ mode: 'system' });
    await ses.forceReloadProxyConfig();
    found = await discoverUpdateVersion({ githubUrl: discovery.url, readText: readUpdateMetadataText, githubError });
  } catch (error) {
    setUpdateState({
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
      lastCheckedAt: Date.now(),
      downloadProgress: null,
      githubFailed: true,
    });
    return getUpdateStatus();
  }

  const hasUpdate = compareVersions(found.version, app.getVersion()) > 0;
  setUpdateState({
    status: hasUpdate ? 'available' : 'latest',
    availableVersion: hasUpdate ? found.version : null,
    updateUrl: hasUpdate
      ? getReleaseUrl(releaseChannel.id, found.version, FOLIA_RELEASES_URL)
      : FOLIA_RELEASES_URL,
    error: null,
    lastCheckedAt: Date.now(),
    downloadProgress: null,
    checkedVia: found.via,
    githubFailed: found.via === 'mirror',
  });

  return getUpdateStatus();
}

function markUpdateSeen(version) {
  const normalizedVersion = normalizeVersion(version || updateState.availableVersion);

  if (normalizedVersion) {
    store.set(LAST_SEEN_UPDATE_VERSION_SETTING_KEY, normalizedVersion);
  }

  publishUpdateStatus();
  return getUpdateStatus();
}

async function openUpdateReleasePage(version) {
  const normalizedVersion = normalizeVersion(version || updateState.availableVersion);
  const url = normalizedVersion
    ? getReleaseUrl(getCurrentReleaseChannel().id, normalizedVersion, FOLIA_RELEASES_URL)
    : updateState.updateUrl || FOLIA_RELEASES_URL;

  await shell.openExternal(url);
  return true;
}

// External links are restricted to http(s) before reaching shell.openExternal: any other scheme
// would be handed to the OS as a protocol launch (file:// opens local paths, ms-settings: reaches
// system panes, anything else depends on what the machine has registered). Scope, stated plainly:
// this limits what an untrusted URL can trigger once a renderer is compromised or a compromised
// surface feeds strings here - it is not privilege escalation by itself, and the registered protocol
// handlers decide the impact. Every in-app caller passes a plain https URL, so the allowlist costs
// nothing. The validation and the opener live in externalUrlPolicy.cjs so both can be loaded and
// tested without starting the app; this file wires the production shell into that factory.
const openExternalUrl = createExternalUrlOpener({
  openExternal: (resolved) => shell.openExternal(resolved),
  // 不把被拒的字符串写进日志：它本身就是不可信内容。
  onBlocked: () => console.warn('[main] blocked openExternal for a non-http(s) URL'),
});

function scheduleStartupUpdateCheck() {
  if (isDevUpdatePreviewEnabled()) {
    void checkForUpdates({ manual: true });
    return;
  }

  if (!getUpdateCheckEnabled()) {
    setUpdateState({ status: 'disabled', error: null });
    return;
  }

  if (!isUpdateCheckSupported()) {
    setUpdateState({ status: 'unsupported', error: null });
    return;
  }

  if (!isPackagedUpdateRuntime()) {
    setUpdateState({ status: 'idle', error: null });
    return;
  }

  setTimeout(() => {
    checkForUpdates().catch((error) => {
      setUpdateState({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, 4500);
}

function getGeminiResponseSchema() {
  return {
    type: 'OBJECT',
    properties: {
      light: {
        type: 'OBJECT',
        description: 'Theme optimized for light/daylight mode',
        properties: {
          name: { type: 'STRING', description: 'A creative name for this light theme in Chinese, strictly limited to 10 characters or less' },
          description: { type: 'STRING', description: 'A creative 1-sentence description of the mood or visual concept in Chinese, strictly limited to 15 to 30 Chinese characters' },
          backgroundColor: { type: 'STRING', description: 'Hex code for light background (whites, creams, pastels)' },
          primaryColor: { type: 'STRING', description: 'Hex code for main text (dark color for contrast)' },
          accentColor: { type: 'STRING', description: 'Hex code for highlighted text/effects' },
          secondaryColor: { type: 'STRING', description: 'Hex code for secondary elements (must contrast with light bg)' },
          wordColors: {
            type: 'ARRAY',
            description: 'List of exact emotional standalone words from the source text and their specific colors; Latin-script words must not contain punctuation or spaces',
            items: {
              type: 'OBJECT',
              properties: {
                word: { type: 'STRING' },
                color: { type: 'STRING' },
              },
              required: ['word', 'color'],
            },
          },
          lyricsIcons: {
            type: 'ARRAY',
            description: 'List of Lucide icon names related to the source text',
            items: { type: 'STRING' }
          },
        },
        required: ['name', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor'],
      },
      dark: {
        type: 'OBJECT',
        description: 'Theme optimized for dark/midnight mode',
        properties: {
          name: { type: 'STRING', description: 'A creative name for this dark theme in Chinese, strictly limited to 10 characters or less' },
          description: { type: 'STRING', description: 'A creative 1-sentence description of the mood or visual concept in Chinese, strictly limited to 15 to 30 Chinese characters' },
          backgroundColor: { type: 'STRING', description: 'Hex code for dark background (deep colors)' },
          primaryColor: { type: 'STRING', description: 'Hex code for main text (light color for contrast)' },
          accentColor: { type: 'STRING', description: 'Hex code for highlighted text/effects' },
          secondaryColor: { type: 'STRING', description: 'Hex code for secondary elements (must contrast with dark bg)' },
          wordColors: {
            type: 'ARRAY',
            description: 'List of exact emotional standalone words from the source text and their specific colors; Latin-script words must not contain punctuation or spaces',
            items: {
              type: 'OBJECT',
              properties: {
                word: { type: 'STRING' },
                color: { type: 'STRING' },
              },
              required: ['word', 'color'],
            },
          },
          lyricsIcons: {
            type: 'ARRAY',
            description: 'List of Lucide icon names related to the source text',
            items: { type: 'STRING' }
          },
        },
        required: ['name', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor'],
      },
    },
    required: ['light', 'dark'],
  };
}

const THEME_JSON_SCHEMA_NAME = 'dual_theme';
// What the theme's answer needs. Attempts that cannot switch reasoning off get room for it on top
// (shared/ai/aiTasks.mjs), so this no longer depends on the provider.
const THEME_MAX_OUTPUT_TOKENS = 8192;
const THEME_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    light: {
      type: 'object',
      additionalProperties: false,
      description: 'Theme optimized for light/daylight mode',
      properties: {
        name: { type: 'string', description: 'A creative name for this light theme in Chinese, strictly limited to 10 characters or less' },
        description: { type: 'string', description: 'A creative 1-sentence description of the mood or visual concept in Chinese, strictly limited to 15 to 30 Chinese characters' },
        backgroundColor: { type: 'string', description: 'Hex code for light background' },
        primaryColor: { type: 'string', description: 'Hex code for main text (dark)' },
        accentColor: { type: 'string', description: 'Hex code for highlighted text/effects' },
        secondaryColor: { type: 'string', description: 'Hex code for secondary elements' },
        wordColors: {
          type: 'array',
          description: 'List of exact emotional standalone words from the source text and their specific colors; Latin-script words must not contain punctuation or spaces',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              word: { type: 'string' },
              color: { type: 'string' },
            },
            required: ['word', 'color'],
          },
        },
        lyricsIcons: {
          type: 'array',
          description: 'List of Lucide icon names related to the source text',
          items: { type: 'string' }
        },
      },
      required: ['name', 'description', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor', 'wordColors', 'lyricsIcons'],
    },
    dark: {
      type: 'object',
      additionalProperties: false,
      description: 'Theme optimized for dark/midnight mode',
      properties: {
        name: { type: 'string', description: 'A creative name for this dark theme in Chinese, strictly limited to 10 characters or less' },
        description: { type: 'string', description: 'A creative 1-sentence description of the mood or visual concept in Chinese, strictly limited to 15 to 30 Chinese characters' },
        backgroundColor: { type: 'string', description: 'Hex code for dark background' },
        primaryColor: { type: 'string', description: 'Hex code for main text (light)' },
        accentColor: { type: 'string', description: 'Hex code for highlighted text/effects' },
        secondaryColor: { type: 'string', description: 'Hex code for secondary elements' },
        wordColors: {
          type: 'array',
          description: 'List of exact emotional standalone words from the source text and their specific colors; Latin-script words must not contain punctuation or spaces',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              word: { type: 'string' },
              color: { type: 'string' },
            },
            required: ['word', 'color'],
          },
        },
        lyricsIcons: {
          type: 'array',
          description: 'List of Lucide icon names related to the source text',
          items: { type: 'string' }
        },
      },
      required: ['name', 'description', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor', 'wordColors', 'lyricsIcons'],
    },
  },
  required: ['light', 'dark'],
};

function buildThemeSystemPrompt(includeSchemaText = false) {
  const instructionPrompt = `Analyze the mood of the provided song source text and generate TWO visual theme configurations for a music player - one for LIGHT mode and one for DARK mode.

DUAL THEME REQUIREMENTS:
1. Generate TWO complete themes: one optimized for LIGHT/DAYLIGHT mode, one for DARK/MIDNIGHT mode.
2. Both themes should capture the SAME emotional essence of the source text, but with appropriate color palettes for their respective modes.
3. The theme names must be in Chinese and strictly limited to 10 characters or less. They should reflect both the mood AND the mode (e.g., "忧郁破晓" for light, "忧郁子夜" for dark).
4. The theme description must be a brief, emotional sentence in Chinese (strictly limited to 15 to 30 Chinese characters) reflecting a stream-of-consciousness style with youth and literary characteristics, capturing a listener's immediate emotional reaction to this song. Do not write formal analytical text. Must be written from a first-person listener perspective.
   GUIDELINES FOR THE EXPRESSIVE STYLE:
   - Stream of Consciousness & Literary Vibe: Emphasize poetic, reflective, or introspective thoughts (e.g., emotional connection, existential thoughts, quiet solitude).
   - Youth & Nostalgia: Associate the mood with nostalgic memories of youth, dreams, seasons, or romantic longing.
   - Spatial & Situational Synesthesia: Translate the music's vibe into a vivid situation, atmosphere, weather, or imagery (e.g., summer breeze, starry sky, quiet room).
   Examples for reference: "戴上耳机的那一刻，喧嚣的世界瞬间消失了。", "然后，这份爱编织了太阳和所有星星", "你的世界，也包括我在内吗？", "微醺的夏夜吹拂过一阵海风。", "青春是一种眺望的姿态！", "仿佛回到了那个满是汽水味和单车后座的夏天。"。

SOURCE MODE:
1. If 'Pure instrumental' is yes, the source text below is the song title of a pure instrumental track, not lyrics.
2. If 'Pure instrumental' is no, the source text below is a lyrics snippet.
3. Base your mood inference only on the provided source text.

COLOR & THEME GENERATION WORKFLOW:
1. First, identify 10-20 key emotional standalone words from the source text that represent the core mood and atmosphere of the song.
2. Assign a specific, representative color to each of these key emotional standalone words under 'wordColors'.
3. Based on the emotional direction and colors of these identified words, construct the overall color palettes (backgroundColor, primaryColor, secondaryColor, accentColor) for the light and dark themes.
4. Coordinated Colors: The colors assigned in 'wordColors' must be designed in coordination and harmony with the overall color schemes of the themes.

LIGHT THEME RULES:
- Use LIGHT backgrounds. Avoid defaulting to pure white background for every light theme. Generate diverse and rich light-colored backgrounds (e.g., warm creams, soft pastel blues, pale sage greens, gentle peach, warm sands, pale lavenders) that directly match the song's mood.
- Ensure text/icons are dark enough for contrast, but avoid defaulting to pure black (#000000). Generate a very dark tone that coordinates with the background color's hue (e.g., deep navy, dark charcoal, dark plum).
- 'accentColor' must be visible against the light background.

DARK THEME RULES:
- Use DARK backgrounds. Avoid generic pure black backgrounds; use rich, diverse dark colors (e.g., deep midnight blue, dark forest green, charcoal gray, dark plum, deep chocolate, burgundy) matching the song's mood.
- Ensure text/icons are light enough for contrast, but avoid defaulting to pure white (#ffffff). Generate a very bright, soft tone that coordinates with the background color's hue (e.g., soft sky blue, pale mint green, light warm cream).
- 'accentColor' must contrast with the dark background and should be creatively derived from the song's specific mood (e.g., soft blues, mint greens, warm corals, lavender, pale gold) rather than defaulting to generic bright yellow.

SHARED RULES FOR BOTH THEMES:
1. 'secondaryColor': MUST have sufficient contrast against 'backgroundColor'.
2. 'wordColors' and 'lyricsIcons' should be the SAME for both themes (they represent the source text's meaning).

IMPORTANT for 'wordColors':
1. Extract 10-20 emotional standalone words. For Latin-script text, each 'word' MUST be one complete word only, not a phrase.
2. CRITICAL: Do NOT include punctuation, apostrophes, curly quotes, hyphens, or spaces in Latin-script 'word' values. Use clean whole words like "train", "gone", "hidden", "cities"; do NOT return "train’s gone", "well-hidden", "set me free", or "shun the light".
3. Avoid function words such as articles, prepositions, pronouns, particles, and auxiliaries (for example: the, a, an, to, me, and, of, in, on).
4. For CJK lyrics, short meaningful semantic terms may contain multiple CJK characters, but do not select single particles unless they are emotionally meaningful.
5. The 'word' field MUST match text from the source snippet after removing surrounding punctuation. If the pure-instrumental title is very short, using the exact full title as a phrase is allowed.

IMPORTANT for 'lyricsIcons':
1. Identify 3-5 visual concepts/objects mentioned in or strongly implied by the source text.
2. Return them as valid Lucide React icon names (PascalCase).`;

  const schemaPrompt = includeSchemaText ? `
Response MUST be a valid JSON object. Do not include markdown formatting like \`\`\`json. Just the raw JSON.

JSON Schema:
${JSON.stringify(THEME_JSON_SCHEMA, null, 2)}` : '';

  return `${instructionPrompt}${schemaPrompt}`;
}

function buildThemeSourcePrompt(snippet, isPureMusic, songTitle) {
  return `Pure instrumental: ${isPureMusic ? 'yes' : 'no'}
${isPureMusic && songTitle ? `Song title: ${songTitle}\n` : ''}Source snippet:
${snippet}`;
}

const fsp = fs.promises;

async function ensureAudioCacheDirectory() {
  await fsp.mkdir(getAudioCacheDirectory(), { recursive: true });
}

async function hasAudioCacheEntry(cacheKey) {
  const { dataPath } = getAudioCachePaths(cacheKey);

  try {
    await fsp.access(dataPath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readAudioCacheEntry(cacheKey) {
  const { dataPath, metaPath } = getAudioCachePaths(cacheKey);

  try {
    const [dataBuffer, rawMeta] = await Promise.all([
      fsp.readFile(dataPath),
      fsp.readFile(metaPath, 'utf-8').catch(() => null),
    ]);

    // Mark it as recently used, so pruning evicts by last play rather than by first download.
    // Access time would say this without a write, but Windows ships with atime updates off, so
    // the only field that survives a round trip is the one we set ourselves.
    const now = new Date();
    fsp.utimes(dataPath, now, now).catch(() => {});

    let mimeType = 'audio/mpeg';
    if (rawMeta) {
      try {
        const parsedMeta = JSON.parse(rawMeta);
        if (typeof parsedMeta.mimeType === 'string' && parsedMeta.mimeType.trim()) {
          mimeType = parsedMeta.mimeType;
        }
      } catch {
        // Ignore malformed metadata and keep the default content type.
      }
    }

    return {
      found: true,
      data: dataBuffer,
      mimeType,
    };
  } catch {
    return {
      found: false,
      data: null,
      mimeType: null,
    };
  }
}

/**
 * Lists original cached files for shared pruning and storage statistics.
 */
async function listAudioCacheEntries() {
  const audioDirectory = getAudioCacheDirectory();
  try {
    const names = (await fsp.readdir(audioDirectory)).filter((name) => name.endsWith('.bin'));
    return Promise.all(names.map(async (name) => {
      const stat = await fsp.stat(path.join(audioDirectory, name));
      return { name, size: stat.size, usedAt: stat.mtimeMs };
    }));
  } catch {
    return [];
  }
}

async function removeAudioCacheEntry(name) {
  if (!/^[a-zA-Z0-9_-]+\.bin$/.test(String(name || ''))) return;
  const base = path.join(getAudioCacheDirectory(), name.replace(/\.bin$/, ''));
  await Promise.allSettled([
    fsp.rm(`${base}.bin`, { force: true }),
    fsp.rm(`${base}.json`, { force: true }),
  ]);
}

/** Every file the media-cache budget counts: original audio, transcodes, and source mods' own. */
async function listMediaCacheEntries() {
  const [audioEntries, transcodeEntries, sourceEntries] = await Promise.all([
    listAudioCacheEntries(),
    transcodeService.listCacheEntries(),
    // What the running source mods keep in caches of their own (api.cache.provideEntries): one budget with the rest.
    modSystem ? modSystem.sourceCaches.list() : [],
  ]);
  return [
    ...audioEntries.map(entry => ({ ...entry, name: `audio:${entry.name}` })),
    ...transcodeEntries.map(entry => ({ ...entry, name: `transcode:${entry.name}` })),
    ...sourceCacheEntries(sourceEntries),
  ];
}

/*
 * The media cache limit the main window last named, and a source mod's api.cache.requestPrune(limitBytes?) against it
 * (audioCachePrune.cjs createSourcePruneLimit: until the window has named one, a request without a limit is left alone).
 */
const sourcePruneLimit = createSourcePruneLimit((limitBytes) => pruneMediaCache(limitBytes));
const noteMediaCacheLimit = sourcePruneLimit.note;
const pruneMediaCacheForSource = sourcePruneLimit.pruneForSource;

/** Prunes original and transcoded audio and source mods' caches as one media-cache budget. */
async function pruneMediaCache(limitBytes, protectedTranscodeEntry = null) {
  const resolvedLimit = resolveCacheLimit(limitBytes);
  if (resolvedLimit === Infinity) return;

  try {
    let entries = await listMediaCacheEntries();
    // Entries the renderer is streaming are unevictable but still spend the budget: a fully
    // buffered media element stops touching its file, so LRU alone would drop it mid-playback.
    const protectedNames = new Set(transcodeService.getPinnedCacheKeys().map(key => `transcode:${key}`));
    if (protectedTranscodeEntry) protectedNames.add(`transcode:${protectedTranscodeEntry.cacheKey}`);
    const protectedEntries = entries.filter(entry => protectedNames.has(entry.name));
    let protectedBytes = protectedEntries.reduce((total, entry) => total + entry.size, 0);
    if (protectedTranscodeEntry && !protectedEntries.some(entry => entry.name === `transcode:${protectedTranscodeEntry.cacheKey}`)) {
      protectedBytes += protectedTranscodeEntry.size;
    }
    entries = entries.filter(entry => !protectedNames.has(entry.name));
    const effectiveLimit = protectedBytes > 0 ? Math.max(1, resolvedLimit - protectedBytes) : resolvedLimit;

    for (const name of selectEvictions(entries, effectiveLimit)) {
      if (name.startsWith('audio:')) await removeAudioCacheEntry(name.slice('audio:'.length));
      else if (name.startsWith('transcode:')) await transcodeService.removeCacheEntry(name.slice('transcode:'.length));
      else {
        const sourceEntry = sourceCacheEntryOf(name);
        if (sourceEntry) await modSystem?.sourceCaches.remove(sourceEntry.modId, sourceEntry.id);
      }
    }
  } catch (error) {
    console.warn('[AudioCache] Failed to prune media cache directories', error);
  }
}

async function writeAudioCacheEntry(cacheKey, data, mimeType, limitBytes) {
  const { dataPath, metaPath } = getAudioCachePaths(cacheKey);
  await ensureAudioCacheDirectory();

  const buffer = Buffer.isBuffer(data)
    ? data
    : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);

  await Promise.all([
    fsp.writeFile(dataPath, buffer),
    fsp.writeFile(metaPath, JSON.stringify({
      cacheKey,
      mimeType: mimeType || 'audio/mpeg',
      size: buffer.byteLength,
      updatedAt: Date.now(),
    }), 'utf-8'),
  ]);

  await pruneMediaCache(limitBytes);
}

async function getAudioCacheUsageBytes() {
  try {
    return (await listMediaCacheEntries()).reduce((total, entry) => total + entry.size, 0);
  } catch {
    return 0;
  }
}

async function getAudioCacheStats() {
  try {
    const entries = await listMediaCacheEntries();

    return {
      size: entries.reduce((total, entry) => total + entry.size, 0),
      count: entries.length,
    };
  } catch {
    return {
      size: 0,
      count: 0,
    };
  }
}

async function clearAudioCacheDirectory() {
  try {
    await Promise.all([
      fsp.rm(getAudioCacheDirectory(), { recursive: true, force: true }),
      transcodeService.clearCache(),
      modSystem?.sourceCaches.clear(),
    ]);
  } catch (error) {
    console.warn('[AudioCache] Failed to clear cache directory', error);
  }
}

async function ensureCoverCacheDirectory() {
  await fsp.mkdir(getCoverCacheDirectory(), { recursive: true });
}

async function readCoverCacheEntry(cacheKey) {
  const { dataPath, metaPath } = getCoverCachePaths(cacheKey);
  try {
    const [dataBuffer, rawMeta] = await Promise.all([
      fsp.readFile(dataPath),
      fsp.readFile(metaPath, 'utf-8').catch(() => null),
    ]);
    if (dataBuffer.byteLength === 0) {
      await Promise.allSettled([fsp.rm(dataPath, { force: true }), fsp.rm(metaPath, { force: true })]);
      return { found: false, data: null, mimeType: null };
    }
    try {
      const parsedMeta = rawMeta ? JSON.parse(rawMeta) : null;
      const validMeta = parsedMeta
        && parsedMeta.cacheKey === cacheKey
        && typeof parsedMeta.mimeType === 'string'
        && parsedMeta.mimeType.startsWith('image/')
        && parsedMeta.size === dataBuffer.byteLength;
      if (!validMeta) throw new Error('Invalid cover cache metadata');
      return { found: true, data: dataBuffer, mimeType: parsedMeta.mimeType };
    } catch {
      await Promise.allSettled([fsp.rm(dataPath, { force: true }), fsp.rm(metaPath, { force: true })]);
      return { found: false, data: null, mimeType: null };
    }
  } catch {
    return { found: false, data: null, mimeType: null };
  }
}

async function writeCoverCacheEntry(cacheKey, data, mimeType) {
  const { dataPath, metaPath } = getCoverCachePaths(cacheKey);
  await ensureCoverCacheDirectory();
  const buffer = Buffer.isBuffer(data)
    ? data
    : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
  if (buffer.byteLength === 0) throw new Error('Cannot persist an empty cover payload');
  if (typeof mimeType !== 'string' || !mimeType.startsWith('image/')) {
    throw new Error('Cover cache only accepts image payloads');
  }
  await Promise.all([
    fsp.writeFile(dataPath, buffer),
    fsp.writeFile(metaPath, JSON.stringify({
      cacheKey,
      mimeType: mimeType || 'application/octet-stream',
      size: buffer.byteLength,
      updatedAt: Date.now(),
    }), 'utf-8'),
  ]);
}

async function removeCoverCacheEntry(cacheKey) {
  const { dataPath, metaPath } = getCoverCachePaths(cacheKey);
  await Promise.allSettled([fsp.rm(dataPath, { force: true }), fsp.rm(metaPath, { force: true })]);
}

async function getCoverCacheUsageBytes() {
  try {
    const entries = await fsp.readdir(getCoverCacheDirectory(), { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
      total += (await fsp.stat(path.join(getCoverCacheDirectory(), entry.name))).size;
    }
    return total;
  } catch {
    return 0;
  }
}

async function clearCoverCacheDirectory() {
  try {
    await fsp.rm(getCoverCacheDirectory(), { recursive: true, force: true });
  } catch (error) {
    console.warn('[CoverCache] Failed to clear cache directory', error);
  }
}

const { createNetworkRecorder } = require('./networkRecorder.cjs');
const { registerLoginBackendIpc } = require('./loginBackendIpc.cjs');
const { registerQishuiRetiredNoticeIpc } = require('./qishuiRetiredNotice.cjs');

// 内置汽水音源移除后的一次性说明：只对本机存着汽水登录的人弹一次；用户没选装存档版时清掉那份登录。
registerQishuiRetiredNoticeIpc({ ipcMain, store, isTrustedSender: isFirstPartyWindowContents });

// 主线程里内嵌后端的出站连接记录：要在它们发出请求之前开始订阅。工作线程里发出的请求另有一份记录（见 networkRecorder.cjs）。
const networkRecorder = createNetworkRecorder();
networkRecorder.start();

function isElectronDevRuntime() {
  return process.env.ELECTRON_DEV === 'true' || process.env.NODE_ENV === 'development';
}

// 开发时页面从哪里来：Vite，默认 3000 端口。同一台机器上并行开第二份 dev 版（另一个工作树）时，
// 用 FOLIA_DEV_SERVER_PORT 让它连自己的那个 Vite；只换端口，主机始终是 localhost。
function getDevServerOrigin() {
  const port = Number(process.env.FOLIA_DEV_SERVER_PORT);
  return `http://localhost:${Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000}`;
}

function loadAppEntry(win, query = {}) {
  if (isElectronDevRuntime()) {
    const url = new URL(getDevServerOrigin());
    Object.entries(query).forEach(([key, value]) => {
      url.searchParams.set(key, String(value));
    });
    win.loadURL(url.toString());
    return;
  }

  win.loadFile(path.join(__dirname, '../dist/index.html'), { query });
}

function getStaticContentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.html') return 'text/html; charset=utf-8';
  if (extension === '.js' || extension === '.mjs') return 'text/javascript; charset=utf-8';
  if (extension === '.css') return 'text/css; charset=utf-8';
  if (extension === '.json') return 'application/json; charset=utf-8';
  if (extension === '.svg') return 'image/svg+xml';
  if (extension === '.png') return 'image/png';
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.webp') return 'image/webp';
  if (extension === '.woff2') return 'font/woff2';
  if (extension === '.woff') return 'font/woff';
  return 'application/octet-stream';
}

function sendObsJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(payload));
}

function sendObsText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(text);
}

function matchesObsBrowserSourceToken(requestUrl) {
  const expectedToken = getObsBrowserSourceToken({ generateIfMissing: false });
  if (!expectedToken) {
    return false;
  }
  return requestUrl.searchParams.get('token') === expectedToken;
}

function sendObsEvent(res, eventName, payload) {
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function sendSerializedObsEvent(res, eventName, serializedPayload) {
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${serializedPayload}\n\n`);
}

function broadcastObsBrowserSourceEvent(eventName, payload) {
  const serializedPayload = JSON.stringify(payload);
  for (const client of Array.from(obsBrowserSourceClients)) {
    sendSerializedObsEvent(client, eventName, serializedPayload);
  }
}

function sendObsBrowserSourceBootstrapEvents(res) {
  if (latestObsBrowserSourceConfig) {
    sendObsEvent(res, 'config', latestObsBrowserSourceConfig);
  }
  if (latestObsBrowserSourceClock) {
    sendObsEvent(res, 'clock', latestObsBrowserSourceClock);
  }
  if (latestObsBrowserSourceAudio) {
    sendObsEvent(res, 'audio', latestObsBrowserSourceAudio);
  }
}

async function serveObsStaticFile(req, res, pathname) {
  const distRoot = path.resolve(__dirname, '../dist');
  const normalizedPath = pathname === '/' || pathname === '/obs'
    ? '/index.html'
    : pathname;
  const requestedPath = path.resolve(distRoot, `.${decodeURIComponent(normalizedPath)}`);

  if (!requestedPath.startsWith(distRoot)) {
    sendObsText(res, 403, 'Forbidden');
    return;
  }

  try {
    const stat = await fs.promises.stat(requestedPath);
    if (!stat.isFile()) {
      sendObsText(res, 404, 'Not found');
      return;
    }

    res.writeHead(200, {
      'Content-Type': getStaticContentType(requestedPath),
      'Cache-Control': requestedPath.endsWith('index.html') ? 'no-store' : 'public, max-age=31536000, immutable',
    });
    fs.createReadStream(requestedPath).pipe(res);
  } catch {
    sendObsText(res, 404, 'Not found');
  }
}

async function handleObsBrowserSourceHttpRequest(req, res) {
  const requestUrl = new URL(req.url || '/', `http://127.0.0.1:${getConfiguredObsBrowserSourcePort()}`);
  const pathname = requestUrl.pathname;

  if (pathname === '/obs/health' && req.method === 'GET') {
    sendObsJson(res, 200, buildObsBrowserSourceStatus());
    return;
  }

  if (!isObsBrowserSourceEnabled()) {
    sendObsJson(res, 503, { error: 'OBS browser source is disabled.' });
    return;
  }

  if (pathname === '/obs/events' && req.method === 'GET') {
    if (!matchesObsBrowserSourceToken(requestUrl)) {
      sendObsJson(res, 401, { error: 'Unauthorized.' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(': connected\n\n');
    obsBrowserSourceClients.add(res);
    sendObsBrowserSourceBootstrapEvents(res);
    broadcastObsBrowserSourceStatus();

    req.on('close', () => {
      obsBrowserSourceClients.delete(res);
      broadcastObsBrowserSourceStatus();
    });
    return;
  }

  if (pathname === '/obs' && req.method === 'GET') {
    if (!matchesObsBrowserSourceToken(requestUrl)) {
      sendObsJson(res, 401, { error: 'Unauthorized.' });
      return;
    }

    if (isElectronDevRuntime()) {
      const devUrl = new URL(getDevServerOrigin());
      devUrl.searchParams.set('obs', '1');
      devUrl.searchParams.set('token', requestUrl.searchParams.get('token') || '');
      devUrl.searchParams.set('obsPort', String(getConfiguredObsBrowserSourcePort()));
      res.writeHead(302, { Location: devUrl.toString() });
      res.end();
      return;
    }
  }

  await serveObsStaticFile(req, res, pathname);
}

async function startObsBrowserSourceServerIfNeeded() {
  if (!isObsBrowserSourceEnabled()) {
    return;
  }

  getObsBrowserSourceToken({ generateIfMissing: true });
  if (obsBrowserSourceServer) {
    return;
  }

  obsBrowserSourceServer = http.createServer((req, res) => {
    Promise.resolve(handleObsBrowserSourceHttpRequest(req, res)).catch((error) => {
      console.error('[OBS] Unhandled browser source request failure.', error);
      sendObsJson(res, 500, { error: 'Internal OBS browser source error.' });
    });
  });

  await new Promise((resolve, reject) => {
    obsBrowserSourceServer.once('error', reject);
    obsBrowserSourceServer.listen(getConfiguredObsBrowserSourcePort(), '127.0.0.1', () => {
      obsBrowserSourceServer.off('error', reject);
      resolve();
    });
  });

  console.log(`[OBS] Browser source listening on ${buildObsBrowserSourceUrl()}.`);
  broadcastObsBrowserSourceStatus();
}

async function stopObsBrowserSourceServer() {
  for (const client of Array.from(obsBrowserSourceClients)) {
    client.end();
  }
  obsBrowserSourceClients.clear();

  if (!obsBrowserSourceServer) {
    broadcastObsBrowserSourceStatus();
    return;
  }

  const server = obsBrowserSourceServer;
  obsBrowserSourceServer = null;
  await new Promise((resolve) => {
    server.close(() => resolve());
  });
  broadcastObsBrowserSourceStatus();
}

async function syncObsBrowserSourceServerState() {
  if (isObsBrowserSourceEnabled()) {
    await startObsBrowserSourceServerIfNeeded();
  } else {
    await stopObsBrowserSourceServer();
  }
  return buildObsBrowserSourceStatus();
}

function isTransparentPlayerBackgroundEnabled() {
  return Boolean(store.get(TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY));
}

function rememberWindowPlaybackHandoff(handoff) {
  if (!handoff) {
    return false;
  }

  return windowPlaybackHandoffStore.save(handoff);
}

function resolvePendingWindowPlaybackHandoffRequest(requestId, handoff) {
  const pendingRequest = pendingWindowPlaybackHandoffRequests.get(requestId);
  rememberWindowPlaybackHandoff(handoff);

  if (!pendingRequest) {
    return false;
  }

  clearTimeout(pendingRequest.timeoutId);
  pendingWindowPlaybackHandoffRequests.delete(requestId);
  pendingRequest.resolve(handoff || null);
  return true;
}

function requestWindowPlaybackHandoff(timeoutMs = WINDOW_PLAYBACK_HANDOFF_REQUEST_TIMEOUT_MS) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return Promise.resolve(null);
  }

  const requestId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex');

  return new Promise((resolve) => {
    const timeoutId = setTimeout(() => {
      pendingWindowPlaybackHandoffRequests.delete(requestId);
      resolve(null);
    }, timeoutMs);

    pendingWindowPlaybackHandoffRequests.set(requestId, {
      resolve,
      timeoutId,
    });

    try {
      lastWindowPlaybackHandoffRequestAt = Date.now();
      mainWindow.webContents.send('window-playback-handoff-requested', { requestId });
    } catch (error) {
      clearTimeout(timeoutId);
      pendingWindowPlaybackHandoffRequests.delete(requestId);
      console.warn('[Electron] Failed to request window playback handoff', error);
      resolve(null);
    }
  });
}

// Generation of the rebuilds the main process starts for reasons of its own: a newer one supersedes
// one still waiting for the page's answer.
let mainProcessWindowRebuildGeneration = 0;

/**
 * Rebuilds the main window for a reason of the main process's own (the desktop's transparency, the
 * wallpaper helper given up). The page is asked for its playback first, like every other rebuild:
 * the players outside the window (mpv, a provider's own player) outlive it and go on to the next
 * window, never left sounding with nobody following them. `stillWanted` is asked again once the page
 * has answered: the rebuild may not be needed anymore by then.
 */
async function rebuildMainWindowWithPlaybackHandoff(reason, stillWanted = () => true) {
  mainProcessWindowRebuildGeneration += 1;
  const generation = mainProcessWindowRebuildGeneration;
  const handoff = await requestWindowPlaybackHandoff();
  if (generation !== mainProcessWindowRebuildGeneration || !stillWanted()) {
    console.log('[Electron] main window rebuild no longer needed', { reason });
    return false;
  }
  console.log('[Electron] rebuilding the main window', { reason, withHandoff: Boolean(handoff) });
  recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
  return true;
}

// The players outside the window, which outlive it (a provider's companion or program of its own).
// A rebuild that hands nothing on to the next window stops them: no window follows them any more, and
// the window that did can no longer reach them once it is replaced (its requests are refused).
function pauseExternalPlayersNobodyFollows(reason) {
  console.log('[Electron] no window takes the playback over; pausing the players outside the window', { reason });
  modSystem?.notePlayersOrphaned(reason);
}

function clearPendingWindowPlaybackHandoffRequests() {
  for (const [requestId, pendingRequest] of pendingWindowPlaybackHandoffRequests.entries()) {
    clearTimeout(pendingRequest.timeoutId);
    pendingRequest.resolve(null);
    pendingWindowPlaybackHandoffRequests.delete(requestId);
  }
}

/** The snapshot without its queue, for sends that do not change it (the remote keeps the last one). */
function withoutRemoteControlQueue(snapshot) {
  const { queue: _queue, ...rest } = snapshot;
  return rest;
}

function patchRemoteControlSnapshot(patch) {
  if (!latestRemoteControlSnapshot) {
    return;
  }

  // updatedAt stays: it is when the main window read the playback time, and the time is not re-read here.
  latestRemoteControlSnapshot = {
    ...latestRemoteControlSnapshot,
    ...patch,
  };
  sendRemoteControlSnapshot(withoutRemoteControlQueue(latestRemoteControlSnapshot));
}

function publishMainWindowClickThroughState() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  mainWindow.webContents.send('main-window-click-through-changed', {
    enabled: mainWindowClickThroughEnabled,
    unlockHoverActive: mainWindowClickThroughUnlockHover,
  });
  refreshTrayMenu();
  return true;
}

function isCursorInsideMainWindowClickThroughUnlockHotspot() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  const bounds = mainWindow.getBounds();
  const cursor = screen.getCursorScreenPoint();
  // The hotspot is in CSS pixels; with 界面缩放 (#1264) one of them is getZoomFactor() window pixels.
  const scale = mainWindow.webContents.getZoomFactor();
  // Docked DevTools can make the page narrower than the native window.
  return isCursorInsideUnlockHotspot({
    bounds, cursor,
    hotspot: resolveUnlockHotspot(MAIN_WINDOW_CLICK_THROUGH_UNLOCK_HOTSPOT, {
      nativeTrafficLights: mainWindow.__nativeTrafficLights === true,
      side: mainWindowUnlockHoverRequests.getSide(),
      scale,
    }),
    side: mainWindowUnlockHoverRequests.getSide(),
    viewportWidth: process.platform === 'darwin' ? mainWindowUnlockHoverRequests.getViewportWidth() : null,
    viewportOrigin: process.platform === 'darwin' ? mainWindowUnlockHoverRequests.getViewportOrigin(bounds) : null,
    scale,
  });
}

const mainWindowUnlockHoverRequests = createUnlockHoverRequests({
  platform: process.platform,
  pollCursor: () => syncMainWindowClickThroughUnlockHoverFromCursor(),
  setHover: (active) => setMainWindowClickThroughUnlockHover(active),
});

function syncMainWindowClickThroughUnlockHoverFromCursor() {
  if (!mainWindowClickThroughEnabled) {
    return false;
  }

  return setMainWindowClickThroughUnlockHover(isCursorInsideMainWindowClickThroughUnlockHotspot());
}

function startMainWindowClickThroughUnlockHoverMonitor() {
  if (mainWindowClickThroughUnlockHoverTimer) {
    return;
  }
  // Wayland exposes neither window position nor a global cursor: getBounds() sits at (0,0) and
  // getCursorScreenPoint() stays (0,0), so this poll would read "outside" every tick and fight the
  // renderer's mousemove hit test (the unlock button blinks every interval and can't be clicked).
  // The renderer keeps receiving mouse-move while ignoring there, so it drives the hotspot alone.
  if (process.platform === 'linux' && onWayland) {
    return;
  }

  syncMainWindowClickThroughUnlockHoverFromCursor();
  mainWindowClickThroughUnlockHoverTimer = setInterval(
    syncMainWindowClickThroughUnlockHoverFromCursor,
    MAIN_WINDOW_CLICK_THROUGH_UNLOCK_HOVER_INTERVAL_MS
  );
}

function stopMainWindowClickThroughUnlockHoverMonitor() {
  if (!mainWindowClickThroughUnlockHoverTimer) {
    return;
  }

  clearInterval(mainWindowClickThroughUnlockHoverTimer);
  mainWindowClickThroughUnlockHoverTimer = null;
}

function applyMainWindowMouseIgnoreState() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  mainWindow.setIgnoreMouseEvents(
    mainWindowClickThroughEnabled && !mainWindowClickThroughUnlockHover,
    { forward: true }
  );
  publishMainWindowClickThroughState();
  return true;
}

function setMainWindowClickThroughEnabled(enabled) {
  // Refuse to enable on wallpaper modes: X11/Windows sink the window below the desktop-icon
  // layer, where real clicks never reach it; the live macOS session forces the window
  // mouse-transparent at the full-screen presentation layer, where an unlock hotspot would eat
  // the desktop clicks the session forwards through its tap. The state stays off.
  if (Boolean(enabled) && (isX11WallpaperMode() || isWindowsWallpaperMode() || isMacWallpaperActive)) {
    return mainWindowClickThroughEnabled;
  }

  mainWindowClickThroughEnabled = Boolean(enabled);
  if (!mainWindowClickThroughEnabled) {
    mainWindowClickThroughUnlockHover = false;
    stopMainWindowClickThroughUnlockHoverMonitor();
  }

  applyMainWindowMouseIgnoreState();
  if (mainWindowClickThroughEnabled) {
    startMainWindowClickThroughUnlockHoverMonitor();
  }
  refreshTrayMenu();
  patchRemoteControlSnapshot({
    mainWindowClickThroughEnabled,
  });
  return mainWindowClickThroughEnabled;
}

function setMainWindowClickThroughUnlockHover(active) {
  const nextActive = Boolean(active) && mainWindowClickThroughEnabled;
  if (mainWindowClickThroughUnlockHover === nextActive) {
    return mainWindowClickThroughUnlockHover;
  }

  mainWindowClickThroughUnlockHover = nextActive;
  applyMainWindowMouseIgnoreState();
  return mainWindowClickThroughUnlockHover;
}

function sendRemoteControlSnapshot(snapshot) {
  if (!remoteControlWindow || remoteControlWindow.isDestroyed()) {
    return false;
  }

  remoteControlWindow.webContents.send('remote-control-snapshot', snapshot);
  return true;
}

// The remote window is draggable by everything that is not a button, and on Windows a drag
// region is non-client area: the page gets no mouse events over it. So "is the pointer in the
// window" is answered here, from the cursor's screen position, and pushed to the page when it
// changes. Click-through never reports the pointer: the page must not light up under a cursor
// it cannot serve.
// "In the window" is the whole window, also the empty part left of the card in use: the idle
// look's large cover fills that part, so a pointer resting there must not swap the looks back
// and forth. That part lets clicks through while the cursor is over it; the cursor is then in the
// window, so the card is in use and the part is empty.
// On a Wayland session this cannot be answered: a client is told neither where the cursor is
// on the screen nor where its own window is. There nothing is polled, the question is answered
// with null, and the page uses its own mouse events instead.
const REMOTE_CONTROL_POINTER_POLL_INTERVAL_MS = 80;
let remoteControlPointerInside = false;
let remoteControlPointerTimer = null;
let remoteControlMouseIgnored = false;

function isCursorInsideRemoteControlWindow() {
  const win = remoteControlWindow;
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || remoteControlClickThroughEnabled) {
    return false;
  }

  const bounds = win.getBounds();
  const cursor = screen.getCursorScreenPoint();
  return cursor.x >= bounds.x
    && cursor.x < bounds.x + bounds.width
    && cursor.y >= bounds.y
    && cursor.y < bounds.y + bounds.height;
}

function syncRemoteControlPointerInside() {
  const inside = isCursorInsideRemoteControlWindow();
  if (inside === remoteControlPointerInside) {
    return;
  }

  remoteControlPointerInside = inside;
  if (remoteControlWindow && !remoteControlWindow.isDestroyed() && !remoteControlWindow.webContents.isDestroyed()) {
    remoteControlWindow.webContents.send('remote-control-pointer-inside', inside);
  }
}

// The whole window ignores the mouse in click-through; otherwise only the part left of the card.
function syncRemoteControlMouseIgnore() {
  const win = remoteControlWindow;
  if (!win || win.isDestroyed()) {
    return;
  }

  const ignore = remoteControlClickThroughEnabled
    || (!onWayland && isPointOverRemoteControlStrip(win.getBounds(), screen.getCursorScreenPoint()));
  if (ignore !== remoteControlMouseIgnored) {
    remoteControlMouseIgnored = applyRemoteControlMouseIgnore(win, ignore);
  }
}

function pollRemoteControlPointer() {
  syncRemoteControlPointerInside();
  syncRemoteControlMouseIgnore();
}

// Dragged past the outer left edge of the screens, the idle look's cover would be cut off. On
// Windows the move can be held there as it happens; elsewhere a move cannot be refused. With the
// cover collapsed only the card in use is held, so it can reach the edge.
function keepRemoteControlCoverOnScreen(win, event, newBounds) {
  const x = clampRemoteControlWindowX(
    newBounds,
    screen.getAllDisplays().map(display => display.bounds),
    remoteControlExpandCoverEnabled,
  );
  if (x !== newBounds.x) {
    // Windows then keeps the window where this puts it, and the drag slides along the edge.
    event.preventDefault();
    // setBounds rather than setPosition: this window's size is fixed (resizable: false, min ===
    // max; only showing the queue changes it). Stating it on every move keeps the window the size
    // the page is laid out to, instead of leaving the platform to re-derive it.
    const { width, height } = getRemoteControlWindowBounds(newBounds, remoteControlQueueExpansion);
    win.setBounds({ x, y: newBounds.y, width, height });
  }
}

// Switching the cover back on where the card was dragged to the edge: the strip left of the card
// is off screen, so the window steps right until the cover fits, as a drag would have held it.
function bringRemoteControlCoverOnScreen(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) {
    return;
  }

  const bounds = win.getBounds();
  const x = clampRemoteControlWindowX(bounds, screen.getAllDisplays().map(display => display.bounds), true);
  if (x !== bounds.x) {
    const { width, height } = getRemoteControlWindowBounds(bounds, remoteControlQueueExpansion);
    win.setBounds({ x, y: bounds.y, width, height });
  }
}

// The play queue opens below or above the card, wherever the screen has room
// (getRemoteControlQueueExpansion), so the window grows that way and the card stays where it is.
// While shown it keeps that side; a queue that gets longer or shorter only changes the height.
// What is remembered as the window's spot is always the card's (getRemoteControlCardPosition).
let remoteControlQueueExpansion = null;

function resizeRemoteControlWindow(win, bounds) {
  const current = win.getBounds();
  // min === max: open the limit on the side the window moves to first, or the platform clamps it.
  if (bounds.height >= current.height) {
    win.setMaximumSize(bounds.width, bounds.height);
    win.setMinimumSize(bounds.width, bounds.height);
  } else {
    win.setMinimumSize(bounds.width, bounds.height);
    win.setMaximumSize(bounds.width, bounds.height);
  }
  win.setBounds(bounds);
}

/**
 * Shows the queue `wantedHeight` px tall (null hides it); returns where it went, or null. With
 * `preview` it only says where it would go: the page anchors the card on that side first, so the
 * window can then grow without the card moving. `direction` is the side the page anchored for; it
 * is kept while it has room, as is the side of a queue already shown.
 */
function setRemoteControlQueueExpansion(win, wantedHeight, { preview = false, direction = null } = {}) {
  if (!win || win.isDestroyed()) {
    return null;
  }

  const card = getRemoteControlCardPosition(win.getBounds(), remoteControlQueueExpansion);
  const cardBounds = getRemoteControlWindowBounds(card, null);
  const next = Number.isFinite(wantedHeight) && wantedHeight > 0
    ? getRemoteControlQueueExpansion(
      cardBounds,
      onWayland ? null : screen.getDisplayMatching(cardBounds).workArea,
      wantedHeight,
      remoteControlQueueExpansion?.direction ?? direction,
    )
    : null;
  if (preview) {
    return next;
  }
  if (next?.direction !== remoteControlQueueExpansion?.direction || next?.height !== remoteControlQueueExpansion?.height) {
    console.info('[RemoteControl] Queue', next ? `shown ${next.direction}, ${next.height} px` : 'hidden');
  }
  remoteControlQueueExpansion = next;
  resizeRemoteControlWindow(win, getRemoteControlWindowBounds(card, next));
  return next;
}

// Wallpaper mode (Wayland): windowtolayer turns the first window it sees into the layer
// surface and passes every later one through to xdg-shell as an ordinary window. The main
// window claims that slot at startup, but a hidden window has no surface at all, so show it
// again before building a secondary window — otherwise the secondary window would become the
// wallpaper. No-op outside a wrapped session.
function ensureWallpaperLayerHeldByMainWindow() {
  if (!isWallpaperWrapped() || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
}

// Where the remote control window last sat, read back safely. A position saved on a display that is
// no longer there (monitor unplugged, resolution changed) falls back to the centred default: what is
// drawn (the whole window, or only the card in use with the cover collapsed) has to fit inside one
// display's work area, so it never opens off-screen or under the taskbar.
function getRestoredRemoteControlWindowPosition() {
  const saved = store.get(REMOTE_CONTROL_WINDOW_POSITION_SETTING_KEY);
  return resolveRemoteControlWindowPosition(
    saved,
    screen.getAllDisplays().map(display => display.workArea),
    remoteControlExpandCoverEnabled,
  );
}

function createRemoteControlWindow() {
  if (remoteControlWindow && !remoteControlWindow.isDestroyed()) {
    remoteControlWindow.setTitle(REMOTE_CONTROL_WINDOW_TITLE);
    applyRemoteControlAlwaysOnTop(remoteControlWindow);
    applyRemoteControlSkipTaskbar(remoteControlWindow);
    applyRemoteControlWindowPresentation(remoteControlWindow);
    remoteControlWindow.show();
    remoteControlWindow.focus();
    broadcastPlaybackSyncBridgeStatus();
    refreshTrayMenu();
    return remoteControlWindow;
  }

  ensureWallpaperLayerHeldByMainWindow();

  // Only resized to show the play queue: the idle look and the card in use are both drawn in this size.
  const workArea = screen.getPrimaryDisplay().workArea;
  const position = getRestoredRemoteControlWindowPosition()
    ?? getInitialRemoteControlWindowPosition(workArea);
  const win = new BrowserWindow({
    modal: false,
    x: position.x,
    y: position.y,
    width: REMOTE_CONTROL_WINDOW_WIDTH,
    height: REMOTE_CONTROL_WINDOW_HEIGHT,
    minWidth: REMOTE_CONTROL_WINDOW_WIDTH,
    minHeight: REMOTE_CONTROL_WINDOW_HEIGHT,
    maxWidth: REMOTE_CONTROL_WINDOW_WIDTH,
    maxHeight: REMOTE_CONTROL_WINDOW_HEIGHT,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: REMOTE_CONTROL_WINDOW_TITLE,
    name: 'folia-remote',
    autoHideMenuBar: true,
    resizable: false,
    minimizable: true,
    maximizable: false,
    alwaysOnTop: remoteControlAlwaysOnTop,
    skipTaskbar: remoteControlSkipTaskbarEnabled,
    icon: APP_ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  remoteControlWindow = win;
  isolateFirstPartyWindow(win);
  remoteControlQueueExpansion = null;
  remoteControlPointerInside = false;
  remoteControlMouseIgnored = false;
  clearInterval(remoteControlPointerTimer);
  remoteControlPointerTimer = onWayland
    ? null
    : setInterval(pollRemoteControlPointer, REMOTE_CONTROL_POINTER_POLL_INTERVAL_MS);
  broadcastPlaybackSyncBridgeStatus();
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(REMOTE_CONTROL_WINDOW_TITLE);
  });
  if (process.platform === 'win32') {
    win.on('will-move', (event, newBounds) => keepRemoteControlCoverOnScreen(win, event, newBounds));
  }
  // Remember where the window last sat: after a drag, and again when it closes so an undragged
  // window keeps the spot it opened on.
  // macOS fires 'moved' on every frame of a drag and electron-store rewrites config.json
  // synchronously on each set, so the save after a move waits until the window has settled, the
  // same way the main window's state is saved; 'close' saves at once and drops the pending one.
  let remoteControlPositionSaveTimer = null;
  const clearRemoteControlPositionSaveTimer = () => {
    clearTimeout(remoteControlPositionSaveTimer);
    remoteControlPositionSaveTimer = null;
  };
  const persistRemoteControlPosition = () => {
    clearRemoteControlPositionSaveTimer();
    if (!win.isDestroyed()) {
      const { x, y } = getRemoteControlCardPosition(win.getBounds(), remoteControlQueueExpansion);
      store.set(REMOTE_CONTROL_WINDOW_POSITION_SETTING_KEY, { x, y });
    }
  };
  win.on('moved', () => {
    clearRemoteControlPositionSaveTimer();
    remoteControlPositionSaveTimer = setTimeout(persistRemoteControlPosition, WINDOW_STATE_SAVE_DEBOUNCE_MS);
  });
  win.on('close', persistRemoteControlPosition);
  applyRemoteControlAlwaysOnTop(win);
  syncRemoteControlMouseIgnore();
  loadAppEntry(win, { remote: '1' });

  win.once('ready-to-show', () => {
    win.setTitle(REMOTE_CONTROL_WINDOW_TITLE);
    applyRemoteControlAlwaysOnTop(win);
    applyRemoteControlWindowPresentation(win);
    if (latestRemoteControlSnapshot) {
      sendRemoteControlSnapshot(latestRemoteControlSnapshot);
    }
  });

  win.on('closed', () => {
    clearRemoteControlPositionSaveTimer();
    if (remoteControlWindow === win) {
      remoteControlWindow = null;
      remoteControlQueueExpansion = null;
      clearInterval(remoteControlPointerTimer);
      remoteControlPointerTimer = null;
    }
    broadcastPlaybackSyncBridgeStatus();
    refreshTrayMenu();
  });

  refreshTrayMenu();
  return win;
}

function sanitizeVideoExportSize(size) {
  const width = Math.round(Number(size?.width));
  const height = Math.round(Number(size?.height));

  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 320 || height < 320) {
    return null;
  }

  return {
    width: Math.min(width, 3840),
    height: Math.min(height, 3840),
  };
}

// Resize the main window so its content area renders exactly the requested export size in
// physical pixels. Recording captures the main webContents itself (see
// setupVideoExportDisplayMediaHandler), so only the content area matters: OS window
// decoration, DWM borders and the window manager never reach the captured frames, and content
// that extends past the screen edge is still rendered and captured. Content usually lands a
// pixel or two above the preset (DPR rounding); the renderer's frame pipeline crops that off.
function fitMainWindowBoundsToExportSize(exportSize) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return null;
  }

  // The renderer's devicePixelRatio counts the page zoom (界面缩放, #1264); window sizes are in
  // window pixels, so take it back out to get physical pixels per window pixel.
  const pageDpr = mainWindow.__dpr && mainWindow.__dpr > 0 ? mainWindow.__dpr : 1;
  const zoom = mainWindow.webContents.getZoomFactor();
  const exportDpr = zoom > 0 ? pageDpr / zoom : pageDpr;
  const cssWidth = Math.max(1, Math.round(exportSize.width / exportDpr));
  const cssHeight = Math.max(1, Math.round(exportSize.height / exportDpr));
  mainWindow.setContentSize(cssWidth, cssHeight, false);

  // Keep the window on whichever display it already lives on and center it there. Windows
  // larger than the work area are allowed to overflow it; the capture does not depend on it.
  const workArea = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
  const bounds = mainWindow.getBounds();
  // `| 0` folds Math.round's -0 (an overflowing window centered on an origin-0 display) into
  // 0; Electron's integer conversion rejects -0.
  mainWindow.setPosition(
    Math.round(workArea.x + (workArea.width - bounds.width) / 2) | 0,
    Math.round(workArea.y + (workArea.height - bounds.height) / 2) | 0,
    false,
  );

  return { exportDpr, cssWidth, cssHeight };
}

// Video export records the main window's own webContents (Chromium tab capture) instead of
// picking an OS window out of desktopCapturer. Matching that window by id or title is
// unreliable — under Wayland the portal returns nameless sources whose ids never match
// getMediaSourceId() (#632) — and a window capture also drags in DWM decoration. Tab capture
// needs no OS capture permission, keeps rendering when the window is covered, and its frames
// are exactly the content area. Requests are granted only to the main window while an export
// has prepared the window, so nothing else can silently capture the player.
function setupVideoExportDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const requester = request.frame ? electronWebContents.fromFrame(request.frame) : null;
    if (!videoExportWindowRestoreState || !isTrustedMainWindowContents(requester)) {
      callback({});
      return;
    }

    callback({ video: mainWindow.webContents.mainFrame });
  });
}

function createWindow(options = {}) {
  const { showImmediately = true } = options;
  // X11 wallpaper mode: the main window becomes a desktop window (maps to
  // _NET_WM_WINDOW_TYPE_DESKTOP) covering the whole work area. Wayland ignores the
  // type option, so this branch is mutually exclusive with the windowtolayer path.
  const useDesktopWindowType = isX11WallpaperMode();
  // Windows wallpaper mode: an ordinary frameless window that the helper parents into the
  // WorkerW layer right after creation. It shares the fullscreen-display geometry with the X11
  // branch, but the window type stays default.
  const useWindowsWallpaper = isWindowsWallpaperMode();
  const useWallpaperGeometry = useDesktopWindowType || useWindowsWallpaper;
  // On a scaled X11 desktop (KWin display scale > 1) the bounds from the screen module are
  // device-independent pixels, and Chromium clamps a window that is mapped immediately to the
  // work-area width (which excludes panels). The window must therefore be mapped hidden, sized to
  // the full display, and then shown — a fresh map at the explicit bounds covers the whole screen.
  const deferShowForDesktopSizing = useDesktopWindowType && showImmediately;
  const { bounds: storedBounds, isMaximized: storedMaximized } = getStoredWindowState();
  // Wallpaper geometry (both branches) covers the *whole* display, not just its work area: the
  // wallpaper belongs behind the taskbar as well. Both go to the display chosen in Settings while
  // it is connected. Without that, X11 stays on the primary display and Windows follows the
  // display the app window is on (see windowsWallpaperTarget.cjs).
  const wallpaperBounds = useWallpaperGeometry
    ? (useWindowsWallpaper ? getWallpaperTargetBounds() : getX11WallpaperBounds())
    : null;
  const windowBounds = wallpaperBounds || ensureWindowBoundsVisible(storedBounds);
  const isMaximized = useWallpaperGeometry ? false : storedMaximized;
  // Classic-desktop wallpaper windows must be opaque (see the attach-mode note above); the
  // window remembers what it was built as so the reconcile path can detect mismatches.
  const useTransparentWindow = isTransparentPlayerBackgroundEnabled()
    && !(useWindowsWallpaper && !isWindowsWallpaperTransparentSupported());
  // macOS 正常模式：开了「原生红绿灯」设置才用 hidden 标题栏替代自绘窗口按钮；
  // 壁纸模式仍是完全无边框，沉进桌面层的窗口不能带着红绿灯。默认关，关时与主线行为一致。
  const useMacNativeTrafficLights = process.platform === 'darwin'
    && !isWallpaperModeEnabled()
    && !useWallpaperGeometry
    && readStoredBoolean(USE_NATIVE_MAC_TRAFFIC_LIGHTS_SETTING_KEY, false);
  const enableNativeBlur = NATIVE_BLUR_SUPPORTED && store.get('enable_player_page_native_blur') === true;
  let win;
  try {
    win = new BrowserWindow({
      ...windowBounds,
      type: useDesktopWindowType ? 'desktop' : undefined,
      minWidth: 350,
      minHeight: 100,
      // macOS 正常模式：hidden 标题栏保留系统红绿灯，内容仍铺满整窗；
      // 其余平台（以及 mac 壁纸模式）保持完全无边框。
      ...(useMacNativeTrafficLights
        ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 11 } }
        : { frame: false }),
      transparent: useTransparentWindow,
      hasShadow: !useTransparentWindow,
      // Windows wallpaper mode must drop WS_THICKFRAME entirely: with it, Windows treats the
      // window as frame-bearing and the geometry work leaves frame-width gaps at the screen
      // edges (and the pre-attach bounds get adjusted off the requested display rect).
      thickFrame: process.platform === 'win32' ? !useTransparentWindow && !useWindowsWallpaper : undefined,
      backgroundColor: (useTransparentWindow || enableNativeBlur) ? '#00000000' : '#09090b',
      vibrancy: (!useTransparentWindow && enableNativeBlur) && process.platform === 'darwin' ? 'fullscreen-ui' : undefined,
      backgroundMaterial: (!useTransparentWindow && enableNativeBlur) && process.platform === 'win32' ? 'acrylic' : undefined,
      autoHideMenuBar: true,
      icon: APP_ICON_PATH,
      skipTaskbar: mainWindowSkipTaskbarEnabled,
      // Desktop windows already live below every normal window; alwaysOnTop is meaningless here.
      alwaysOnTop: useWallpaperGeometry ? false : mainWindowAlwaysOnTop,
      // A wallpaper window must not be user-resizable; the helper owns the geometry.
      // NOTE: the key must be omitted entirely in normal mode — passing `resizable: undefined`
      // makes Electron treat the option as false and create a non-resizable window.
      ...(useWindowsWallpaper ? { resizable: false } : {}),
      // Same for dragging: moving a wallpaper window out of the desktop geometry (e.g. out of the
      // WorkerW hierarchy on Windows) breaks the wallpaper. Key omitted in normal mode, same
      // undefined-option caveat as `resizable` above.
      ...(useWallpaperGeometry ? { movable: false } : {}),
      show: showImmediately && !deferShowForDesktopSizing,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true, // Disable for local app
        backgroundThrottling: false
      }
    });
  } catch (error) {
    // Watchdog trigger point 1: failing to build the window means the wallpaper session
    // never connected to the compositor; recover instead of leaving the app dead.
    console.error('[Wallpaper] Failed to create main window', error);
    wallpaperWatchdog.handleWindowBuildFailure();
    throw error;
  }
  win.__wallpaperWindowTransparent = useTransparentWindow;
  // 这个窗口是不是带着系统红绿灯建的：设置改了要到下次建窗才生效，渲染层和解锁热区都按窗口实际的样子来。
  win.__nativeTrafficLights = useMacNativeTrafficLights;
  win.__wallpaperGeometry = useWallpaperGeometry;
  win.__transparentFullscreen = false;

  if (process.platform === 'win32' && useTransparentWindow) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.key !== 'F11' || input.isAutoRepeat) {
        return;
      }
      event.preventDefault();
      if (!isWallpaperModeEnabled()) {
        setMainWindowFullscreen(win, !isMainWindowFullscreen(win));
      }
    });
  }

  if (useDesktopWindowType) {
    x11WallpaperWindows.add(win);
  }

  macDockMenu.attach(win);

  // A window that stops answering: with mods running, offer to wait or to reopen without them.
  win.on('unresponsive', () => {
    win.__stoppedAnswering = true;
    void offerReopenWithoutMods(win);
  });
  win.on('responsive', () => {
    // It answers again: the question is no longer true, so it is taken down.
    noteWindowNotStuck(win);
  });
  // Windows ends the session (shutdown, restart, log-off) without `before-quit`: for the start
  // note this is that normal way out (see `before-quit`).
  win.on('session-end', () => {
    win.__sessionEnding = true;
    modSystem?.noteNormalQuit();
  });
  // The page itself did not load (-3 is a load given up for another, such as a reload): for the
  // start note that start went wrong, like a page whose process ended (below).
  win.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== -3 && win === mainWindow) {
      modSystem?.notePageFailed();
    }
  });

  // #1506: the page that fed Folia's own SMTC is gone or has been replaced: take the session down
  // until the new page pushes its state, so the system does not keep showing a track nobody plays.
  // did-navigate fires once a main-frame, cross-document navigation (a reload too) has committed, so a
  // navigation that will-navigate cancels (isolateFirstPartyWindow) leaves the session alone.
  win.webContents.on('render-process-gone', () => {
    if (win === mainWindow) nativeSmtc.suspend();
  });
  win.webContents.on('did-navigate', () => {
    if (win === mainWindow) nativeSmtc.suspend();
  });
  // Watchdog trigger point 1: a crashed renderer breaks the wallpaper connection.
  win.webContents.on('render-process-gone', (_event, details) => {
    // Whatever ended it, the page that may have been stuck is gone.
    noteWindowNotStuck(win);
    if (win.__reopeningWithoutMods) {
      // Ended on purpose by offerReopenWithoutMods, which loads the page again itself.
      win.__reopeningWithoutMods = false;
      return;
    }
    if (win === mainWindow) {
      // For the mods' start note: a start during which the page's process ended went wrong,
      // also when the app is then left the normal way (safeStart.cjs).
      modSystem?.notePageFailed();
    }
    wallpaperWatchdog.handleRendererGone(details);
    if (win === mainWindow && shouldReloadMainRenderer(win, details)) {
      win.__rendererCrashReloads.push(Date.now());
      win.webContents.reload();
      return;
    }
    // Windows: a renderer crash kills only the page — the BrowserWindow (and its place in the
    // WorkerW) survives, so the helper keeps the still-valid hwnd and must NOT be touched.
    // Reloading the webContents restores the UI in place; the full window rebuild
    // (rebuildWindowsWallpaperSession) is reserved for the window-destroyed case where the
    // WorkerW teardown took the window with it.
    // macOS: same in-place reload — the desktop level / all-spaces / click-through live on the
    // BrowserWindow, which a page crash does not destroy, and the new page re-reads the stored
    // wallpaper_mode through the usual settings sync.
    const crashed = details?.reason === 'crashed' && !win.isDestroyed();
    const macWallpaperCrash = process.platform === 'darwin' && isMacWallpaperMode();
    if ((useWindowsWallpaper || macWallpaperCrash) && crashed) {
      win.webContents.reload();
      return;
    }
    // The main page is gone and nothing loads it again (killed, out of memory, crashed past the
    // reload limit): mpv must not play on behind a dead window. A reloaded page (above) adopts it.
    if (win === mainWindow) {
      void hifiSession.stop();
    }
  });

  // Wallpaper desktop windows: re-assert the full display bounds while still hidden, then show.
  // Without the re-assert the initial map would be clamped to the work area (see
  // deferShowForDesktopSizing), leaving an uncovered strip. When showImmediately is false the
  // caller (e.g. recreateMainWindowWithTransparencyMode) owns the show, but the bounds fix still
  // applies so the window is full-size by the time it appears.
  if (useWallpaperGeometry) {
    win.setBounds(wallpaperBounds);
  }
  if (deferShowForDesktopSizing) {
    win.show();
  }

  // 首屏加载遮罩是不透明的（index.html 里的 #app-splash）。透明播放背景和壁纸窗口在挂载前
  // 本来就该透出桌面，盖一层黑底会在桌面上闪一个黑块，所以这两种窗口显式关掉它。
  loadAppEntry(win, (useTransparentWindow || useWallpaperGeometry) ? { splash: '0' } : {});
  if (isElectronDevRuntime()) {
    win.webContents.openDevTools();
  }

  if (isMaximized) {
    win.maximize();
  }

  mainWindow = win;
  isolateFirstPartyWindow(win);
  modSystem?.noteMainWindowChanged();
  if (useMacNativeTrafficLights) {
    // 先藏起来，等渲染层按标题栏 reveal 再放出，避免启动时红绿灯常驻在沉浸页面上。
    // 常驻标题栏设置的用户由渲染层随即打开（那个设置只存在渲染层，这里读不到）。
    try {
      win.setWindowButtonVisibility(false);
    } catch {
      // setWindowButtonVisibility 只在 macOS 且窗口带红绿灯时有意义。
    }
  }
  backgroundThrottling.attach(win);
  ensureTray();
  setMainWindowSkipTaskbarEnabled(mainWindowSkipTaskbarEnabled);
  // Full initializer, not just applyMainWindowMouseIgnoreState(): when click-through is on at
  // startup (Wayland wallpaper mode) this also starts the unlock-hotspot monitor, so hover near
  // the titlebar corner can temporarily restore mouse interaction even though the lock toggle
  // itself is no longer rendered in wallpaper mode.
  setMainWindowClickThroughEnabled(mainWindowClickThroughEnabled);
  windowsThumbar.reset();
  win.on('resize', () => {
    saveWindowState(win, { deferred: true });
  });
  win.on('move', () => {
    saveWindowState(win, { deferred: true });
  });
  // macOS completes fullscreen asynchronously; notify after the native transition, including
  // transitions initiated by the system menu or keyboard instead of the titlebar button.
  win.on('enter-full-screen', () => {
    if (process.platform === 'win32' && useTransparentWindow) {
      if (!win.__transparentFullscreen) {
        saveWindowState(win);
        win.__transparentFullscreenRestoreBounds = win.getBounds();
      }
      win.__transparentFullscreen = true;
    }
    win.webContents.send('window-fullscreen-changed', true);
  });
  win.on('leave-full-screen', () => {
    if (process.platform === 'win32' && useTransparentWindow) {
      win.__transparentFullscreen = false;
    }
    win.webContents.send('window-fullscreen-changed', false);
  });
  win.on('maximize', () => {
    saveWindowState(win);
  });
  win.on('unmaximize', () => {
    saveWindowState(win);
  });
  win.on('close', (event) => {
    // Windows 任务栏预览的 ×（和 Alt+F4 是同一个 WM_CLOSE，分不开）、macOS 的系统红灯和 Cmd+W 直接关窗，
    // 不经过 window-close 通道。开了「关闭到托盘」时照自绘的关闭键办：藏进托盘，不销毁窗口，歌接着放。
    // 退出应用（托盘的退出、app-quit、更新重启、Cmd+Q）先走 before-quit，照常关；窗口重建用 destroy()，
    // 不发 close。正被替换的旧窗口已经不是 mainWindow，不归这里藏。
    if (win === mainWindow && shouldHideToTrayOnClose({
      platform: process.platform,
      nativeTrafficLights: win.__nativeTrafficLights === true,
      isAppQuitting,
      sessionEnding: win.__sessionEnding === true,
      pageUnusable: win.__stoppedAnswering === true || win.webContents.isCrashed(),
      wallpaperMode: isWallpaperModeEnabled(),
      closeToTray: readStoredBoolean(CLOSE_TO_TRAY_SETTING_KEY, false),
      hasTray: Boolean(appTray),
    })) {
      event.preventDefault();
      hideMainWindow();
      return;
    }
    saveWindowState(win);
  });
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
      // #1506: a destroyed window sends no render-process-gone; its page no longer feeds the SMTC.
      nativeSmtc.suspend();
      modSystem?.noteMainWindowChanged();
      macDockMenu.reset();
      // macOS keeps the app running when its window is closed, so no `before-quit` follows: for
      // the mods' start note, closing the window is the normal way out there (see `before-quit`).
      // Not for a page that had stopped answering: that is what the note is for.
      if (process.platform === 'darwin' && !win.__stoppedAnswering) {
        modSystem?.noteNormalQuit();
      }
      // macOS wallpaper mode is window-bound: when the window goes away (external destroy, a
      // path that bypasses the normal toggles) the session must stop its tap and restore the
      // Dock, otherwise the app keeps running with a hidden Dock and a stale wallpaper flag.
      if (process.platform === 'darwin' && isMacWallpaperActive) {
        try {
          exitMacWallpaperMode();
        } catch (error) {
          console.warn('[WallpaperMac] exit on window close failed:', error && error.message);
        }
      }
      displaySleepBlocker.stop();
      // HiFi: mpv plays on in its own process, with no page left to pause it, move to the next
      // song or let the device go (macOS keeps the app running here). A window rebuild hands mpv
      // over to the new page and has replaced mainWindow before the old one closes, so this only
      // runs when the page that drove it is gone for good: stop it, as the Web engine stops with
      // its page.
      void hifiSession.stop();
      mainWindowClickThroughUnlockHover = false;
      stopMainWindowClickThroughUnlockHoverMonitor();
      if (remoteControlWindow && !remoteControlWindow.isDestroyed()) {
        remoteControlWindow.close();
      }
      // The performance check's window, still running its GPU work, would otherwise keep the app from quitting.
      perfCheckHost.close();
      refreshTrayMenu();
    }
  });
  win.on('show', () => {
    refreshTrayMenu();
    replayMainWindowThumbarButtons();
  });
  win.on('hide', () => {
    refreshTrayMenu();
    windowsThumbar.noteHidden();
  });
  win.on('minimize', refreshTrayMenu);
  win.on('restore', () => {
    refreshTrayMenu();
    replayMainWindowThumbarButtons();
  });

  return win;
}

function recreateMainWindowWithTransparencyMode(enabled, handoff = null) {
  store.set(TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY, Boolean(enabled));
  if (handoff) {
    rememberWindowPlaybackHandoff(handoff);
  } else if (windowPlaybackHandoffStore.carryForward(mainWindow, lastWindowPlaybackHandoffRequestAt)) {
    // No answer from the window being replaced: it was asked before its page listened, then read the
    // handoff of the rebuild before and is restoring it (a provider's player it takes over keeps
    // sounding). The next window restores that one instead of starting with nothing.
    console.log('[Electron] the replaced window never answered for its playback; passing on the handoff it read');
  } else if (mainWindow && !windowPlaybackHandoffStore.peek()) {
    // The window being replaced did not answer in time (busy, hung, gone) and the next one restores
    // nothing: a provider's player it was following, or had already handed over, would sound on
    // with nobody following it.
    pauseExternalPlayersNobodyFollows('the window was rebuilt without a handoff');
  }

  // Windows wallpaper mode: whatever window ends up as the main window must be re-attached —
  // the helper holds the old window's hwnd, which is about to be destroyed. Detach (graceful)
  // so the old window is un-parented from the WorkerW before its destroy — killing the helper
  // instead would leave the destroyed window's last frame stuck on the desktop layer.
  const reattachWindowsWallpaper = process.platform === 'win32' && isWindowsWallpaperMode();
  if (reattachWindowsWallpaper) {
    windowsWallpaper.detach();
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    const createdWindow = createWindow();
    if (process.platform === 'darwin' && rebindMacWallpaperSessionToCurrentWindow()) {
      return createdWindow;
    }
    focusMainWindow();
    if (reattachWindowsWallpaper) {
      windowsWallpaper.attach();
    }
    return createdWindow;
  }

  const previousWindow = mainWindow;
  // #1506: the old window is destroyed without a render-process-gone or a navigation of its own: take Folia's
  // own SMTC session down now, so it does not keep the old page's last state until the new page pushes.
  nativeSmtc.suspend();
  saveWindowState(previousWindow);
  // Capture the monitor the app window is on *before* it is destroyed: the wallpaper window that
  // replaces it must land on that display, and a maximized window never updates WINDOW_BOUNDS, so
  // the stored geometry alone would resolve the wrong monitor. No-op when the outgoing window is
  // itself a wallpaper window (a rebuild inside an active session keeps the session target).
  if (reattachWindowsWallpaper) {
    windowsWallpaperTarget.rememberFromWindow(previousWindow);
  }
  mainWindow = null;

  // Wallpaper mode: windowtolayer only hands the layer surface to a window created while no
  // other window holds it (see ensureWallpaperLayerHeldByMainWindow), so the old wallpaper
  // window must be gone before the replacement is built — otherwise the rebuilt main window
  // comes back as an ordinary window and the wallpaper disappears with the old one.
  if (isWallpaperWrapped()) {
    isSwappingMainWindow = true;
    try {
      previousWindow.destroy();
      const createdWindow = createWindow();
      focusMainWindow();
      return createdWindow;
    } finally {
      isSwappingMainWindow = false;
    }
  }

  const nextWindow = createWindow({ showImmediately: false });
  nextWindow.once('ready-to-show', () => {
    nextWindow.show();
    if (!previousWindow.isDestroyed()) {
      previousWindow.destroy();
    }
    // macOS wallpaper mode never rebuilds the window anywhere else, so a transparent toggle
    // reaching this path would otherwise sink the wallpaper together with the destroyed window.
    // Re-sink the replacement; a wallpaper window never takes key focus, so skip it on success.
    // If the re-sink fails, exit the session so the rebuilt window is not left flagged as a
    // wallpaper it is not actually running (the renderer keys its chrome off that flag).
    const macWallpaperLiveBeforeSwap = process.platform === 'darwin' && isMacWallpaperActive;
    if (macWallpaperLiveBeforeSwap) {
      const rebound = rebindMacWallpaperSessionToCurrentWindow();
      if (!rebound) {
        try {
          exitMacWallpaperMode();
        } catch (error) {
          // ignore
        }
      }
    }
    if (!macWallpaperLiveBeforeSwap || !isMacWallpaperActive) {
      focusMainWindow();
    }
    if (reattachWindowsWallpaper) {
      windowsWallpaper.attach();
    }
  });

  return nextWindow;
}

async function setMainWindowTransparentMode(enabled, handoff = null) {
  const nextEnabled = Boolean(enabled);
  // Classic-desktop wallpaper windows cannot present a transparent surface after SetParent
  // (the wallpaper goes black); refuse the toggle instead of recreating into a broken state.
  // The renderer keeps its previous state and shows the unsupported hint.
  if (nextEnabled && process.platform === 'win32' && isWindowsWallpaperMode() && !isWindowsWallpaperTransparentSupported()) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('wallpaper-transparent-refused', getPublicSettings());
    }
    return false;
  }
  patchRemoteControlSnapshot({
    transparentModeEnabled: nextEnabled,
    mainWindowClickThroughEnabled: false,
  });
  mainWindowClickThroughEnabled = false;
  mainWindowClickThroughUnlockHover = false;
  stopMainWindowClickThroughUnlockHoverMonitor();
  recreateMainWindowWithTransparencyMode(nextEnabled, handoff);
  return true;
}

async function setMainWindowTransparentModeFromRemote(enabled) {
  const handoff = await requestWindowPlaybackHandoff();
  return setMainWindowTransparentMode(enabled, handoff);
}

app.whenReady().then(async () => {
  applyTileMemoryBudget(app, screen);
  const startupResult = await mainProcessStartupPromise;
  if (startupResult === 'duplicate') {
    app.quit();
    return;
  }
  if (startupResult === 'spawned') {
    return;
  }
  // Partial mpv downloads and half-extracted runtimes that an exit cut off (app.exit, a crash, a
  // forced kill) go once per launch, also for someone who never downloads again. Only the instance
  // holding the single-instance lock sweeps them: a second launch on its way out would delete the
  // download the first one is still writing into the shared userData folder.
  hifiInstaller.pruneLeftovers()
    .catch(error => console.warn('[HiFi] could not remove leftover mpv downloads', error));

  if (process.platform === 'win32') {
    app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
  }
  logGpuPreference(gpuPreferenceApplied);
  // The active adapter is read only when the settings page asks: the 'complete' info behind it holds the
  // GPU process's main thread about half a second (CollectDawnInfo), and every window's frames stop with it.
  // Measured 2026-11-10: read 10 s after launch, it froze the picture 0.5 s on every start.

  if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
    const backend = safeStorage.getSelectedStorageBackend();
    // Without a real backend the encrypted sign-in stores keep credentials in memory only, so this
    // line is the fastest way to tell a lost-login report apart from an authentication bug.
    if (backend === 'basic_text' || !safeStorage.isEncryptionAvailable()) {
      console.warn('[Electron] No OS credential encryption available; online accounts will not persist', {
        backend,
        desktop: process.env.XDG_CURRENT_DESKTOP || null,
      });
    }
  }

  // Seal AI API keys that older versions left in config.json as plaintext.
  try {
    aiCredentials.migrate();
  } catch (error) {
    console.warn('[AiCredentials] Migrating plaintext API keys failed', error);
  }

  setupFileSystemAccessPermissionHandlers();
  setupVideoExportDisplayMediaHandler();
  setupCorsBypassHandlers();
  localCoverAssetStore.registerProtocolHandler(protocol, electronNet);
  // Transcode fallback is an optional degradation path; a failure preparing it must never keep
  // the rest of this handler, createWindow() included, from running.
  try {
    await transcodeService.initialize();
  } catch (error) {
    console.warn('[TranscodeFallback] Initialization failed; playback fallback is unavailable', error);
  }

  session.defaultSession.on('file-system-access-restricted', (event, details, callback) => {
    if (details.isDirectory) {
      const locale = getMainLocale();
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: locale.dialogImportTitle,
        message: locale.dialogImportMessage,
        buttons: [locale.dialogChooseOther, locale.dialogCancel],
        defaultId: 0,
        cancelId: 1,
      }).then(({ response }) => {
        if (response === 0) {
          callback('tryAgain');
        } else {
          callback('deny');
        }
      });
      return;
    }
    callback('deny');
  });

  setupAutoUpdater();
  try {
    await stageApi.startStageServerIfNeeded();
  } catch (error) {
    console.error('[Stage] Failed to start stage server during app startup', error);
  }
  try {
    await startObsBrowserSourceServerIfNeeded();
  } catch (error) {
    console.error('[OBS] Failed to start browser source server during app startup', error);
  }
  await lyricApi.start();
  ensureTray();
  // macOS wallpaper: create the controller once userData is available and recover a Dock left
  // auto-hidden by a crashed wallpaper session. Recovery is enqueued FIRST on the Dock op queue
  // (this runs before any enter can hide the Dock again), so the re-enter's hide reads the
  // restored state — never the still-hidden crash state — as the user's own preference.
  if (process.platform === 'darwin') {
    const macController = getMacWallpaperController();
    if (macController) {
      macController.configureDockRecovery();
      void macController.recoverStrandedDock();
    }
  }
  // Folium 2.0 (plan §5.2): the mod system exists before the main window, and the source mods (built-in
  // ones first) start now, before it; ordinary mods start after it, as before (`modSystem.start()` below).
  try {
    modSystem = createModSystem({
      app,
      BrowserWindow,
      getMainWindow: () => mainWindow,
      getLocaleKey: getMainLocaleKey,
      isFeatureEnabled: () => readStoredBoolean(MOD_SYSTEM_ENABLED_SETTING_KEY, true),
      // Community mods (communityMods.cjs): read here, written by the mod system after its own confirmation. No record
      // reads as off (fail closed): a fresh profile is on only through the record the migration above wrote.
      isCommunityEnabled: () => readStoredBoolean(COMMUNITY_MODS_SETTING_KEY, false),
      writeCommunityEnabled: (enabled) => store.set(COMMUNITY_MODS_SETTING_KEY, Boolean(enabled)),
      // The windows that run the app with the preload: each shows the community mods switch by itself.
      getFirstPartyWindows: () => [mainWindow, remoteControlWindow],
      hostStore: store,
      freshProfile: isFreshProfile,
      diagnostics: loginDiagnostics,
      reportError: (where, error) => crashLog.reportError(where, error, { announceToUser: false }),
      requestCachePrune: (limitBytes) => pruneMediaCacheForSource(limitBytes),
      // api.cache.legacyDir: a built-in source's cache of before, in the media cache folder the listener chose.
      legacyCacheDir: (name) => path.join(getConfiguredCacheDirectory(), name),
      openExternal: (url) => openExternalUrl(url),
      resolveExportFfmpeg: () => exportFfmpegResolver.resolve(),
      // api.native.path / load: the native files the app ships for a built-in source (electron/modSystem/nativeFiles.cjs).
      // A file that is not there (a development run that has not built it, a broken install) is as unavailable as one
      // the system has no build of: the source says so at once instead of starting what cannot start.
      nativePath: (name) => {
        const resolved = resolveNativeFile(name, {
          platform: process.platform, isPackaged: app.isPackaged, resourcesPath: process.resourcesPath,
          projectRoot: path.join(__dirname, '..'), env: process.env,
        });
        if (!resolved) return null;
        if (fs.existsSync(resolved)) return resolved;
        console.warn('[Mods] A native file of a built-in source is missing', { name });
        return null;
      },
    });
    modSystem.registerIpc();
    modSystem.startSources();
  } catch (error) {
    console.error('[Mods] Failed to initialize the mod system', error);
  }
  createWindow();
  focusMainWindow();
  if (process.env.FOLIA_PENDING_DESKTOP_LYRIC === '1') {
    delete process.env.FOLIA_PENDING_DESKTOP_LYRIC;
    if (!isWallpaperModeEnabled()) {
      void setDesktopLyricMode(true).then(() => {
        refreshTrayMenu();
      });
    }
  }
  // Windows wallpaper mode: attach the helper once the window exists (startup with the setting
  // on; runtime toggles go through scheduleWallpaperModeRelaunch → relaunchForWallpaperModeChange).
  if (isWindowsWallpaperMode()) {
    const attachResult = windowsWallpaper.attach();
    if (attachResult === 'missing') {
      // Clearing the setting is not enough: the window above was already created with the
      // wallpaper options (thickFrame:false, resizable:false, movable:false). It must be
      // recreated as an ordinary window or the user is left with a borderless, immovable
      // shell — same recovery the degrade path performs.
      store.set(WALLPAPER_MODE_SETTING_KEY, false);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
      }
      // Not asked for a handoff: this window was created just above and its page plays nothing yet.
      // eslint-disable-next-line dedicatus/window-rebuild-handoff -- the window was created just above and plays nothing yet
      recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), null);
    }
  }
  // macOS wallpaper mode is an in-place sink that dies with the window, so a `wallpaper_mode`
  // left on by a previous session must be re-applied to the fresh window here. If the FFI bridge
  // or the Input Monitoring permission is unavailable, degrade to a normal window and DROP the
  // stale flag — otherwise the renderer would keep its custom chrome off and its window-control
  // IPC refused for a mode the window is not actually in.
  if (process.platform === 'darwin') {
    if (isMacWallpaperMode() && !enterMacWallpaperMode()) {
      store.set(WALLPAPER_MODE_SETTING_KEY, false);
      notifyMacWallpaperModeChanged();
    }
  }
  // Display hotplug / resolution change: re-assert the fullscreen geometry (DIP) and ask the
  // helper to re-fill the monitor in physical pixels.
  // Registered outside the startup-mode branch: the Windows toggle recreates the window
  // without a process relaunch, so wallpaper mode can be entered long after startup and the
  // geometry must keep following display changes.
  if (process.platform === 'win32') {
    // Display changes arrive as event bursts with different shapes: a resolution edit emits
    // display-metrics-changed, but a topology switch (monitor plug/unplug, Win+P, lid) emits
    // only display-removed + display-added — a metrics-changed listener alone misses it and the
    // wallpaper keeps the dead monitor's size. Coalesce the burst and re-assert the geometry once
    // it settles. The helper owns the geometry of an attached window: setBounds would be applied
    // to a *child* of the WorkerW, where Windows interprets the coordinates in the parent's client
    // space (which is what puts the wallpaper on its host's display), so only the helper re-fills
    // the monitor the window is on.
    let wallpaperGeometryTimer = null;
    const reassertWallpaperGeometry = async () => {
      if (!isWindowsWallpaperMode()) {
        return;
      }
      // Asked whether or not the helper is attached: a display that comes back while the window
      // is being rebuilt must not be missed. The display chosen in Settings was unplugged or came
      // back: the window is rebuilt on the display the wallpaper now belongs on and the helper
      // fills that display when it attaches
      // (`move` only re-fills the display the window already is on). Every other change, and
      // every change without a choice, leaves the window where it is.
      if (await applyWallpaperDisplayChoice()) {
        return;
      }
      // That may have waited for the page; the mode can have been left meanwhile.
      if (!isWindowsWallpaperMode() || !windowsWallpaper.isAttached()) {
        return;
      }
      const helperPath = resolveWallpaperHelperPath();
      const hwnd = getMainWindowNativeHwnd();
      if (helperPath && hwnd !== null) {
        const child = spawn(helperPath, ['move', '--hwnd', String(hwnd)], { stdio: 'ignore' });
        child.on('error', (err) => {
          console.warn('[WallpaperWin] helper move failed', err);
        });
      }
    };
    const scheduleWallpaperGeometryReassert = () => {
      if (wallpaperGeometryTimer) {
        clearTimeout(wallpaperGeometryTimer);
      }
      wallpaperGeometryTimer = setTimeout(() => {
        wallpaperGeometryTimer = null;
        reassertWallpaperGeometry().catch((error) => {
          console.warn('[WallpaperWin] handling the display change failed:', error && error.message);
        });
      }, 200);
    };
    screen.on('display-added', scheduleWallpaperGeometryReassert);
    screen.on('display-removed', scheduleWallpaperGeometryReassert);
    screen.on('display-metrics-changed', scheduleWallpaperGeometryReassert);
  }
  // macOS: resolution / display-topology changes must re-assert the wallpaper frame (simple-full
  // screen geometry) while the session is live. Registered once like the Windows block above,
  // because the toggle does not restart the process.
  if (process.platform === 'darwin') {
    let macWallpaperGeometryTimer = null;
    const scheduleMacWallpaperFrameReassert = () => {
      if (macWallpaperGeometryTimer) {
        clearTimeout(macWallpaperGeometryTimer);
      }
      macWallpaperGeometryTimer = setTimeout(() => {
        macWallpaperGeometryTimer = null;
        // A deferred entry owns the frame until the full-screen exit lands; do not race it.
        if (isMacWallpaperActive && !macWallpaperPendingEnter && mainWindow && !mainWindow.isDestroyed()) {
          applyMacWallpaperFrame();
          applyMacAmbientLevel();
        }
      }, 200);
    };
    screen.on('display-added', scheduleMacWallpaperFrameReassert);
    screen.on('display-removed', scheduleMacWallpaperFrameReassert);
    screen.on('display-metrics-changed', scheduleMacWallpaperFrameReassert);
  }
  // Every platform: the settings page draws the connected displays, so it is told when they
  // change. X11 has no display handling of its own above: a chosen display that was unplugged or
  // came back is applied from here (a relaunch; without a choice nothing happens, as before).
  // Wayland places its layer itself and is left alone.
  let wallpaperDisplaysChangedTimer = null;
  const scheduleWallpaperDisplaysChanged = () => {
    if (wallpaperDisplaysChangedTimer) {
      clearTimeout(wallpaperDisplaysChangedTimer);
    }
    wallpaperDisplaysChangedTimer = setTimeout(() => {
      wallpaperDisplaysChangedTimer = null;
      notifyWallpaperDisplaysChanged();
      if (process.platform === 'linux') {
        applyWallpaperDisplayChoice().catch((error) => {
          console.warn('[Wallpaper] handling the display change failed:', error && error.message);
        });
      }
    }, 200);
  };
  screen.on('display-added', scheduleWallpaperDisplaysChanged);
  screen.on('display-removed', scheduleWallpaperDisplaysChanged);
  screen.on('display-metrics-changed', scheduleWallpaperDisplaysChanged);
  scheduleStartupUpdateCheck();
  voiceInputPauseMonitor.syncState();

  try {
    if (!modSystem) {
      throw new Error('the mod system was not made before the window');
    }
    // Loads the enabled mods. If the last start never got to its end, it asks first whether to
    // start without mods this time, and loads once the answer is in (modSystem.cjs `start`).
    modSystem.start();
    if (readStoredBoolean(MOD_SYSTEM_ENABLED_SETTING_KEY, true)) {
      void modSystem.probeFfmpeg();
    }
  } catch (error) {
    console.error('[Mods] Failed to initialize the mod system', error);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      // The mac wallpaper sink is window-bound: a window rebuilt under an active (stored)
      // wallpaper mode must be sunk again once it exists.
      if (process.platform === 'darwin' && isMacWallpaperMode()) {
        enterMacWallpaperMode();
      }
    } else {
      focusMainWindow();
    }
  });
});

// Set in before-quit so window-all-closed can tell an intentional shutdown apart from the main
// window being destroyed externally (see the Windows wallpaper branch below).
let isAppQuitting = false;

let isSwappingMainWindow = false;

// Alt+Space opens Windows' window menu before the page sees the Space; while a key-capture field
// records, the menu is refused for its window so the combination can be recorded (windowSystemMenu.cjs).
const windowSystemMenuGuard = createWindowSystemMenuGuard();
app.on('browser-window-created', (_event, window) => windowSystemMenuGuard.attach(window));
ipcMain.on('key-capture-active', (event, active) => {
  windowSystemMenuGuard.setCapturing(event.sender.id, active === true);
});

app.on('window-all-closed', () => {
  if (isSwappingMainWindow) {
    return;
  }
  clearPendingWindowPlaybackHandoffRequests();
  // Windows wallpaper mode: the main window is a child of a WorkerW, so an explorer restart
  // destroys it together with the desktop hierarchy. Quitting here would turn a recoverable
  // session into a dead wallpaper — rebuild the window instead (the helper's own
  // window-destroyed recovery may also arrive later over the pipe; whichever wins, the
  // attach latch and the stdout ownership guard dedupe the two paths). Intentional quits run
  // before-quit first and take the regular path below.
  if (process.platform === 'win32' && isWindowsWallpaperMode() && !isAppQuitting) {
    rebuildWindowsWallpaperSession();
    return;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Set while a quit is held for a source mod's work (see before-quit).
let isQuitHeldForAccounts = false;

app.on('before-quit', (event) => {
  macFullScreenHideDeferrer.cancel();
  // Work of a source mod that must not be cut off (its api.onBeforeQuit, through modSystem.prepareQuit): a
  // token renewal whose answer is not stored yet, as the next run may not be able to use the token it
  // replaces; a web sign-in under way, whose ended browser leaves a folder holding a whole sign-in session
  // to remove; a program of its own still playing. prepareQuit() answers a promise while there is such work,
  // settled in a few seconds at most. The quit is held until it has settled, and then asked for again;
  // nothing below has run by then. A quit with no such work is not held, and neither is one that arrives
  // while another is held.
  const held = [modSystem?.prepareQuit()].filter(Boolean);
  if (held.length > 0 && !isQuitHeldForAccounts) {
    isQuitHeldForAccounts = true;
    event.preventDefault();
    void Promise.all(held).then(() => app.quit());
    return;
  }
  isQuitHeldForAccounts = false;
  transcodeService.dispose();
  hifiSession.killSync();
  // An mpv download the quit cuts off is stopped: its partial files go now if there is time, or
  // with the installer's sweep of leftovers next time.
  hifiInstaller.cancel();
  videoExportFileWriter.disposeSync();
  isAppQuitting = true;
  clearPendingWindowPlaybackHandoffRequests();
  // A question about a window that stopped answering is taken down: the app is leaving.
  mainWindow?.__unresponsivePrompt?.abort();
  if (modSystem) {
    try {
      // The normal way out (the user quits, the last window is closed, a restart for an update,
      // a shutdown on macOS and Linux): the start note of a start that is merely not over yet
      // is taken up, so the next start does not ask. It stays when the page has gone quiet in
      // the middle of starting the mods (modSystem.cjs `noteNormalQuit`). app.exit() does not
      // come through here: the main process crashing, and the wallpaper watchdog's relaunch.
      modSystem.noteNormalQuit();
    } catch (error) {
      console.error('[Mods] Failed to take up the start note', error);
    }
    try {
      modSystem.dispose();
    } catch (error) {
      console.error('[Mods] Failed to dispose the mod system', error);
    }
  }
  voiceInputPauseMonitor.stop();
  displaySleepBlocker.stop();
  // Detach (graceful) instead of killing: the helper un-parents the window from the WorkerW
  // and repaints the layer before the window is destroyed — a window torn down while still
  // parented leaves its last frame stuck on the desktop. killHelper() is the fallback for
  // anything that races the graceful path (the helper also self-detaches on stdin EOF).
  windowsWallpaper.detach();
  // The typing window is a normal window and would otherwise keep the app alive past its main one.
  wallpaperTextInput.dispose();
  // macOS wallpaper: stop the event tap and restore the Dock. Tap/level state dies with the
  // process, but the Dock is SYSTEM state — the async restore chain could be cut short by the
  // process exiting mid-way, so restore synchronously (execFileSync + killall Dock).
  if (process.platform === 'darwin') {
    if (macWallpaperTapRetryTimer) {
      clearTimeout(macWallpaperTapRetryTimer);
      macWallpaperTapRetryTimer = null;
    }
    if (macWallpaperDragTimer) {
      clearTimeout(macWallpaperDragTimer);
      macWallpaperDragTimer = null;
    }
    macWallpaperPendingDrag = null;
    isMacWallpaperActive = false;
    isMacWallpaperInteractionEnabled = false;
    macWallpaperSavedState = null;
    const macController = getMacWallpaperController();
    if (macWallpaperStageManagerTimer) {
      clearInterval(macWallpaperStageManagerTimer);
      macWallpaperStageManagerTimer = null;
    }
    if (macWallpaperClickGuardInstance) {
      macWallpaperClickGuardInstance.stop();
    }
    if (macWallpaperHitPanelsInstance) {
      macWallpaperHitPanelsInstance.destroy();
    }
    if (macController) {
      try {
        macController.stop();
      } catch (error) {
        // ignore
      }
      try {
        macController.restoreDockSync();
      } catch (error) {
        // ignore
      }
    }
  }
  void discordPresence.destroy();
  void lyricApi.stop();
});

// Settings Management IPC
ipcMain.handle('window-set-native-theme', firstParty('window-set-native-theme', (event, themeSource) => {
  nativeTheme.themeSource = themeSource;
}));

// Cache the main window's device pixel ratio so export window sizing can be
// expressed in physical pixels (see resize-main-window / video-export-prepare-window).
ipcMain.handle('report-device-pixel-ratio', (event, ratio) => {
  if (!isTrustedMainWindowContents(event.sender)) return;
  // Tab capture may raise the captured page's device scale factor while recording; that is a
  // capture artifact, not the monitor's DPR, so it must not leak into window sizing.
  if (videoExportWindowRestoreState) return;
  const dpr = Number(ratio);
  if (Number.isFinite(dpr) && dpr > 0) {
    mainWindow.__dpr = dpr;
  }
});

ipcMain.handle('get-settings', firstParty('get-settings', () => {
  return getPublicSettings();
}));

// The GPU choice this run started with and the adapter Chromium took; null off Windows, where the
// setting is not offered, or when the asking page is not the main window.
ipcMain.handle('gpu-preference-state', async (event) => {
  if (process.platform !== 'win32' || !isTrustedMainWindowContents(event.sender)) {
    return null;
  }
  let activeGpu = null;
  try {
    activeGpu = await readActiveGpu();
  } catch (error) {
    console.warn('[Gpu] Could not read the active adapter for the settings page', error);
  }
  return { applied: gpuPreferenceApplied.preference, source: gpuPreferenceApplied.source, activeGpu };
});

// The settings page's choice of the display wallpaper mode uses (see "Wallpaper display choice").
ipcMain.handle('wallpaper-displays-get', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return null;
  }
  return getWallpaperDisplaysState();
});

ipcMain.handle('wallpaper-display-set', (event, displayId) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return null;
  }
  return setWallpaperDisplayChoice(displayId);
});

// macOS wallpaper mode: the rects (viewport CSS px) of the controls on screen, for the click
// catchers that keep those clicks away from Finder and so from Stage Manager (issue #698).
ipcMain.on('wallpaper-hit-regions', (event, rects) => {
  if (process.platform !== 'darwin' || !isTrustedMainWindowContents(event.sender)) {
    return;
  }
  macWallpaperHitRects = Array.isArray(rects) ? rects.slice(0, MAX_HIT_PANELS) : [];
  syncMacWallpaperHitPanels();
});

// Wallpaper mode: a text field opens a small focused window at itself, because the wallpaper window
// is parented under the desktop and never receives keyboard or IME input (see
// electron/wallpaper/textInputOverlay.cjs and docs/wallpaper-mode.md). The window is built here so
// it is isolated like the app's other windows (D605); the session logic lives in the module.
function loadWallpaperTextInputPage(win) {
  if (isElectronDevRuntime()) {
    win.loadURL(new URL('wallpaper-input.html', getDevServerOrigin()).toString());
    return;
  }
  win.loadFile(path.join(__dirname, '../dist/wallpaper-input.html'));
}

function createWallpaperTextInputWindow(bounds) {
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    thickFrame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    autoHideMenuBar: true,
    title: 'Folia',
    webPreferences: {
      preload: path.join(__dirname, 'wallpaperTextInputPreload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      backgroundThrottling: false,
      sandbox: true,
    },
  });
  isolateFirstPartyWindow(win);
  loadWallpaperTextInputPage(win);
  return win;
}

const wallpaperTextInput = createTextInputOverlay({
  getMainWindow: () => mainWindow,
  createOverlayWindow: createWallpaperTextInputWindow,
  getWorkAreas: () => screen.getAllDisplays().map(display => display.workArea),
  isWallpaperModeEnabled,
  // Wayland places top-level windows itself (Electron's x/y are ignored), so the typing window
  // cannot cover the field there; text fields keep the old no-keyboard behaviour on Wayland.
  isWindowPositioningSupported: () => !(process.platform === 'linux' && Boolean(process.env.WAYLAND_DISPLAY)),
});

registerTextInputOverlayIpc({
  ipcMain,
  overlay: wallpaperTextInput,
  isTrustedOwner: isFirstPartyWindowContents,
});

// The 后台节流 switch as the main window sees it: in force (on, not standing down), and the window
// minimised or hidden while it is.
ipcMain.handle('background-throttling-get', (event) => (
  isTrustedMainWindowContents(event.sender)
    ? backgroundThrottling.getState()
    : { active: false, hidden: false }
));

ipcMain.handle('playback-display-sleep-set-active', (event, active) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }
  return displaySleepBlocker.setActive(Boolean(active));
});

ipcMain.handle('set-app-locale', firstParty('set-app-locale', (event, localeKey) => {
  if (localeKey === 'zh-CN' || localeKey === 'zh-TW' || localeKey === 'en' || localeKey === 'in' || localeKey === 'vi') {
    store.set(APP_LOCALE_KEY, localeKey);
    refreshTrayMenu();
  }
  return localeKey;
}));

ipcMain.handle('save-settings', firstParty('save-settings', (event, key, value) => {
  // electron-store's set() also accepts an object of key/value pairs, which would bypass the
  // per-key guards below.
  if (typeof key !== 'string') {
    return getPublicSettings();
  }
  // The HiFi key is the old home of the approved mpv path (now in a file of main's own): nothing
  // reads it any more, and the renderer has no business writing it.
  // The community mods switch lets third-party code run: only the mod system writes it, after the user confirmed
  // in a native dialog (folia-mods:set-community). A page in the window (a mod among them) cannot set it here.
  if (key === 'DISCORD_RICH_PRESENCE_APPLICATION_ID' || key === COMMUNITY_MODS_SETTING_KEY || isReservedAiCredentialKey(key) || isReservedHifiSettingKey(key)) {
    return getPublicSettings();
  }
  if (isAiCredentialKey(key)) {
    // Only a string is a key; '' is the explicit clear. Anything else must not wipe a saved key.
    if (typeof value === 'string') {
      aiCredentials.set(key, value);
    }
    return getPublicSettings();
  }

  let nextValue = value;
  if (key === UPDATE_CHANNEL_SETTING_KEY) {
    const channel = normalizeUpdateChannelSelection(value);
    if (!channel) {
      return getPublicSettings();
    }
    nextValue = channel;
  }
  if (key === GPU_PREFERENCE_SETTING_KEY) {
    if (normalizeGpuPreference(value) !== value) {
      return getPublicSettings();
    }
    console.info(`[Gpu] Preference set to ${value}; takes effect on the next launch`);
  }
  if (key === NATIVE_SMTC_SETTING_KEY) {
    if (!nativeSmtcStatus.supported) {
      return getPublicSettings();
    }
    console.info(`[SMTC] Folia's own system media controls set ${value ? 'on' : 'off'}; takes effect on the next launch`);
  }
  if (
    key === MINIMIZE_TO_TRAY_SETTING_KEY ||
    key === CLOSE_TO_TRAY_SETTING_KEY ||
    key === HIDE_TASKBAR_ICON_SETTING_KEY ||
    key === REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY ||
    key === REMOTE_CONTROL_SKIP_TASKBAR_SETTING_KEY ||
    key === REMOTE_CONTROL_HIDE_TITLEBAR_SETTING_KEY ||
    key === REMOTE_CONTROL_CLICK_THROUGH_SETTING_KEY ||
    key === REMOTE_CONTROL_EXPAND_COVER_SETTING_KEY ||
    key === REMOTE_CONTROL_TEXT_SHADE_SETTING_KEY ||
    key === TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY ||
    key === DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY ||
    key === VOICE_INPUT_PAUSE_ENABLED_SETTING_KEY ||
    key === PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_SETTING_KEY ||
    key === MOD_SYSTEM_ENABLED_SETTING_KEY ||
    key === BACKGROUND_THROTTLING_SETTING_KEY ||
    key === NATIVE_SMTC_SETTING_KEY ||
    key === WALLPAPER_MODE_SETTING_KEY ||
    key === WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY ||
    key === WALLPAPER_FORWARD_MOUSE_SETTING_KEY ||
    key === WALLPAPER_ZGUARD_SETTING_KEY ||
    key === WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY ||
    key === USE_NATIVE_MAC_TRAFFIC_LIGHTS_SETTING_KEY
  ) {
    nextValue = Boolean(value);
  }
  store.set(key, nextValue);

  if (key === BACKGROUND_THROTTLING_SETTING_KEY || key === WALLPAPER_MODE_SETTING_KEY) {
    backgroundThrottling.refresh();
  }

  if (key === MOD_SYSTEM_ENABLED_SETTING_KEY && modSystem) {
    // Turning the switch off deactivates every running mod immediately rather
    // than only hiding the UI; turning it on discovers and activates whatever
    // the user had already confirmed.
    // Through reloadChanged: a source mod that stops gets its onBeforeUnload first; ordinary mods restart as before.
    modSystem.reloadChanged({ differential: false }).catch((error) => {
      console.error('[Mods] Failed to apply the mod system switch', error);
    });
  }

  if (key === WALLPAPER_MODE_SETTING_KEY) {
    // Let the renderer receive its save-settings response before the process relaunches, while
    // coalescing rapid toggles into one handoff/relaunch operation.
    scheduleWallpaperModeRelaunch(Boolean(nextValue));
  }

  // Windows helper flags are process launch arguments: restart the helper in place so the new
  // switch takes effect. Kill + re-attach keeps the window welded to the WorkerW throughout
  // (a graceful detach would race the fresh attach over the same window).
  if (
    process.platform === 'win32' &&
    (key === WALLPAPER_FORWARD_MOUSE_SETTING_KEY || key === WALLPAPER_ZGUARD_SETTING_KEY) &&
    isWindowsWallpaperMode()
  ) {
    windowsWallpaper.killHelper();
    windowsWallpaper.attach();
  }

  // macOS: the forward-mouse switch is the in-place interactivity toggle — start/stop the tap on
  // the live wallpaper session (no helper to restart).
  if (
    process.platform === 'darwin' &&
    key === WALLPAPER_FORWARD_MOUSE_SETTING_KEY &&
    isMacWallpaperMode()
  ) {
    if (isMacWallpaperActive) {
      isMacWallpaperInteractionEnabled = Boolean(nextValue);
      if (isMacWallpaperInteractionEnabled) {
        startMacWallpaperInteraction();
      } else {
        stopMacWallpaperInteraction();
      }
    }
  }

  // macOS: the Dock auto-hide switch applies live to the wallpaper session. Turning it off always
  // restores the Dock; turning it on hides only while the Dock is at the bottom edge (same rule the
  // wallpaper entry uses — a side Dock is never touched).
  if (
    process.platform === 'darwin' &&
    key === WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY &&
    isMacWallpaperMode()
  ) {
    if (isMacWallpaperActive) {
      const macController = getMacWallpaperController();
      if (macController) {
        if (Boolean(nextValue)) {
          try {
            if (macController.isDockAtBottom()) {
              void macController.setDockAutohide(true);
            }
          } catch (error) {
            // ignore
          }
        } else {
          void macController.restoreDock();
        }
      }
    }
  }

  if (key === 'enable_player_page_native_blur' && NATIVE_BLUR_SUPPORTED) {
    if (!isTransparentPlayerBackgroundEnabled()) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const enableNativeBlur = Boolean(nextValue);
        mainWindow.setBackgroundColor(enableNativeBlur ? '#00000000' : '#09090b');
        if (process.platform === 'darwin') {
          // A wallpaper session holds the window at the desktop layer, where vibrancy renders
          // behind the icons (the "wallpaper stuck" AppKit trap the entry path clears). The
          // stored choice is re-applied on session exit, so a mid-session toggle must not apply
          // vibrancy live — the session keeps it suppressed throughout.
          if (!isMacWallpaperActive) {
            mainWindow.setVibrancy(enableNativeBlur ? 'fullscreen-ui' : null);
          }
        } else if (process.platform === 'win32') {
          mainWindow.setBackgroundMaterial(enableNativeBlur ? 'acrylic' : 'none');
        }
      }
    }
  }

  if (key === ENABLE_UPDATE_CHECK_SETTING_KEY) {
    if (Boolean(nextValue)) {
      checkForUpdates().catch((error) => {
        setUpdateState({
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } else {
      setUpdateState({ status: 'disabled', error: null, availableVersion: null, downloadProgress: null, checkedVia: null, githubFailed: false });
    }
  }

  if (key === ENABLE_AUTO_UPDATE_SETTING_KEY) {
    publishUpdateStatus();
    if (Boolean(nextValue) && updateState.availableVersion) {
      downloadAvailableUpdate().catch((error) => {
        setUpdateState({
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  if (key === UPDATE_CHANNEL_SETTING_KEY) {
    const updater = ensureAutoUpdater();
    if (updater) {
      configureAutoUpdaterChannel(updater);
    }

    setUpdateState({
      status: getUpdateCheckEnabled() && isUpdateCheckSupported() ? 'idle' : 'unsupported',
      availableVersion: null,
      updateUrl: FOLIA_RELEASES_URL,
      error: null,
      downloadProgress: null,
      checkedVia: null,
      githubFailed: false,
    });

    if (getUpdateCheckEnabled() && isPackagedUpdateRuntime() && isUpdateCheckSupported()) {
      checkForUpdates().catch((error) => {
        setUpdateState({
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  if (key === HIDE_TASKBAR_ICON_SETTING_KEY) {
    setMainWindowSkipTaskbarEnabled(nextValue);
  }

  if (key === REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY) {
    remoteControlAlwaysOnTop = Boolean(nextValue);
    applyRemoteControlAlwaysOnTop(remoteControlWindow);
  }

  if (key === REMOTE_CONTROL_SKIP_TASKBAR_SETTING_KEY) {
    remoteControlSkipTaskbarEnabled = Boolean(nextValue);
    applyRemoteControlSkipTaskbar(remoteControlWindow);
  }

  if (key === REMOTE_CONTROL_HIDE_TITLEBAR_SETTING_KEY) {
    remoteControlHideTitlebarEnabled = Boolean(nextValue);
    applyRemoteControlWindowPresentation(remoteControlWindow);
  }

  if (key === REMOTE_CONTROL_CLICK_THROUGH_SETTING_KEY) {
    remoteControlClickThroughEnabled = Boolean(nextValue);
    applyRemoteControlWindowPresentation(remoteControlWindow);
    refreshTrayMenu();
  }

  if (key === REMOTE_CONTROL_EXPAND_COVER_SETTING_KEY) {
    remoteControlExpandCoverEnabled = Boolean(nextValue);
    if (remoteControlExpandCoverEnabled) {
      bringRemoteControlCoverOnScreen(remoteControlWindow);
    }
    applyRemoteControlWindowPresentation(remoteControlWindow);
  }

  if (key === REMOTE_CONTROL_TEXT_SHADE_SETTING_KEY) {
    remoteControlTextShadeEnabled = Boolean(nextValue);
    applyRemoteControlWindowPresentation(remoteControlWindow);
  }

  if (key === STAGE_MODE_SOURCE_SETTING_KEY) {
    void stageApi.syncStageModeState?.().catch((error) => {
      console.error('[Stage] Failed to sync Stage mode source setting', error);
    });
  }

  if (key === DISCORD_RICH_PRESENCE_ENABLED_SETTING_KEY) {
    void discordPresence.refresh();
    broadcastPlaybackSyncBridgeStatus();
  }

  if (key === VOICE_INPUT_PAUSE_ENABLED_SETTING_KEY) {
    voiceInputPauseMonitor.syncState();
  }

  return getPublicSettings();
}));

ipcMain.handle('get-cache-directory', firstParty('get-cache-directory', () => {
  return {
    path: getConfiguredCacheDirectory(),
    isDefault: !store.has(CACHE_DIRECTORY_SETTING_KEY),
  };
}));

ipcMain.handle('choose-cache-directory', firstParty('choose-cache-directory', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return {
      canceled: true,
      path: getConfiguredCacheDirectory(),
      isDefault: !store.has(CACHE_DIRECTORY_SETTING_KEY),
    };
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose cache directory',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: getConfiguredCacheDirectory(),
  });

  if (result.canceled || result.filePaths.length === 0) {
    return {
      canceled: true,
      path: getConfiguredCacheDirectory(),
      isDefault: !store.has(CACHE_DIRECTORY_SETTING_KEY),
    };
  }

  const selectedPath = result.filePaths[0];
  store.set(CACHE_DIRECTORY_SETTING_KEY, selectedPath);

  return {
    canceled: false,
    path: selectedPath,
    isDefault: false,
  };
}));

ipcMain.handle('reset-cache-directory', firstParty('reset-cache-directory', () => {
  store.delete(CACHE_DIRECTORY_SETTING_KEY);
  return {
    path: getConfiguredCacheDirectory(),
    isDefault: true,
  };
}));

// What earlier versions downloaded, gone from this machine: up to 330MB nothing reads now. Once per
// launch, off the startup path; a file that will not go (in use, read-only) is tried again next time.
app.whenReady().then(() => setTimeout(() => {
  removeDownloadedLeftovers(getDownloadedModelsDirectory())
    .then(({ removed, bytes }) => {
      if (removed.length) console.log(`[Models] removed ${removed.length} downloaded model files (${Math.round(bytes / 1048576)}MB) the app no longer reads`);
    })
    .catch((error) => console.warn('[Models] could not remove the old downloads', error?.message || error));
}, 10_000));

// The same leftovers in the folder the listener chose for them (LEGACY_MODELS_DIRECTORY_SETTING_KEY)
// are theirs, not the app's: deleted only when they say so, from the one-time prompt in the renderer
// (components/modal/LegacyModelsPrompt.tsx). Only the old files go, never the folder or anything else
// in it (removeDownloadedLeftovers). Answered or dismissed, the setting is cleared and never asked again.
const getLegacyModelsDirectory = () => {
  const configured = store.get(LEGACY_MODELS_DIRECTORY_SETTING_KEY);
  if (typeof configured !== 'string' || !configured.trim()) return null;
  const dir = path.resolve(configured.trim());
  // userData/models is cleaned above without asking; the installer's own is never a leftover.
  const ours = [getDownloadedModelsDirectory(), getBundledModelsDirectory()].map(own => path.resolve(own));
  return ours.includes(dir) ? null : dir;
};

ipcMain.handle('legacy-models-check', firstParty('legacy-models-check', async () => {
  const dir = getLegacyModelsDirectory();
  if (!dir) {
    store.delete(LEGACY_MODELS_DIRECTORY_SETTING_KEY);
    return null;
  }
  const { paths, bytes } = await measureLeftovers(dir);
  if (!paths.length) {
    // Moved, emptied by hand, or on a drive that is not connected: nothing to ask about. A drive that
    // comes back later is not asked about either - the folder is the listener's to tidy from here.
    store.delete(LEGACY_MODELS_DIRECTORY_SETTING_KEY);
    return null;
  }
  return { dir, count: paths.length, bytes };
}));

ipcMain.handle('legacy-models-resolve', firstParty('legacy-models-resolve', async (_event, action) => {
  const dir = getLegacyModelsDirectory();
  if (action === 'delete' && dir) {
    try {
      const { removed, bytes } = await removeDownloadedLeftovers(dir);
      console.log(`[Models] removed ${removed.length} old model files (${Math.round(bytes / 1048576)}MB) from ${dir}, as asked`);
    } catch (error) {
      // Kept, so the prompt comes back next launch rather than leaving files it said it would delete.
      console.warn('[Models] could not remove the old models in the chosen folder', error?.message || error);
      return { ok: false };
    }
  }
  store.delete(LEGACY_MODELS_DIRECTORY_SETTING_KEY);
  return { ok: true };
}));

ipcMain.handle('legacy-models-open', firstParty('legacy-models-open', async () => {
  const dir = getLegacyModelsDirectory();
  return dir ? (await shell.openPath(dir)) === '' : false;
}));

ipcMain.handle('updates-get-status', () => {
  return getUpdateStatus();
});

ipcMain.handle('updates-check', firstParty('updates-check', () => {
  return checkForUpdates({ manual: true });
}));

ipcMain.handle('updates-mark-seen', firstParty('updates-mark-seen', (event, version) => {
  return markUpdateSeen(version);
}));

ipcMain.handle('updates-open-release-page', firstParty('updates-open-release-page', (event, version) => {
  return openUpdateReleasePage(version);
}));

ipcMain.handle('open-external-url', firstParty('open-external-url', (event, url) => {
  return openExternalUrl(url);
}));

ipcMain.handle('updates-download', firstParty('updates-download', () => {
  return downloadAvailableUpdate();
}));

ipcMain.handle('updates-quit-and-install', firstParty('updates-quit-and-install', () => {
  const updater = ensureAutoUpdater();
  if (!isAutoUpdaterSupported() || !updater || updateState.status !== 'downloaded') {
    return false;
  }

  // Wallpaper mode is process-wide state: quitAndInstall relaunches the app without letting us
  // clear env, and a wrapped session's WAYLAND_SOCKET is a dead fd after restart. Drop the mode
  // first so the updated app comes back as a normal window.
  if (isWallpaperModeEnabled()) {
    store.set(WALLPAPER_MODE_SETTING_KEY, false);
  }

  updater.quitAndInstall(false, true);
  return true;
}));

ipcMain.handle('get-audio-cache', firstParty('get-audio-cache', async (event, cacheKey) => {
  return readAudioCacheEntry(cacheKey);
}));

ipcMain.handle('has-audio-cache', firstParty('has-audio-cache', async (event, cacheKey) => {
  return hasAudioCacheEntry(cacheKey);
}));

ipcMain.handle('save-audio-cache', firstParty('save-audio-cache', async (event, cacheKey, data, mimeType, limitBytes) => {
  noteMediaCacheLimit(limitBytes);
  await writeAudioCacheEntry(cacheKey, data, mimeType, limitBytes);
  return true;
}));

// The listener's media cache limit, named before a source keeps a file in a cache of its own (see noteMediaCacheLimit).
ipcMain.handle('set-media-cache-limit', firstParty('set-media-cache-limit', async (event, limitBytes) => {
  noteMediaCacheLimit(limitBytes);
  return true;
}));

// A copy playback found to be less than the song: deleted only while it is the file that was read.
ipcMain.handle('remove-audio-cache', firstParty('remove-audio-cache', async (event, cacheKey, size) => {
  const { dataPath, metaPath } = getAudioCachePaths(cacheKey);
  return removeAudioCacheFileOfSize(dataPath, metaPath, size);
}));

ipcMain.handle('get-audio-cache-usage', async () => {
  return getAudioCacheUsageBytes();
});

ipcMain.handle('get-audio-cache-stats', async () => {
  return getAudioCacheStats();
});

ipcMain.handle('clear-audio-cache', firstParty('clear-audio-cache', async () => {
  await clearAudioCacheDirectory();
  return true;
}));

ipcMain.handle('transcode-fallback-request', firstParty('transcode-fallback-request', async (_event, request) => {
  return transcodeService.request(request);
}));

ipcMain.handle('transcode-fallback-cancel', firstParty('transcode-fallback-cancel', (_event, requestId) => {
  return transcodeService.cancel(requestId);
}));

ipcMain.handle('get-cover-cache', firstParty('get-cover-cache', async (event, cacheKey) => {
  return readCoverCacheEntry(cacheKey);
}));

ipcMain.handle('save-cover-cache', firstParty('save-cover-cache', async (event, cacheKey, data, mimeType) => {
  await writeCoverCacheEntry(cacheKey, data, mimeType);
  return true;
}));

ipcMain.handle('remove-cover-cache', firstParty('remove-cover-cache', async (event, cacheKey) => {
  await removeCoverCacheEntry(cacheKey);
  return true;
}));

ipcMain.handle('get-cover-cache-usage', async () => {
  return getCoverCacheUsageBytes();
});

ipcMain.handle('clear-cover-cache', firstParty('clear-cover-cache', async () => {
  await clearCoverCacheDirectory();
  return true;
}));

ipcMain.handle('has-local-cover-asset', firstParty('has-local-cover-asset', async (_event, assetId) => {
  return localCoverAssetStore.has(assetId);
}));

ipcMain.handle('save-local-cover-asset', firstParty('save-local-cover-asset', async (_event, assetId, data, mimeType) => {
  await localCoverAssetStore.write(assetId, data, mimeType);
  return true;
}));

ipcMain.handle('remove-local-cover-asset', firstParty('remove-local-cover-asset', async (_event, assetId) => {
  return localCoverAssetStore.remove(assetId);
}));

ipcMain.handle('clear-local-cover-assets', firstParty('clear-local-cover-assets', async () => {
  return localCoverAssetStore.clear();
}));

// 内嵌后端的端口、状态、重启、诊断快照与主动自检（electron/loginBackendIpc.cjs）。
// 它交回登录诊断与自检的登记表（{ diagnostics }，Folium 2.0 接缝）：里面是还在宿主里的内嵌后端，音源模组的
// api.diagnostics 往里登记。
const loginBackend = registerLoginBackendIpc({
    ipcMain,
    app,
    safeStorage,
    getDefaultSession: () => session.defaultSession,
    networkRecorder,
    isTrustedSender: isFirstPartyWindowContents,
});
// 音源模组的 api.diagnostics：登记进同一张表，快照与自检和登录窗口的两个通道答的一样。
const loginDiagnostics = {
    register: (sourceId, backend) => loginBackend.diagnostics.register(sourceId, backend),
    snapshot: loginBackend.snapshot,
    selfCheck: loginBackend.selfCheck,
};

ipcMain.handle('window-minimize', firstParty('window-minimize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  // Wallpaper windows have no minimize semantics; leaving wallpaper mode goes through the setting.
  if (isWallpaperModeEnabled()) {
    return false;
  }

  if (isMinimizeToTrayEnabled()) {
    return hideMainWindow();
  }

  mainWindow.minimize();
  refreshTrayMenu();
  return true;
}));

// The 显示/隐藏主界面 command. Not the tray item's toggleMainWindowVisibility: see mainWindowToggle.cjs.
const performMainWindowToggleHideOrMinimize = (action, win, inFront) => {
  if (action === 'hide') {
    // Windows leaves a hidden window in the foreground, with the keyboard going nowhere; letting go
    // of the focus first gives it back to the program underneath. Skip when the window was not in
    // the foreground (e.g. an always-on-top overlay), so the active program keeps focus.
    if (process.platform === 'win32' && inFront) {
      win.blur();
    }
    return hideMainWindow();
  }
  if (action === 'minimize') {
    win.minimize();
    refreshTrayMenu();
    return true;
  }
  return false;
};

const macFullScreenHideDeferrer = createMacFullScreenHideDeferrer({
  getWindow: () => mainWindow,
  isWallpaperMode: isWallpaperModeEnabled,
  performAction: (action, win) => {
    performMainWindowToggleHideOrMinimize(action, win, false);
  },
});

ipcMain.handle('window-toggle-visibility', firstParty('window-toggle-visibility', () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    macFullScreenHideDeferrer.cancel();
    return false;
  }

  const ozonePlatform = resolveLinuxOzonePlatform({ ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') });
  const inFront = isWindowInFront(mainWindow);
  const alwaysOnTop = windowAlwaysOnTopSupported && mainWindow.isAlwaysOnTop();
  const action = resolveMainWindowToggle({
    wallpaperMode: isWallpaperModeEnabled(),
    visible: isMainWindowVisible(),
    inFront,
    alwaysOnTop,
    canRaise: ozonePlatform !== 'wayland',
    hasTray: Boolean(appTray),
    skipTaskbar: mainWindowSkipTaskbarEnabled && isSkipTaskbarEffective({ platform: process.platform, ozonePlatform }),
  });

  if (action === 'show') {
    macFullScreenHideDeferrer.cancel();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
    focusMainWindow();
    return true;
  }

  if (action === 'hide' || action === 'minimize') {
    if (process.platform === 'darwin' && macFullScreenHideDeferrer.mustWait(mainWindow)) {
      return macFullScreenHideDeferrer.defer(mainWindow, action);
    }
    macFullScreenHideDeferrer.cancel();
    return performMainWindowToggleHideOrMinimize(action, mainWindow, inFront);
  }

  macFullScreenHideDeferrer.cancel();
  return false;
}));

ipcMain.handle('window-toggle-maximize', firstParty('window-toggle-maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  if (isWallpaperModeEnabled()) {
    return mainWindow.isMaximized();
  }

  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
    return false;
  }

  mainWindow.maximize();
  return true;
}));

ipcMain.handle('window-toggle-fullscreen', (event) => {
  if (!isTrustedMainWindowContents(event.sender) || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  // Fullscreen would tear the wallpaper window out of its desktop-layer geometry.
  if (isWallpaperModeEnabled()) {
    return isMainWindowFullscreen(mainWindow);
  }

  const nextFullscreen = !isMainWindowFullscreen(mainWindow);
  setMainWindowFullscreen(mainWindow, nextFullscreen);
  return nextFullscreen;
});

ipcMain.handle('window-close', firstParty('window-close', () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  // Closing a wallpaper window is meaningless; exit goes through the wallpaper mode setting.
  if (isWallpaperModeEnabled()) {
    return false;
  }

  // The titlebar X hides to the tray. A close from the system (the Windows taskbar, Alt+F4, the macOS
  // red light) is judged in the window's own 'close' event by the same setting (closeToTray.cjs); the
  // tray's Quit, app-quit and the end of the session still exit.
  if (readStoredBoolean(CLOSE_TO_TRAY_SETTING_KEY, false) && appTray) {
    return hideMainWindow();
  }

  mainWindow.close();
  return true;
}));

// Sleep timer and other explicit "exit the whole app" paths. Unlike window-close this
// quits even when closing-to-tray is enabled, and runs the before-quit cleanup.
ipcMain.handle('app-quit', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }
  app.quit();
  return true;
});

ipcMain.handle('window-is-maximized', () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  return mainWindow.isMaximized();
});

ipcMain.handle('window-is-fullscreen', (event) => {
  if (!isTrustedMainWindowContents(event.sender) || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  return isMainWindowFullscreen(mainWindow);
});

// macOS 原生红绿灯显隐：渲染层把标题栏 reveal / 点击穿透状态同步过来。
// 全屏时系统自己会藏，这里照常设置也不会冲突。
ipcMain.handle('window-set-traffic-lights-visible', (event, visible) => {
  if (!isTrustedMainWindowContents(event.sender) || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  if (mainWindow.__nativeTrafficLights !== true || typeof mainWindow.setWindowButtonVisibility !== 'function') {
    return false;
  }
  try {
    mainWindow.setWindowButtonVisibility(visible === true);
    return true;
  } catch {
    return false;
  }
});

// 当前主窗口是不是带系统红绿灯建的。设置重启后才生效，渲染层靠它决定还画不画自绘的窗口按钮。
ipcMain.handle('window-has-native-traffic-lights', (event) => {
  if (!isTrustedMainWindowContents(event.sender) || !mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  return mainWindow.__nativeTrafficLights === true;
});

ipcMain.handle('window-get-transparent-mode', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }

  return isTransparentPlayerBackgroundEnabled();
});

ipcMain.handle('window-set-transparent-mode', async (event, enabled, handoff) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }

  return setMainWindowTransparentMode(Boolean(enabled), handoff);
});

ipcMain.handle('window-playback-handoff-consume', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return null;
  }

  return windowPlaybackHandoffStore.consume(mainWindow);
});

ipcMain.handle('window-playback-handoff-submit', (event, requestId, handoff) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }

  if (typeof requestId !== 'string' || !requestId.trim()) {
    return rememberWindowPlaybackHandoff(handoff);
  }

  return resolvePendingWindowPlaybackHandoffRequest(requestId, handoff);
});

ipcMain.handle('window-get-click-through', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }

  return mainWindowClickThroughEnabled;
});

ipcMain.handle('window-set-click-through', (event, enabled) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }

  return setMainWindowClickThroughEnabled(enabled);
});

ipcMain.handle('window-set-click-through-unlock-hover', (event, active, viewportWidth, coordinates, side) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }

  return mainWindowUnlockHoverRequests.handle(active, viewportWidth, coordinates, mainWindow.getBounds(), mainWindow.webContents.getZoomFactor(), side);
});

ipcMain.handle('window-get-always-on-top', (event) => {
  if (!isTrustedMainWindowContents(event.sender) && !isTrustedRemoteControlContents(event.sender)) {
    return false;
  }

  // On native Wayland isAlwaysOnTop() only echoes the last request, never the compositor's state.
  if (!windowAlwaysOnTopSupported) {
    return false;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindowAlwaysOnTop = mainWindow.isAlwaysOnTop();
  }

  return mainWindowAlwaysOnTop;
});

ipcMain.handle('window-set-always-on-top', (event, enabled) => {
  if (!isTrustedMainWindowContents(event.sender) && !isTrustedRemoteControlContents(event.sender)) {
    return false;
  }

  return setMainWindowAlwaysOnTop(enabled);
});

ipcMain.handle('obs-browser-source-get-status', createSenderGuardedHandler({
  channel: 'obs-browser-source-get-status',
  // 主窗才有浏览器源这张设置页；远控窗用不到它，所以这里只认主窗。
  isTrusted: (event) => isTrustedMainWindowContents(event.sender),
  handler: () => buildObsBrowserSourceStatus(),
}));
// On the payload: it carries the browser-source token and the full push URL. That token only feeds
// the local browser-source overlay - display content, no account permissions, no secrets - so this
// is not a credential-leak fix and it is not a merge blocker on its own. The three handlers beside it
// (set-enabled / regenerate-token / publish-config) all gate on the sender; this one was the odd one
// out, and gating it keeps the response surface uniform.

ipcMain.handle('obs-browser-source-set-enabled', async (event, enabled) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to toggle OBS browser source.');
  }

  store.set(OBS_BROWSER_SOURCE_ENABLED_SETTING_KEY, Boolean(enabled));
  return syncObsBrowserSourceServerState();
});

ipcMain.handle('obs-browser-source-regenerate-token', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to regenerate OBS browser source token.');
  }

  const nextToken = crypto.randomBytes(32).toString('base64url');
  store.set(OBS_BROWSER_SOURCE_TOKEN_SETTING_KEY, nextToken);
  broadcastObsBrowserSourceStatus();
  return buildObsBrowserSourceStatus();
});

ipcMain.handle('obs-browser-source-publish-config', (event, config) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to publish OBS browser source config.');
  }

  latestObsBrowserSourceConfig = config || null;
  if (latestObsBrowserSourceConfig) {
    broadcastObsBrowserSourceEvent('config', latestObsBrowserSourceConfig);
  }
  return true;
});

ipcMain.handle('obs-browser-source-publish-clock', (event, clock) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to publish OBS browser source clock.');
  }

  latestObsBrowserSourceClock = clock || null;
  if (latestObsBrowserSourceClock) {
    broadcastObsBrowserSourceEvent('clock', latestObsBrowserSourceClock);
  }
  return true;
});

ipcMain.handle('obs-browser-source-publish-audio', (event, audio) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to publish OBS browser source audio.');
  }

  latestObsBrowserSourceAudio = audio || null;
  if (latestObsBrowserSourceAudio) {
    broadcastObsBrowserSourceEvent('audio', latestObsBrowserSourceAudio);
  }
  return true;
});

ipcMain.handle('lyric-api-get-status', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read Lyrics API status.');
  }
  return lyricApi.buildStatus();
});

ipcMain.handle('lyric-api-set-enabled', (event, enabled) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to change Lyrics API state.');
  }
  return lyricApi.setEnabled(Boolean(enabled));
});

ipcMain.handle('lyric-api-publish', (event, lyrics, offset, clipStartMs) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return false;
  }
  return lyricApi.publishLyricData(lyrics, offset, clipStartMs);
});

ipcMain.handle('discord-presence-get-status', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read Discord presence status.');
  }

  return discordPresence.getStatus();
});

ipcMain.handle('discord-presence-publish-snapshot', (event, snapshot) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to publish Discord presence state.');
  }

  return discordPresence.publishSnapshot(snapshot);
});

ipcMain.handle('playback-sync-bridge-get-status', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read playback sync bridge status.');
  }

  return buildPlaybackSyncBridgeStatus();
});

ipcMain.handle('voice-input-pause-get-status', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read voice input pause status.');
  }

  return voiceInputPauseMonitor.getStatus();
});

ipcMain.handle('stage-get-status', firstParty('stage-get-status', () => {
  return stageApi.buildStageStatus();
}));

ipcMain.handle('stage-set-enabled', firstParty('stage-set-enabled', async (_event, enabled) => {
  return stageApi.setStageEnabled(enabled);
}));

ipcMain.handle('stage-regenerate-token', firstParty('stage-regenerate-token', async () => {
  return stageApi.regenerateStageToken();
}));

ipcMain.handle('stage-clear-state', firstParty('stage-clear-state', async () => {
  return stageApi.clearStageState();
}));

ipcMain.handle('stage-complete-external-play', (event, result) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to complete a Stage external play request.');
  }

  return stageApi.completeStageExternalPlayRequest(result);
});

ipcMain.handle('stage-publish-player-snapshot', (event, snapshot, options) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to publish Stage player state.');
  }

  return stageApi.publishStagePlayerSnapshot(snapshot, options);
});

ipcMain.handle('stage-complete-player-control', (event, result) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to complete a Stage player control request.');
  }

  return stageApi.completeStagePlayerControlRequest(result);
});

ipcMain.handle('stage-complete-player-queue', (event, result) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to complete a Stage player queue request.');
  }

  return stageApi.completeStagePlayerQueueRequest(result);
});

ipcMain.handle('stage-complete-player-search', (event, result) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to complete a Stage player search request.');
  }

  return stageApi.completeStagePlayerSearchRequest(result);
});

// Created on first use: globalShortcut only works once the app is ready, and the renderer asks
// only after its window has loaded.
let globalShortcutController = null;
const getGlobalShortcutController = () => {
  if (!globalShortcutController) {
    globalShortcutController = createGlobalShortcutController({
      globalShortcut,
      backend: usesGlobalShortcutsPortal({ ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') }) ? 'portal' : 'native',
      // TODO: macOS keeps the app running after its window closes, so the keys stay held and a
      // press with no window does nothing. Reopening the window, or letting the keys go on `closed`,
      // is undecided until it can be tried on a Mac.
      onTrigger: (accelerator) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('global-shortcut-triggered', accelerator, performance.now());
        }
      },
    });
  }
  return globalShortcutController;
};

ipcMain.handle('global-shortcuts-backend', () => (
  usesGlobalShortcutsPortal({ ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') }) ? 'portal' : 'native'
));

ipcMain.handle('global-shortcuts-set', (event, accelerators) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to set global shortcuts.');
  }

  return getGlobalShortcutController().apply(accelerators);
});

app.on('will-quit', () => {
  stageApi.dispose();
  globalShortcutController?.dispose();
  hifiSession.killSync();
  hifiMpris?.dispose();
  nativeSmtc.dispose();
  hifiInstaller.cancel();
});

ipcMain.handle('thumbar-update-buttons', (event, state) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to update taskbar controls.');
  }

  // One report feeds both: the Windows taskbar buttons and the macOS Dock menu.
  macDockMenu.setState(state);
  return windowsThumbar.setState(state);
});

ipcMain.handle('remote-control-open', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to open the remote control window.');
  }

  createRemoteControlWindow();
  return true;
});

ipcMain.handle('remote-control-toggle', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to toggle the remote control window.');
  }

  if (remoteControlWindow && !remoteControlWindow.isDestroyed()) {
    remoteControlWindow.close();
    return false;
  }

  createRemoteControlWindow();
  return true;
});

ipcMain.handle('remote-control-close', (event) => {
  // The remote window closes itself; the main window closes it from Settings → Remote Control.
  if (!isTrustedRemoteControlContents(event.sender) && !isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to close the remote control window.');
  }

  if (!remoteControlWindow || remoteControlWindow.isDestroyed()) {
    return false;
  }

  remoteControlWindow.close();
  return true;
});

ipcMain.handle('remote-control-get-always-on-top', (event) => {
  if (!isTrustedRemoteControlContents(event.sender) && !isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read remote control always-on-top state.');
  }

  // On native Wayland isAlwaysOnTop() only echoes the last request, never the compositor's state.
  if (!windowAlwaysOnTopSupported) {
    return false;
  }

  if (remoteControlWindow && !remoteControlWindow.isDestroyed()) {
    remoteControlAlwaysOnTop = remoteControlWindow.isAlwaysOnTop();
  }

  return remoteControlAlwaysOnTop;
});

ipcMain.handle('remote-control-set-always-on-top', (event, nextAlwaysOnTop) => {
  if (!isTrustedRemoteControlContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to update remote control always-on-top state.');
  }

  if (!windowAlwaysOnTopSupported) {
    return false;
  }

  remoteControlAlwaysOnTop = Boolean(nextAlwaysOnTop);
  store.set(REMOTE_CONTROL_ALWAYS_ON_TOP_SETTING_KEY, remoteControlAlwaysOnTop);

  applyRemoteControlAlwaysOnTop(remoteControlWindow);

  return remoteControlAlwaysOnTop;
});

ipcMain.handle('remote-control-get-window-settings', (event) => {
  if (!isTrustedRemoteControlContents(event.sender) && !isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read remote control window settings.');
  }

  return buildRemoteControlWindowSettings();
});

ipcMain.handle('remote-control-get-pointer-inside', (event) => {
  if (!isTrustedRemoteControlContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read the remote control pointer state.');
  }

  if (onWayland) {
    return null;
  }

  remoteControlPointerInside = isCursorInsideRemoteControlWindow();
  return remoteControlPointerInside;
});

ipcMain.handle('remote-control-set-queue-expansion', (event, wantedHeight, options) => {
  if (!isTrustedRemoteControlContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to resize the remote control window.');
  }

  return setRemoteControlQueueExpansion(
    remoteControlWindow,
    typeof wantedHeight === 'number' ? wantedHeight : null,
    {
      preview: options?.preview === true,
      direction: options?.direction === 'up' || options?.direction === 'down' ? options.direction : null,
    },
  );
});

ipcMain.handle('remote-control-publish-snapshot', (event, snapshot) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to publish remote control state.');
  }

  latestRemoteControlSnapshot = snapshot
    ? {
      ...(latestRemoteControlSnapshot && !Object.prototype.hasOwnProperty.call(snapshot, 'lyrics')
        ? { lyrics: latestRemoteControlSnapshot.lyrics }
        : {}),
      // The queue, like the lyrics, is only sent when it changed.
      ...(latestRemoteControlSnapshot && !Object.prototype.hasOwnProperty.call(snapshot, 'queue')
        ? { queue: latestRemoteControlSnapshot.queue }
        : {}),
      ...snapshot,
      mainWindowClickThroughEnabled,
      mainWindowAlwaysOnTop,
    }
    : null;
  if (latestRemoteControlSnapshot) {
    // The remote keeps the queue it was last sent: forward it only when this publish carried it.
    sendRemoteControlSnapshot(Object.prototype.hasOwnProperty.call(snapshot, 'queue')
      ? latestRemoteControlSnapshot
      : withoutRemoteControlQueue(latestRemoteControlSnapshot));
  }
  return true;
});

ipcMain.handle('remote-control-get-snapshot', (event) => {
  if (!isTrustedRemoteControlContents(event.sender) && !isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read remote control state.');
  }

  return latestRemoteControlSnapshot;
});

ipcMain.handle('remote-control-send-command', (event, command) => {
  if (!isTrustedRemoteControlContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to send a remote control command.');
  }

  if (command?.type === 'set-main-window-click-through') {
    return setMainWindowClickThroughEnabled(Boolean(command.enabled));
  }

  if (command?.type === 'set-main-window-always-on-top') {
    return setMainWindowAlwaysOnTop(Boolean(command.enabled));
  }

  if (command?.type === 'set-transparent-mode-enabled') {
    const nextEnabled = Boolean(command.enabled);
    return setMainWindowTransparentModeFromRemote(nextEnabled);
  }

  if (command?.type === 'disable-transparent-mode') {
    return setMainWindowTransparentModeFromRemote(false);
  }

  if (command?.type === 'resize-main-window') {
    const exportSize = sanitizeVideoExportSize(command);
    if (!mainWindow || mainWindow.isDestroyed() || !exportSize) {
      return false;
    }

    if (isMainWindowFullscreen(mainWindow)) {
      setMainWindowFullscreen(mainWindow, false);
    }

    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    }

    const fit = fitMainWindowBoundsToExportSize(exportSize);
    if (!fit) {
      return false;
    }
    mainWindow.focus();
    return true;
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  // The remote window's settings key: the settings open in the main window, so it comes up first,
  // and must take clicks. As the wallpaper it sits under the desktop icons (or lets every click
  // through on macOS), where a settings dialog could not be used: the key does nothing then.
  if (command?.type === 'open-remote-settings') {
    if (isX11WallpaperMode() || isWindowsWallpaperMode() || isMacWallpaperActive) {
      console.info('[RemoteControl] Settings key ignored: the main window is the wallpaper');
      return false;
    }
    if (mainWindowClickThroughEnabled) {
      setMainWindowClickThroughEnabled(false);
      console.info('[RemoteControl] Settings key turned main window click-through off');
    }
    focusMainWindow();
    console.info('[RemoteControl] Settings key opened the remote settings page');
  }

  mainWindow.webContents.send('remote-control-command', command);
  return true;
});

ipcMain.handle('video-export-choose-path', async (event, defaultName, extension, displayName) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to choose a video export path.');
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    return { canceled: true, filePath: null };
  }

  const safeExtension = extension === 'mp4' ? 'mp4' : 'webm';
  const safeDisplayName = typeof displayName === 'string' && displayName.trim()
    ? displayName.trim()
    : (safeExtension === 'mp4' ? 'MP4 Video' : 'WebM Video');
  const safeDefaultName = typeof defaultName === 'string' && defaultName.trim()
    ? defaultName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    : `folia-export.${safeExtension}`;
  const defaultFileName = safeDefaultName.endsWith(`.${safeExtension}`)
    ? safeDefaultName
    : `${safeDefaultName.replace(/\.[^.]+$/, '')}.${safeExtension}`;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save video export',
    defaultPath: path.join(app.getPath('videos'), defaultFileName),
    filters: [{ name: safeDisplayName, extensions: [safeExtension] }],
  });

  return {
    canceled: result.canceled || !result.filePath,
    filePath: result.filePath || null,
  };
});

ipcMain.handle('video-export-prepare-window', (event, size) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to resize the main window for export.');
  }

  const exportSize = sanitizeVideoExportSize(size);
  if (!mainWindow || mainWindow.isDestroyed() || !exportSize) {
    return false;
  }

  // The renderer sends its DPR at the moment of export; the mount-time report can be missing
  // or stale, and sizing with the wrong DPR renders the content at the wrong physical size.
  const reportedDpr = Number(size?.dpr);
  if (Number.isFinite(reportedDpr) && reportedDpr > 0) {
    mainWindow.__dpr = reportedDpr;
  }

  if (!videoExportWindowRestoreState) {
    videoExportWindowRestoreState = {
      bounds: mainWindow.__transparentFullscreen === true
        ? (mainWindow.__transparentFullscreenRestoreBounds || mainWindow.getBounds())
        : mainWindow.getBounds(),
      isMaximized: mainWindow.isMaximized(),
      isFullScreen: isMainWindowFullscreen(mainWindow),
    };
    backgroundThrottling.refresh();
  }

  if (isMainWindowFullscreen(mainWindow)) {
    setMainWindowFullscreen(mainWindow, false);
  }

  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  }

  const fit = fitMainWindowBoundsToExportSize(exportSize);
  if (!fit) {
    return false;
  }
  const { exportDpr } = fit;
  mainWindow.focus();
  return {
    success: true,
    dpr: exportDpr,
  };
});

ipcMain.handle('video-export-restore-window', (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to restore the main window after export.');
  }

  if (!mainWindow || mainWindow.isDestroyed() || !videoExportWindowRestoreState) {
    videoExportWindowRestoreState = null;
    backgroundThrottling.refresh();
    return false;
  }

  const restoreState = videoExportWindowRestoreState;
  videoExportWindowRestoreState = null;
  backgroundThrottling.refresh();
  mainWindow.setBounds(restoreState.bounds, true);

  if (restoreState.isFullScreen) {
    setMainWindowFullscreen(mainWindow, true);
  } else if (restoreState.isMaximized) {
    mainWindow.maximize();
  }

  return true;
});

// The export file is written chunk by chunk while recording (see videoExportFileWriter.cjs);
// a whole-file write would need the entire video in memory and in a single IPC message.
const assertTrustedVideoExportWriter = (event) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to write a video export file.');
  }
};

ipcMain.handle('video-export-open-file', (event, filePath) => {
  assertTrustedVideoExportWriter(event);
  return videoExportFileWriter.open(filePath);
});

ipcMain.handle('video-export-append-chunk', (event, sessionId, data) => {
  assertTrustedVideoExportWriter(event);
  return videoExportFileWriter.append(sessionId, data);
});

ipcMain.handle('video-export-finish-file', (event, sessionId) => {
  assertTrustedVideoExportWriter(event);
  return videoExportFileWriter.finish(sessionId);
});

ipcMain.handle('video-export-abort-file', (event, sessionId) => {
  assertTrustedVideoExportWriter(event);
  return videoExportFileWriter.abort(sessionId);
});

registerAlphaExportIpc({
  ipcMain,
  dialog,
  app,
  resolver: exportFfmpegResolver,
  getModSystem: () => modSystem,
  getMainWindow: () => mainWindow,
  getSenderWindow: (event) => BrowserWindow.fromWebContents(event.sender),
  isFirstParty: isFirstPartyWindowContents,
  isMainWindowSender: (event) => isTrustedMainWindowContents(event.sender),
});

ipcMain.handle('debug-get-rendered-fonts', async (event, selector) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to read rendered font data.');
  }

  return getRenderedFontReport(selector);
});

ipcMain.handle('lyric-proxy-fetch', async (event, url, init) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    throw new Error('Untrusted renderer attempted to fetch lyric proxy data.');
  }

  if (typeof url !== 'string' || !url) {
    throw new Error('Missing lyric proxy url.');
  }

  return proxyLyricRequest(url, init);
});

// Integrate AI logic locally into Electron
ipcMain.handle('generate-theme', firstParty('generate-theme', async (event, lyricsText, options = {}) => {
  try {
    const { isPureMusic = false, songTitle } = options;
    const provider = store.get('AI_PROVIDER') || 'gemini';
    const useSystemProxy = store.get('USE_SYSTEM_PROXY_FOR_AI') || false;
    const customFetch = (url, options) => fetchWithOptionalSystemProxy(url, options, useSystemProxy);
    const snippet = lyricsText.slice(0, 2000);

    let dualTheme = null;

    if (provider === 'openai') {
      const systemPrompt = buildThemeSystemPrompt(true);
      const sourcePrompt = buildThemeSourcePrompt(snippet, isPureMusic, songTitle);
      const content = await runAiJsonCompletion({
        store: aiCredentials.settingsView,
        task: 'theme',
        systemPrompt,
        sourcePrompt,
        schema: THEME_JSON_SCHEMA,
        schemaName: THEME_JSON_SCHEMA_NAME,
        customFetch,
        answerTokens: THEME_MAX_OUTPUT_TOKENS,
      });

      let jsonStr = content.trim();
      if (jsonStr.startsWith('```')) {
        jsonStr = jsonStr.replace(/^```(json)?\n/, '').replace(/\n```$/, '');
      }
      dualTheme = sanitizeGeneratedDualTheme(JSON.parse(jsonStr));

      const providerLabel = await aiProviderLabel(aiCredentials.settingsView);
      dualTheme.light.provider = providerLabel;
      dualTheme.dark.provider = providerLabel;

    } else {
      const systemPrompt = buildThemeSystemPrompt(true);
      const sourcePrompt = buildThemeSourcePrompt(snippet, isPureMusic, songTitle);
      // The key is read through the credential store's view (decrypted in the main process only);
      // runGeminiThemeCompletion throws when it is not configured.
      dualTheme = sanitizeGeneratedDualTheme(await runGeminiThemeCompletion({
        store: aiCredentials.settingsView,
        systemPrompt,
        sourcePrompt,
        responseSchema: getGeminiResponseSchema(),
        answerTokens: THEME_MAX_OUTPUT_TOKENS,
        customFetch
      }));

      dualTheme.light.provider = 'Google Gemini (Local)';
      dualTheme.dark.provider = 'Google Gemini (Local)';
    }

    dualTheme.light.fontStyle = 'sans';
    dualTheme.light.animationIntensity = 'normal';
    dualTheme.dark.fontStyle = 'sans';
    dualTheme.dark.animationIntensity = 'normal';
    return dualTheme;
  } catch (e) {
    console.error(e);
    throw new Error(e instanceof Error ? e.message : String(e));
  }
}));

registerAiModelDiscovery({ ipcMain, aiCredentials, store, isTrustedMainWindowContents, fetchWithOptionalSystemProxy });

// "Test connection" button in AI settings: sends "hello" using the values currently in the form
// (not the saved ones, nothing is persisted) over the same fetch/proxy path as real AI requests.
// Never throws: a failed connection is returned as a displayable result, and the key is not echoed.
ipcMain.handle('ai-test-connection', async (event, payload) => {
  if (!isTrustedMainWindowContents(event.sender)) {
    return { ok: false, durationMs: 0, errorKind: 'invalid', error: 'Untrusted caller.' };
  }
  try {
    const useSystemProxy = payload && typeof payload === 'object' && typeof payload.useSystemProxy === 'boolean'
      ? payload.useSystemProxy
      : (store.get('USE_SYSTEM_PROXY_FOR_AI') || false);
    const customFetch = (url, options) => fetchWithOptionalSystemProxy(url, options, useSystemProxy);
    // An empty key field means "use the saved key": the renderer never receives it to send back.
    let testPayload = payload;
    if (payload && typeof payload === 'object'
      && (payload.apiKey === undefined || payload.apiKey === null || typeof payload.apiKey === 'string')) {
      const resolved = aiCredentials.resolveTestApiKey(payload.provider, payload.apiKey, payload.apiUrl);
      if (resolved.error) {
        return { ok: false, durationMs: 0, errorKind: 'config', error: resolved.error };
      }
      testPayload = { ...payload, apiKey: resolved.apiKey };
    }
    return await runAiConnectionTest(testPayload, { customFetch });
  } catch (e) {
    console.error('[ai-test] failed:', e instanceof Error ? e.message : String(e));
    return { ok: false, durationMs: 0, errorKind: 'network', error: 'Connection test failed unexpectedly.' };
  }
});

// Word-segments the current song's lyric lines with whichever model the user configured. Shares
// its prompt with the web handlers and with the client's copy-to-a-model-site path through
// shared/lyricSegmentationPrompt.cjs, so all four routes ask for exactly the same thing.
ipcMain.handle('segment-lyrics', firstParty('segment-lyrics', async (event, lines) => {
  // Held outside the try so the failure path can print what the model actually said. Without it a
  // rejected response gives the user a stack trace and nothing to act on.
  let rawResponse = null;
  try {
    const sourceLines = Array.isArray(lines) ? lines.map((line) => String(line == null ? '' : line)) : [];
    if (sourceLines.length === 0) {
      throw new Error('No lyric lines to segment');
    }

    const useSystemProxy = store.get('USE_SYSTEM_PROXY_FOR_AI') || false;
    const customFetch = (url, options) => fetchWithOptionalSystemProxy(url, options, useSystemProxy);
    console.log(`[segment-lyrics] segmenting ${sourceLines.length} lines`
      + ` via ${store.get('AI_PROVIDER') || 'gemini'}${useSystemProxy ? ' (system proxy)' : ''}`);

    rawResponse = await runAiJsonCompletion({
      store: aiCredentials.settingsView,
      // Splitting text at word boundaries has nothing to reason about, and a reasoning model left
      // to its own devices spends the whole budget thinking and returns nothing. The segmentation
      // task is what tells each provider's adapter to switch reasoning off (on Gemini, the zero
      // thinking budget of SEGMENTATION_GEMINI_GENERATION_CONFIG).
      task: 'segmentation',
      systemPrompt: buildSegmentationSystemPrompt(),
      sourcePrompt: buildSegmentationSourcePrompt(sourceLines),
      schema: SEGMENTATION_JSON_SCHEMA,
      schemaName: SEGMENTATION_SCHEMA_NAME,
      // Gemini takes its own dialect; see the generation config's comment for the measurements.
      // Sending neither the schema nor the zero thinking budget is what made this take 40s.
      geminiSchema: SEGMENTATION_GEMINI_SCHEMA,
      customFetch,
      answerTokens: SEGMENTATION_MAX_OUTPUT_TOKENS,
    });

    const { boundaries, rejections } = parseSegmentationResponse(rawResponse, sourceLines);
    if (rejections.length > 0) {
      // Not fatal: those lines keep the default split. Logged because a model that mangles many
      // lines is worth noticing, and the renderer only sees a count.
      console.warn(`[segment-lyrics] ${rejections.length}/${sourceLines.length} lines rejected;`
        + ` first: ${rejections[0]}`);
    }
    return boundaries;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[segment-lyrics] failed:', message);
    if (rawResponse) {
      console.error('[segment-lyrics] raw model response:', String(rawResponse).slice(0, 4000));
    }
    throw new Error(message);
  }
}));
