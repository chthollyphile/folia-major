// dev/dedicatus/storageKeys.mjs
// D507 的登记表：主进程 electron-store 的键（main:）和平台会话的键（provider:）。
// 渲染进程的键（web:，localStorage 等）登记在 src/services/settingsTransfer/settingDestinations.ts，在那里同时写明去向
// （进全部设置文件、进外观配置码，或留在本机）；D507 的检查把两处合起来读。
// 已经发布的键不改名、不删：改名不会让任何东西失败，只是用户的设置或登录静默丢了（AGENTS.md“存下来的数据”；#1041）。
// 新加的键追加进来；确实要废弃一个键（并做了迁移），从这里删掉并在提交里写明迁移。
// 读法在 dev/dedicatus/storageKeys/scanStorageKeys.mjs，检查在 test/unit/dedicatus/contracts/storageKeys.test.ts。
// 初始名单是 2026-11-08 的现状（297 个），同日补上渲染进程经 saveSettings 写进主进程的 12 个（扫描原先认不出）。

export const STORAGE_KEYS = [
    'main:AI_PROVIDER',
    'main:AI_PROVIDER_PRESET',
    'main:APP_LOCALE',
    'main:BACKGROUND_THROTTLING',
    'main:BODIAN_DEVICE_ID',
    'main:BODIAN_SESSION_V2',
    'main:CACHE_DIRECTORY',
    'main:CLOSE_TO_TRAY',
    'main:DISCORD_RICH_PRESENCE_ENABLED',
    'main:ENABLE_AUTO_UPDATE',
    'main:ENABLE_UPDATE_CHECK',
    'main:GEMINI_API_KEY',
    'main:GEMINI_API_MODEL',
    'main:GPU_PREFERENCE',
    'main:HIDE_TASKBAR_ICON',
    'main:KUGOU_API_SESSION_V1',
    'main:KUGOU_API_SESSION_V2',
    'main:LAST_SEEN_UPDATE_VERSION',
    'main:MAIN_WINDOW_ALWAYS_ON_TOP',
    'main:MINIMIZE_TO_TRAY',
    'main:MODELS_DIRECTORY',
    'main:MOD_COMMUNITY_ENABLED',
    'main:MOD_SYSTEM_ENABLED',
    // Windows「由 Folia 自己登记系统媒体控制」（#1506），启动前读（electron/systemMediaControls/nativeSmtcSetting.cjs）。
    'main:NATIVE_SMTC',
    'main:OBS_BROWSER_SOURCE_ENABLED',
    'main:OBS_BROWSER_SOURCE_PORT',
    'main:OBS_BROWSER_SOURCE_TOKEN',
    'main:OPENAI_API_KEY',
    'main:OPENAI_API_KEY_ENDPOINT',
    'main:OPENAI_API_MODEL',
    'main:OPENAI_API_STREAM',
    'main:OPENAI_API_TEMPERATURE',
    'main:OPENAI_API_URL',
    'main:PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK',
    // 汽水的两个键：内置汽水音源已移除（2026-12），宿主只剩 electron/qishuiRetiredNotice.cjs 查它在不在、用户没选存档版时删掉；
    // 模组市场里官方签名的存档版接管后经 api.legacy.store 照旧读写（受信表 builtinSources.cjs 的 retired 行）。
    'main:QISHUI_DEVICE_ID',
    'main:QISHUI_RETIRED_NOTICE_SHOWN',
    'main:QISHUI_SESSION_V1',
    'main:QQ_API_AUTH_SESSION_V1',
    'main:REMOTE_CONTROL_ALWAYS_ON_TOP',
    'main:REMOTE_CONTROL_CLICK_THROUGH',
    'main:REMOTE_CONTROL_EXPAND_COVER',
    'main:REMOTE_CONTROL_HIDE_TITLEBAR',
    'main:REMOTE_CONTROL_SKIP_TASKBAR',
    'main:REMOTE_CONTROL_TEXT_SHADE',
    'main:REMOTE_CONTROL_WINDOW_POSITION',
    'main:SPOTIFY_DEVICE_ID',
    'main:SPOTIFY_PLAYBACK_V1',
    'main:SPOTIFY_SESSION_V1',
    'main:SPOTIFY_SOLOIST_V1',
    'main:STAGE_MODE_SOURCE',
    'main:TRANSPARENT_PLAYER_BACKGROUND',
    'main:UPDATE_CHANNEL',
    'main:USE_NATIVE_MAC_TRAFFIC_LIGHTS',
    'main:USE_SYSTEM_PROXY_FOR_AI',
    'main:VOICE_INPUT_PAUSE_ENABLED',
    'main:WINDOW_BOUNDS',
    'main:WINDOW_IS_MAXIMIZED',
    'main:YTM_SESSION_V1',
    'main:YTM_WEB_SESSION_V1',
    'main:enable_player_page_native_blur',
    'main:fnmusic-config',
    'main:fnmusic-device-id',
    'main:video_export_ffmpeg_path',
    'main:wallpaper_display',
    'main:wallpaper_entry_confirmed',
    'main:wallpaper_forward_mouse',
    'main:wallpaper_mac_accessibility_asked',
    'main:wallpaper_mac_autohide_dock',
    'main:wallpaper_mode',
    'main:wallpaper_windows_attach_mode',
    'main:wallpaper_windows_failure_count',
    'main:wallpaper_wrapped_crash_count',
    'main:wallpaper_zguard',
    'provider:kugou:cookie',
    'provider:kugou:dfid',
    'provider:kugou:token',
    'provider:kugou:userid',
    // 网易云的两个页面存储键（online_provider:netease:cookie、anonymous_cookie）：内置网易云已移除（2026-12），受信表里那一行是
    // external，接管它的外部音源模组经页面存储照旧读写，存储本身不变；仓库里不再有写它们的代码，所以从这里拿掉。
    'provider:qq:cookie',
    // Folium 2.0 S2（2026-11-14）：各音源的状态（启用 / 只用于匹配 / 停用）和合规预案里被接管的短 id 归谁，都在主进程的 mod-system store 里。
    'main:mods.sourceStates',
    'main:mods.sourceClaims',
    // 音源模组用过的自己的分区（persist:folium.<模组 id>.<名>），给“清除数据”用（Electron 列不出分区）。
    'main:mods.sourcePartitions',
    // 确认过覆盖副本的内置模组（内置 id → 覆盖它的模组 id）：建窗口前不先起它，免得起来又被换掉。
    'main:mods.overriddenBuiltins',
    // Folium 2.0 S8（2026-11-20）：全新 profile 欠开箱引导的「你用哪些平台听歌」一页（'pending'），答过记 'done'；升级来的 profile 没有这条。
    'main:mods.sourcesOnboarding',
];
