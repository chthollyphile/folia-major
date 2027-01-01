import React from 'react';
import ReactDOM from 'react-dom/client';
import './i18n/config';
import './index.css';
import App from './App';
import AppSplashGate from './components/AppSplashGate';
import RemoteControlApp from './components/remote/RemoteControlApp';
import ObsBrowserSourceApp from './components/obs/ObsBrowserSourceApp';
import ObsNowPlayingSourceApp from './components/obs/ObsNowPlayingSourceApp';
import ObsPlayerCapSourceApp from './components/obs/ObsPlayerCapSourceApp';
import { initializeLocalCoverRuntime } from './services/localCoverRuntime';
import { installFoliumHomePageDismissal } from './components/app/home/foliumHomePageDismissal';
import { installLibrarySuiteChromeCommands } from './library/app/installLibrarySuiteChromeCommands';
import { installProviderSearchCommands } from './components/command-palette/providerSearchCommandsInstaller';
import { installSourceSwitchCommands } from './components/command-palette/sourceSwitchCommandsInstaller';
import { installSongNoteTagCommands } from './components/command-palette/songNoteTagCommandsInstaller';
import { isModsBridgeAvailable } from './mods/ipc';
import { FOLIUM_SHARED_LIMITS } from './mods/folium/shared';
import { registerWebSources } from './services/onlineMusic/web';
import { startExternalWebSources } from './services/onlineMusic/web/externalWebSources';
import { noteFoliumFirstScreenMounted, startFoliumForMainWindow } from './mods/runtime/mainWindowStart';
import { installLyricFallbackPolicy } from './services/lyricFallback/policy';
import { registerLyricFallbackPlatforms } from './services/lyricFallback/register';
import { installNativeDragGuard } from './utils/nativeDragGuard';
import { prewarmSavedVisualizer, prewarmVisualizersWhenIdle } from './components/visualizer/prewarmVisualizers';
import { bootNavidromeServerPreset } from './services/navidromeServerPreset';
import { isNavidromeEnabled } from './services/navidromeService';
import { setNavidromeEnabledState } from './stores/useLibraryStore';
import { installUiZoom } from './services/uiZoomRuntime';
import { isMainAppSurface, isObsBrowserSourceSurface, isPerfCheckSurface, isRemoteControlSurface, obsSourceKind } from './utils/appSurface';
// 副作用 import：store 在模块加载时就把 `<html data-reduce-motion>` 写好并保持同步。放在 bootstrap
// 而不是 App 里，是因为下面按 URL 挂的根不止 App —— 远程控制窗口的进度辉光也读这个属性。
import './stores/useMotionSettingsStore';

// src/bootstrap.tsx
// Mounts the React app after index.tsx installs runtime-level browser shims.

// A mod visualizer or background saved to localStorage can only survive a
// restart if its registry entry exists before the settings store validates the
// stored mode. The store initializes eagerly through the static import graph,
// so the mode it read may already have fallen back to a builtin; after mod
// clients register their entries we restore the saved selections
// (src/mods/runtime/missingEntries.ts, which also re-runs on every mod reload).
//
// So the first screen waits for the mods' clients, but not for long: all of
// them together get FIRST_SCREEN_MOD_WAIT_MS. A mod that is not up by then
// keeps starting behind the first screen, and its saved style or background
// comes back when it is (src/mods/runtime/mainWindowStart.ts). Only this window
// applies the cap: the export window waits for its mods in full. The number is
// the standard class's in foliumShared.json (limits.standard.start.firstScreenMs).
const FIRST_SCREEN_MOD_WAIT_MS = FOLIUM_SHARED_LIMITS.standard.start.firstScreenMs;

// #394: with a selection on the page, native drag-and-drop would hijack slider gestures. Installed
// here, for every surface this bundle mounts, rather than inside App so the remote-control and OBS
// roots are covered too and App.tsx does not grow. See utils/nativeDragGuard.ts.
installNativeDragGuard();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
// The performance check's window, loaded only there.
const PerfCheckApp = React.lazy(() => import('./components/perfCheck/PerfCheckApp'));
const isObsBrowserSource = isObsBrowserSourceSurface;
// obsSource=now-playing / playercap: static OBS overlay that connects directly to NowPlaying / PlayerCap in the browser (no Electron SSE relay).
const isNowPlayingObsSource = isObsBrowserSource && obsSourceKind === 'now-playing';
const isPlayerCapObsSource = isObsBrowserSource && obsSourceKind === 'playercap';
const isRemoteControl = isRemoteControlSurface;
// Mod clients belong to the main app window only. The remote-control window
// also has the Electron bridge, but mod state pushes only reach the main
// window, so a client activated there would never be torn down.
const isMainApp = isMainAppSurface;

// Its effect runs after the effects of everything inside it in the same commit, so by then every
// mod `mount` of the first screen has returned: the moment the mods' start counts as over.
const FirstScreenMounted: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    React.useEffect(() => {
        noteFoliumFirstScreenMounted();
        prewarmVisualizersWhenIdle();
    }, []);
    return <>{children}</>;
};

const renderApp = () => root.render(
    <React.StrictMode>
      <AppSplashGate>
        {isNowPlayingObsSource
          ? <ObsNowPlayingSourceApp />
          : isPlayerCapObsSource
            ? <ObsPlayerCapSourceApp />
            : isObsBrowserSource
              ? <ObsBrowserSourceApp />
              : isRemoteControl
                ? <RemoteControlApp />
                : isPerfCheckSurface
                  ? <React.Suspense fallback={null}><PerfCheckApp /></React.Suspense>
                  : <FirstScreenMounted><App /></FirstScreenMounted>}
      </AppSplashGate>
    </React.StrictMode>
  );

// Library suites declare their chrome actions in their manifests; the palette cannot import the
// registry, so the commands are put into its list here, before anything renders (main window only,
// like the mod commands below). A clashing execute shortcut throws here, at startup.
if (isMainApp) installLibrarySuiteChromeCommands();
// The web build has no mod runtime: its three platforms are registered here, in every window, before
// anything renders (Folium 2.0 plan §8, services/onlineMusic/web/). The desktop gets them from their source mods.
if (!isModsBridgeAvailable()) registerWebSources();
// Then the external web sources the deployer configured (services/onlineMusic/web/externalWebSources.ts): they
// register once their modules arrive, and the first screen waits for them as long as the desktop's waits for its
// source mods.
const externalWebSourcesUp = isModsBridgeAvailable()
    ? Promise.resolve()
    : startExternalWebSources(FOLIUM_SHARED_LIMITS.source.start.firstScreenMs);
// The anonymous lyric fallback's policy (services/lyricFallback/policy.ts): main window only, the one with source states.
if (isMainApp) installLyricFallbackPolicy();
// Then the platforms it may stand in for that this build carries (services/lyricFallback/register.ts), asked only through it.
if (isMainApp) registerLyricFallbackPlatforms();
// One search command per registered online source (no default platform), put in again when the sources change.
if (isMainApp) installProviderSearchCommands();
// One command per state each source can be switched to (Settings → Sources), following the main process's states.
if (isMainApp) installSourceSwitchCommands();
// One #tag command per song-note tag (opens the scratchpad's Moments sheet at that tag), following the tags.
if (isMainApp) installSongNoteTagCommands();

// 界面缩放（#1264）在首屏渲染前套上，免得先按 100% 排一遍版再缩。只缩主窗口。
if (isMainApp) installUiZoom();

// 保存的歌词样式可以趁首屏加载遮罩还在时先准备（雾笺在后台编着色器，见 visualizer/prewarmVisualizers.ts）。
// 不等它，和下面的 mod 加载一起跑；别的启动慢的样式等首屏出来、页面空闲时再准备（FirstScreenMounted）。
if (isMainApp) prewarmSavedVisualizer();

const bootFolium = async () => {
    if (!isMainApp) return;
    // 显式打开集合时关掉开着的模组首页页面；与 Home 挂没挂着无关，所以在这里装（见 foliumHomePageDismissal）。
    installFoliumHomePageDismissal();
    await startFoliumForMainWindow({ firstScreenWaitMs: FIRST_SCREEN_MOD_WAIT_MS });
};

// Docker 预置的 Navidrome 凭据要在渲染前落进 localStorage（原因见 services/navidromeServerPreset.ts）。
// 和 mod 加载并行跑，自带超时，失败只是这次不套用。
const bootNavidrome = async () => {
    if (!isMainApp) return;
    const result = await bootNavidromeServerPreset();
    // useLibraryStore 在模块加载时就读过开关，这里补一次同步。
    if (result === 'applied') setNavidromeEnabledState(isNavidromeEnabled());
};

// allSettled：mod 加载失败也要等预置写完再渲染，失败原因单独打出来，不吞掉。
void Promise.allSettled([bootFolium(), bootNavidrome(), externalWebSourcesUp])
    .then(([folium, navidrome]) => {
        if (folium.status === 'rejected') console.error('[Bootstrap] Folium boot failed:', folium.reason);
        if (navidrome.status === 'rejected') console.warn('[Navidrome] Server preset boot failed:', navidrome.reason);
    })
    .finally(() => {
        // Not in the performance check's window: the cover migration it may start writes through a
        // first-party channel (the main window runs it).
        if (!isPerfCheckSurface) initializeLocalCoverRuntime();
        renderApp();
    });
