// src/services/settingsTransfer/settingDestinations.ts
// 渲染进程每个存下来的设置键要去哪儿，一个键登记一处（D507、D511 和全部设置的导入导出都读这张表）。
//
// 一个键只有三种去向：
//   bundle(分组, 类型)  进「全部设置」文件（settingsBundle.ts）：导出时写进它的分组，导入时按类型核对再写回。
//   config(字段)        进外观配置码（utils/appearanceCodec.ts，也是 web 版 OBS 快速导入读的短码），由
//                       visualConfigTransfer.ts 导入导出；全部设置文件把整份配置码带上，这个键不再单独带。
//   local(原因)         留在这台机器：本机设备与路径、凭据和账户、运行态、引导与一次性确认、使用记录。
//
// 新加一个持久化的键，在这里加一行，不用再登记别处：
// - D507（test/unit/dedicatus/contracts/storageKeys.test.ts）：渲染进程写的键必须在这张表里；表里的键必须还在用
//   （已经发布的键不改名、不删，确要废弃，做好迁移再删这一行）。主进程和音源会话的键仍登记在
//   dev/dedicatus/storageKeys.mjs。
// - D511（test/unit/dedicatus/contracts/appearanceConfig.test.ts）：外观类 store 的键要么 config(字段)，要么写明
//   不进配置码的原因（bundle 的 notInConfig，或 local 的原因）。配置码也用于 web 版 OBS 链接，只加 OBS 页面看得到
//   的设置（用户 2026-11-08 定）；新的「不进」必须是用户明确的决定（skill settings-feature-integration），并在 store
//   里写 @note。config 的字段必须是 compressConfig 编码的字段。
//   外观类 store 是 visualConfigTransfer.ts 导入的 store，加上 visualizerSettingsPersistence.ts；新的外观 store 要接进
//   visualConfigTransfer。外观 store 的键写成 local(原因) 时，那个原因同时就是不进配置码的原因，同样要是用户的决定。
//   D511 也反过来查：带 notInConfig 的键和 config 键必须还在外观 store 里（不在外观 store 的几个 config 键单独列明）。
//   初始名单是 2026-11-08 的现状：按名字对上配置码字段的记成 config，对不上的复核后写明去向；同日用户定配置码也用于
//   web 版 OBS 链接，只加 OBS 页面看得到的，OBS 页面看不到的 37 个记成不进（各 store 头部有 @note）；看得到的三个渲染
//   设置里，用户只加了歌词画布的分辨率与抗锯齿（lyricRenderQuality），帧率上限和辉光模糊量化不进。
// - test/unit/settingsTransfer/settingsCatalogCoverage.test.ts：store 里读写的键和 D507 扫到的渲染进程键都在表里。
//
// 一个键只走一条路：配置码带的键不再进全部设置的分组，两份文件按任意顺序导入结果都一样。
//
// Credentials are not a judgement call here: no token, cookie, API key or endpoint is stored under
// a key in src/stores. Most live in the main process and in the mods' secret store, which the bundle
// never reads; the few renderer keys that hold one (older sign-in cookies, the Navidrome and sync
// configs) are local() below. The rest of local() is about device-local values, session state and
// one-time confirmations, not about secrets.
//
// 各歌词样式和背景自己的 tuning 键（*_tuning）经配置码的 visualizerTunings 整体导入导出，不在这张表里（D501 的
// storeContract 快照管它们的名字）。

/** The group a setting is shown under when a bundle is read, and picked by when one is taken. */
export type SettingsGroupId =
    | 'appearance'
    | 'player'
    | 'home'
    | 'lyrics'
    | 'playback'
    | 'interaction'
    | 'general'
    | 'integration'
    | 'storage'
    | 'desktop'
    | 'graphics'
    | 'mods';

/** The groups in the order the export dialog lists them. */
export const SETTINGS_GROUPS: SettingsGroupId[] = [
    'appearance',
    'player',
    'home',
    'lyrics',
    'playback',
    'interaction',
    'general',
    'integration',
    'storage',
    'desktop',
    'graphics',
    'mods',
];

/** How the stored string is read back, so a hand-edited bundle cannot write a value the stores cannot read. */
export type SettingsValueType = 'boolean' | 'number' | 'json' | 'string';

export type SettingDestination =
    | {
        to: 'bundle';
        group: SettingsGroupId;
        type: SettingsValueType;
        /** For a key whose meaning needs a word: what it holds. */
        note?: string;
        /** For a key of an appearance store (D511): why the config code does not carry it. */
        notInConfig?: string;
    }
    | {
        to: 'config';
        /** The config code's field that carries it (compressConfig encodes it, the import reads it). */
        field: string;
    }
    | {
        to: 'local';
        /** Why it stays on the machine it was written on. Shown nowhere; read by whoever revisits this. */
        why: string;
    };

const bundle = (
    group: SettingsGroupId,
    type: SettingsValueType,
    more: { note?: string; notInConfig?: string } = {},
): SettingDestination => ({ to: 'bundle', group, type, ...more });
const config = (field: string): SettingDestination => ({ to: 'config', field });
const local = (why: string): SettingDestination => ({ to: 'local', why });

// D511 的「不进配置码」原因，几条共用的写成常量。
const OBS_RULE = '（用户 2026-11-08 定：配置码也用于 web 版 OBS 链接，只加 OBS 页面看得到的）';
const PLAYER_CHROME_NOT_ON_OBS = `播放页控件，OBS 页面不显示（isPlayerChromeHidden）${OBS_RULE}`;
const LATTICE_NOT_ON_OBS = `队列拼贴墙（Lattice）的设置，OBS 页面没有这面墙${OBS_RULE}`;
const TITLEBAR_NOT_ON_OBS = `主窗口标题栏，OBS 页面没有${OBS_RULE}`;
const INTEGRATION_SETTING_NOT_OBS_LOOK = `本机集成的设置，不是 OBS 页面的样子${OBS_RULE}`;
const INTEGRATION_SWITCH_NOT_OBS_LOOK = `本机集成的开关，不是 OBS 页面的样子${OBS_RULE}`;
const CURSOR_NOT_ON_OBS = `鼠标指针，OBS 页面没有${OBS_RULE}`;
const SCRATCHPAD_HANDLE_NOT_ON_OBS = `速记簿把手，OBS 页面没有${OBS_RULE}`;
const LIBRARY_WALL_LOOK_KEPT_OUT = '用户决定不进（2026-10-06，useLibraryWallLookStore.ts 的 @note）';

export const SETTING_DESTINATIONS: Readonly<Record<string, SettingDestination>> = {
    // ─── 进全部设置文件 ───
    // 外观
    'disable_home_dynamic_background': bundle('appearance', 'boolean', { notInConfig: `首页动态背景，OBS 页面没有首页${OBS_RULE}` }),
    'player_chrome_hidden': bundle('appearance', 'boolean'),
    'default_theme_daylight': bundle('appearance', 'boolean', { notInConfig: `明暗模式，OBS 链接另有参数（isDaylight）${OBS_RULE}` }),
    // The theme the listener last picked by hand, kept apart from the one following the system.
    'custom_theme_preferred': bundle('appearance', 'boolean'),
    // The lyric animation intensity (calm / normal / chaotic). Stored by services/themePreferences.ts
    // rather than a store; the visual config's theme object names it but its import does not apply it.
    'theme_animation_intensity': bundle('appearance', 'string', { note: "'calm', 'normal' or 'chaotic'" }),
    // The 3D scene and its room sound. Deliberately not in the visual config code either (the web
    // OBS page has no scene), so the wider bundle is their only way across.
    'scene_id': bundle('appearance', 'string'),
    'scene_options': bundle('appearance', 'json', { note: 'per-scene options; the scene ids name scenes this build must also have' }),
    'scene_room_sound': bundle('appearance', 'boolean'),
    'scene_room_output': bundle('appearance', 'string', { note: "where the room sound is played: 'headphones' or 'speakers'" }),

    // 播放页
    'auto_hide_player_chrome': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'player_chrome_visibility_mode': bundle('player', 'string', { note: "'auto-hide', 'always-visible' or 'always-hidden'" }),
    'player_bottom_bar_offset': bundle('player', 'number', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'player_control_slot_primary': bundle('player', 'string', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'player_control_slot_secondary': bundle('player', 'string', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'player_capsule_island': bundle('player', 'json', { note: 'the capsule island\u2019s buttons, in order, as an array', notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'playercap_host': bundle('player', 'string', { notInConfig: `本机集成的地址，不是 OBS 页面的样子${OBS_RULE}` }),
    'playercap_player': bundle('player', 'string', { notInConfig: INTEGRATION_SETTING_NOT_OBS_LOOK }),
    'playercap_time_basis': bundle('player', 'string', { notInConfig: INTEGRATION_SETTING_NOT_OBS_LOOK }),
    'video_layer_enabled': bundle('player', 'boolean'),
    'video_layer_fit': bundle('player', 'string'),
    'video_layer_opacity': bundle('player', 'number'),
    'video_layer_url': bundle('player', 'string'),
    // The player page's own chrome. None of it is in the visual config code: the web OBS page draws
    // no player chrome, so the shortcode has no field for these and the wider bundle is their only
    // way across (2026-11-08 decision; notInConfig says why, key by key).
    'always_show_main_window_titlebar': bundle('player', 'boolean', { notInConfig: TITLEBAR_NOT_ON_OBS }),
    'always_show_player_back_button': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'always_show_track_switch_buttons': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'auto_hide_cursor_with_player_chrome': bundle('player', 'boolean', { notInConfig: CURSOR_NOT_ON_OBS }),
    'enable_player_page_native_blur': bundle('player', 'boolean', { note: 'also written to the main process on desktop, which needs the same value on the other machine', notInConfig: `主窗口的系统材质，OBS 页面不用${OBS_RULE}` }),
    'hide_cursor_when_idle': bundle('player', 'boolean', { notInConfig: CURSOR_NOT_ON_OBS }),
    'hide_fullscreen_button': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'hide_player_progress_bar': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'hide_player_right_panel_button': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'progress_bar_chorus_marker': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'show_open_panel_close_button': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'transparent_player_background': bundle('player', 'boolean', { notInConfig: `主窗口透明，OBS 链接另有 transparent 参数${OBS_RULE}` }),
    'use_native_mac_fullscreen_button': bundle('player', 'boolean', { notInConfig: PLAYER_CHROME_NOT_ON_OBS }),
    'use_native_mac_traffic_lights': bundle('player', 'boolean', { notInConfig: TITLEBAR_NOT_ON_OBS }),
    'window_titlebar_side': bundle('player', 'string', { note: "which side the window controls sit on: 'left' or 'right'", notInConfig: TITLEBAR_NOT_ON_OBS }),
    // The stage and the now playing card's switches.
    'enable_now_playing_stage': bundle('player', 'boolean', { notInConfig: INTEGRATION_SWITCH_NOT_OBS_LOOK }),
    'enable_playercap_stage': bundle('player', 'boolean', { notInConfig: INTEGRATION_SWITCH_NOT_OBS_LOOK }),
    'playercap_sticky': bundle('player', 'boolean', { notInConfig: INTEGRATION_SETTING_NOT_OBS_LOOK }),
    'obs_keep_main_window_animation': bundle('player', 'boolean', { notInConfig: `主窗口在 OBS 模式下的行为，不是 OBS 页面的样子${OBS_RULE}` }),

    // 主页与歌单
    'home_layout_style': bundle('home', 'string'),
    'grid3d_card_style': bundle('home', 'string'),
    'show_home_tab_albums': bundle('home', 'boolean'),
    'show_home_tab_explore': bundle('home', 'boolean'),
    'show_home_tab_folia': bundle('home', 'boolean'),
    'show_home_tab_local': bundle('home', 'boolean'),
    'show_home_tab_playlist': bundle('home', 'boolean'),
    'show_home_tab_radio': bundle('home', 'boolean'),
    'gridview_full_bleed_cover': bundle('home', 'boolean'),
    'gridview_min_card_opacity': bundle('home', 'number'),
    'gridview_min_card_scale': bundle('home', 'number'),
    'gridview_square_cards': bundle('home', 'boolean'),
    // Bravais 墙面。look 与 windowsPerBlock 是用户明确决定不进外观配置码的例外
    // （见 skills/settings-feature-integration/SKILL.md），但它们仍是可移植的显示偏好，
    // 在这个更宽的全量导出里跟着走。
    'library_wall_look': bundle('home', 'string', { notInConfig: LIBRARY_WALL_LOOK_KEPT_OUT }),
    'library_wall_windows_per_block': bundle('home', 'number', { notInConfig: LIBRARY_WALL_LOOK_KEPT_OUT }),
    'library_wall_home_finite': bundle('home', 'boolean', { notInConfig: '资料库首页墙只用有限拼贴，OBS 页面没有这面墙（按用户 2026-11-08 的决定：配置码也用于 web 版 OBS 链接，只加 OBS 页面看得到的）' }),
    'lattice_auto_focus_on_song_change': bundle('home', 'boolean', { notInConfig: LATTICE_NOT_ON_OBS }),
    'lattice_lights_on': bundle('home', 'boolean', { notInConfig: LATTICE_NOT_ON_OBS }),
    'lattice_vignette': bundle('home', 'boolean', { notInConfig: LATTICE_NOT_ON_OBS }),
    'lattice_poster_tint_enabled': bundle('home', 'boolean', { notInConfig: LATTICE_NOT_ON_OBS }),
    'lattice_poster_tint_use_custom_color': bundle('home', 'boolean', { notInConfig: LATTICE_NOT_ON_OBS }),
    'lattice_poster_tint_color': bundle('home', 'string', { notInConfig: LATTICE_NOT_ON_OBS }),
    'lattice_poster_tint_intensity': bundle('home', 'number', { notInConfig: LATTICE_NOT_ON_OBS }),
    // Which library UI suite the collection pages are drawn with. A UI preference, which is why it
    // stays out of the visual config code (see skills/settings-feature-integration/SKILL.md), but
    // it is exactly the kind of choice a person wants on their other machine.
    'library_suite': bundle('home', 'string'),
    // Which kind of daily recommendations the daily page opens on.
    'folia.dailyRecommendations.mode': bundle('home', 'string'),
    // How the local library's track list is ordered.
    'local_track_sort_field': bundle('home', 'string'),
    'local_track_sort_direction': bundle('home', 'string'),
    // The scratchpad's handle is a panel control, not the notes themselves (those are the user's
    // own text and stay on the machine: local below).
    'scratchpad_show_handle': bundle('home', 'boolean', { notInConfig: SCRATCHPAD_HANDLE_NOT_ON_OBS }),
    'scratchpad_handle_position': bundle('home', 'number', { note: '0 to 1 down the left edge; a percentage, stored as its decimal', notInConfig: SCRATCHPAD_HANDLE_NOT_ON_OBS }),
    'remember_home_card_position': bundle('home', 'boolean'),
    // The lattice wall's shape and its radio card's question tiles: options of the queue collage,
    // which the web OBS page does not draw, so they are not in the visual config code either.
    'lattice_wall_form': bundle('home', 'string', { notInConfig: `队列拼贴墙（Lattice）用海报墙还是电台墙，OBS 页面没有这面墙${OBS_RULE}` }),
    'lattice_radio_hide_upcoming': bundle('home', 'boolean', { notInConfig: `队列拼贴墙（Lattice）电台墙的问号卡，OBS 页面没有这面墙${OBS_RULE}` }),
    'library_wall_collection_tilt': bundle('home', 'boolean', { notInConfig: `资料库墙集合页的倾斜，OBS 页面没有这面墙${OBS_RULE}` }),
    'library_wall_home_wide_seam': bundle('home', 'boolean', { notInConfig: `资料库首页宽信息条（书背 + 目录页），OBS 页面没有这面墙${OBS_RULE}` }),

    // 歌词
    'local_lyric_format_order': bundle('lyrics', 'json'),
    'local_lyrics_priority': bundle('lyrics', 'string'),
    'preferred_alternative_lyric_source': bundle('lyrics', 'string'),
    // 匿名歌词与信息保底的总开关（stores/useLyricFallbackSettingsStore.ts）：功能类，不进配置码。
    'lyric_fallback_enabled': bundle('lyrics', 'boolean'),
    // 上传的字体文件不跟着走，只有系统字体族名可以移植。
    'lyrics_filter_enabled': bundle('lyrics', 'boolean'),
    'lyrics_filter_pattern': bundle('lyrics', 'string'),
    'lyrics_filter_rules': bundle('lyrics', 'json'),
    'lyrics_staff_absorb_mode': bundle('lyrics', 'string'),
    'lyrics_staff_min_dwell': bundle('lyrics', 'number'),
    'lyrics_staff_pattern': bundle('lyrics', 'string'),
    'lyrics_staff_policy': bundle('lyrics', 'string'),
    'auto_use_best_lyric': bundle('lyrics', 'boolean'),
    'lyrics_auto_ai_segmentation': bundle('lyrics', 'boolean', { note: 'runs a paid AI segmentation pass per song; off by default' }),
    'lyrics_keep_provider_word_timing': bundle('lyrics', 'boolean'),
    'preferred_alternative_lyric_source_v2': bundle('lyrics', 'string', { note: 'the versioned key of the fallback lyric source' }),

    // 播放控制
    'default_audio_quality': bundle('playback', 'string'),
    'folia_auto_skip_unplayable': bundle('playback', 'boolean'),
    'folia_auto_play_on_launch': bundle('playback', 'boolean'),
    'folia_automix_enabled': bundle('playback', 'boolean'),
    'folia_crossfade_max_sec': bundle('playback', 'number'),
    'folia_enable_transcode_fallback': bundle('playback', 'boolean'),
    'folia_playback_fade_enabled': bundle('playback', 'boolean'),
    'folia_netease_scrobble': bundle('playback', 'boolean'),
    'local_replaygain_mode': bundle('playback', 'string'),
    'queue_add_behavior': bundle('playback', 'string'),
    'folia_audio_equalizer_mod_curve': bundle('playback', 'json'),
    'folia_transition_mode': bundle('playback', 'string'),
    'folia_transition_animation': bundle('playback', 'boolean'),
    'folia_transition_animation_card': bundle('playback', 'boolean'),
    'folia_transition_performance': bundle('playback', 'boolean'),
    // A normalised object, stored as its JSON text (usePersonalFmModeStore.ts); carrying it as a
    // string would put an escaped blob in the file instead of a readable shape.
    'folia.personalFm.selection': bundle('playback', 'json'),
    'folia.personalFm.providerSelections': bundle('playback', 'json'),
    'folia_hifi_enabled': bundle('playback', 'boolean'),
    'folia_hifi_exclusive': bundle('playback', 'boolean'),
    'folia_hifi_dsd_mode': bundle('playback', 'string'),
    'folia_hifi_software_volume': bundle('playback', 'boolean'),
    'folia_hifi_navidrome': bundle('playback', 'boolean'),
    'audio_equalizer_settings': bundle('playback', 'json', { note: 'the ten-band equalizer model' }),
    'folia_shuffle_round_no_repeat': bundle('playback', 'boolean'),
    'folia_track_click_filtered_queue': bundle('playback', 'boolean'),
    'folia_stem_mixer_enabled': bundle('playback', 'boolean'),
    'folia_stem_mixer_gains': bundle('playback', 'json', { note: 'per-stem gain of the mixer' }),

    // 快捷操作
    'custom_shortcut_command': bundle('interaction', 'string'),
    'custom_shortcut_letter': bundle('interaction', 'string'),
    'global_shortcut_bindings': bundle('interaction', 'json'),
    'global_shortcut_portal_enabled': bundle('interaction', 'boolean'),
    'grid_action_button_slide_target': bundle('interaction', 'string'),
    'grid_command_palette_hotkey': bundle('interaction', 'boolean'),
    'queue_palette_keep_open': bundle('interaction', 'boolean'),
    'visualizer_picker_keep_open': bundle('interaction', 'boolean'),
    'command_palette_pinned_commands_v1': bundle('interaction', 'json', { note: 'the command ids pinned to the palette, in order' }),

    // 通用
    'folia_app_language': bundle('general', 'string', { note: "'system' or a locale id" }),
    'ponder_hint_visibility': bundle('general', 'string'),
    'ponder_touch_button': bundle('general', 'string'),

    // 连接与集成
    'web_obs_theme_mode': bundle('integration', 'string', { notInConfig: `OBS 链接的主题方式另有链接参数 obsTheme${OBS_RULE}` }),

    // 存储与备份
    'enable_media_cache': bundle('storage', 'boolean'),
    'folia_enable_media_cache': bundle('storage', 'boolean'),
    'folia_cache_size': bundle('storage', 'number'),
    'folia_media_cache_limit_gb': bundle('storage', 'number'),
    'local_library_auto_scan': bundle('storage', 'boolean'),
    'local_library_auto_match_lyrics': bundle('storage', 'boolean'),
    'local_library_auto_match_title': bundle('storage', 'boolean'),
    'local_library_auto_match_artists': bundle('storage', 'boolean'),
    'local_library_auto_match_album': bundle('storage', 'boolean'),
    'local_library_auto_match_cover': bundle('storage', 'boolean'),

    // 桌面。The tray, window and wallpaper switches are the main process's own values: it sends
    // them on launch and setDesktopPreferenceSnapshot writes them over localStorage, so a value
    // this bundle wrote would be replaced before the reload finished. They are listed in
    // local() below with that reason; a later PR can write them through the store setters.
    // What stays here is the interface's own preference, which no process overrides.
    'open_player_on_launch': bundle('desktop', 'boolean'),
    'ui_zoom_enabled': bundle('desktop', 'boolean'),
    'ui_zoom_step': bundle('desktop', 'string', { note: 'one of the fixed interface scale percentages' }),
    // The remote window's own background look; it keeps it in its own storage, not the main process.
    'remote_background_mode': bundle('desktop', 'string'),

    // 性能与动效
    'reduce_motion_follow_system': bundle('graphics', 'boolean'),
    'reduce_motion_collectionMorph': bundle('graphics', 'boolean'),
    'reduce_motion_lattice': bundle('graphics', 'boolean'),
    'reduce_motion_monetBackground': bundle('graphics', 'boolean'),
    'reduce_motion_settingsScroll': bundle('graphics', 'boolean'),
    'reduce_motion_transitionOverlay': bundle('graphics', 'boolean'),
    'reduce_motion_uiMicroMotion': bundle('graphics', 'boolean'),
    // Rendering cost knobs that the visual config code deliberately does not carry (2026-11-08
    // decision): the web OBS page cannot read this machine's settings, so they travel here only.
    'visualizer_frame_rate': bundle('graphics', 'string', { note: "the canvas frame cap: 'off', 60, 90 or 120", notInConfig: `OBS 的浏览器源按 OBS 自己设的帧率渲染，页面里的上限基本不起作用${OBS_RULE}` }),
    'visualizer_glow_blur_quantize': bundle('graphics', 'boolean', { notInConfig: `性能开关，开和关看起来几乎一样${OBS_RULE}` }),

    // 模组：mod_system_enabled is the main process's switch (same snapshot as the tray switches),
    // so it is excluded too. What is left is the market's background update check, a preference of
    // the interface rather than of the main process, so it travels.
    'folia_mod_update_check': bundle('mods', 'boolean'),

    // ─── 由外观配置码带（D511）───
    // src/stores/useLatticeSettingsStore.ts
    'lattice_badge_current_only': config('latticeBadgeCurrentOnly'),
    // src/stores/useLibraryWallLookStore.ts
    'library_wall_backdrop_blur': config('libraryWallBackdropBlur'),
    'library_wall_backdrop_lyrics': config('libraryWallBackdropLyrics'),
    'library_wall_seam_clear': config('libraryWallSeamClear'),
    'library_wall_seam_direction': config('libraryWallSeamDirection'),
    'library_wall_seam_style': config('libraryWallSeamStyle'),
    'library_wall_stack_edges': config('libraryWallStackEdges'),
    // src/stores/usePlayerChromeSettingsStore.ts
    'player_header_blur': config('playerHeaderBlur'),
    // src/stores/useScratchpadSettingsStore.ts
    'scratchpad_handle_style': config('scratchpadHandleStyle'),
    // src/stores/useStageSettingsStore.ts
    'stage_track_pill_in_obs': config('stageTrackPillInObs'),
    'stage_track_pill_mode': config('stageTrackPillMode'),
    'stage_track_pill_on_home': config('stageTrackPillOnHome'),
    'stage_track_pill_position': config('stageTrackPillPosition'),
    'stage_track_pill_timeout_sec': config('stageTrackPillTimeoutSec'),
    // src/stores/useThemeSettingsStore.ts
    // The first combined switch is kept as a read-only default for the two independent switches.
    'ai_theme_decorations_enabled': config('aiThemeDecorationsEnabled'),
    'melanin_chroma_percent': config('melaninChromaPercent'),
    'melanin_highlight_percent': config('melaninHighlightPercent'),
    'ai_theme_word_colors_enabled': config('aiThemeWordColorsEnabled'),
    'ai_theme_lyrics_icons_enabled': config('aiThemeLyricsIconsEnabled'),
    'follow_system_theme': config('followSystemTheme'),
    'static_mode': config('staticMode'),
    'use_cover_color_bg': config('useCoverColorBg'),
    // src/stores/useTypographySettingsStore.ts
    'harmony_subtitle_background': config('harmonySubtitleBackground'),
    'hide_player_translation_subtitle': config('hidePlayerTranslationSubtitle'),
    'lyrics_custom_font': config('lyricsCustomFontFamily'),
    'lyrics_font_fallback_families': config('lyricsFontFallbackFamilies'),
    'lyrics_font_scale': config('lyricsFontScale'),
    'lyrics_font_style': config('lyricsFontStyle'),
    'lyrics_font_weight': config('lyricsFontWeight'),
    'show_harmony_subtitle': config('showHarmonySubtitle'),
    'show_subtitle_translation': config('showSubtitleTranslation'),
    'subtitle_content_mode': config('subtitleContentMode'),
    'subtitle_font_fallback_families': config('subtitleFontFallbackFamilies'),
    'subtitle_font_family': config('subtitleFontFamily'),
    'subtitle_font_inherits_lyrics': config('subtitleFontInheritsLyrics'),
    'subtitle_font_scale': config('subtitleFontScale'),
    'subtitle_font_style': config('subtitleFontStyle'),
    'subtitle_font_weight': config('subtitleFontWeight'),
    'subtitle_overlay_background': config('subtitleOverlayBackground'),
    'subtitle_overlay_layout': config('subtitleOverlayLayout'),
    'subtitle_overlay_opacity': config('subtitleOverlayOpacity'),
    'subtitle_upcoming_lyrics_blur': config('subtitleUpcomingLyricsBlur'),
    // src/stores/useVisualizerSettingsStore.ts
    'background_opacity': config('backgroundOpacity'),
    'disable_visualizer_geometric_background': config('disableVisualizerGeometricBackground'),
    'disable_visualizer_vignette': config('disableVisualizerVignette'),
    'lyric_render_quality': config('lyricRenderQuality'),
    'random_visualizer_mode_per_song': config('randomVisualizerModePerSong'),
    'random_visualizer_modes': config('randomVisualizerModes'),
    'visualizer_background_mode': config('visualizerBackgroundMode'),
    'visualizer_mode': config('visualizerMode'),
    'visualizer_opacity': config('visualizerOpacity'),
    'visualizer_smart_beat': config('smartBeat'),
    // Carried by the config code too, but not stored by an appearance store: the theme fields
    // (buildCurrentConfig's theme controls), the mods' parameters and the URL background list.
    // visualConfigTransfer.ts reads and applies each one.
    'custom_dual_theme': config('theme'),
    'theme_auto_switch_enabled': config('songThemeAutoSwitchEnabled'),
    'theme_auto_generate_enabled': config('songThemeAutoGenerateEnabled'),
    'theme_generation_source': config('themeGenerationSource'),
    'folia_folium_params_v1': config('foliumParams'),
    'url_background_list': config('urlBackgroundList'),
    'url_background_selected_id': config('urlBackgroundSelectedId'),

    // ─── 留在本机 ───
    // Keys that are stored next to the settings but are not settings: a value that belongs to the
    // machine (an output device, a path), a session's state, or a one-time confirmation. Taking
    // another machine's value for one of these is at best meaningless and at worst wrong — the device
    // it names is not there. The few renderer keys that hold a credential (older sign-in cookies, the
    // Navidrome and sync configs) are here too; most credentials live in the main process and in the
    // mods' secret store, which the bundle never reads.
    // 本机设备与路径
    'audio_output_device_id': local('names an output device of this machine'),
    'folia_hifi_audio_device': local('mpv audio-device value of this machine'),
    'folia_hifi_audio_device_label': local('display name of this machine\u2019s device'),
    'folia_hifi_mpv_path': local('absolute path of an mpv binary on this machine'),
    // 一次性确认
    'folia_hifi_volume_confirmed': local('one-time confirmation, not a preference'),
    'wallpaper_entry_confirmed': local('one-time confirmation, not a preference'),
    // 引导与提示的已读状态
    'folia_last_seen_ponder_onboarding_version': local('onboarding progress of this install'),
    'folia_ponder_seen': local('onboarding progress of this install'),
    'library_suite_prompt_seen': local('onboarding progress of this install'),
    'theme_fusion_prompt_seen': local('one-time theme source choice on this install'),
    'folia_external_source_notices': local('which notices about sources Folia no longer ships this install answered'),
    // 会话与运行态
    'active_online_provider_id': local('the account session this install is on'),
    'folia_playback_source': local('what is playing right now'),
    'player_volume': local('current volume, not a preference to carry over'),
    'player_loop_mode': local('current loop mode of the queue'),
    'sleep_timer_hours': local('a countdown that is already running'),
    'sleep_timer_minutes': local('a countdown that is already running'),
    'last_home_view_tab': local('which tab was open last'),
    'last_home_online_tab': local('which online tab was open last'),
    'add_to_playlist_last_pane': local('the pane the add-to-playlist picker was left on'),
    'add_to_playlist_last_folia_playlist': local('which playlist was added to last on this install'),
    'folia_mod_update_checked_at': local('when the background update check last ran'),
    'playback_entry_view': local('which view was open last'),
    'playback_entry_view_chosen': local('which view was chosen on this install'),
    // D511（2026-11-08）：墙面工具的队列浮岛开没开，OBS 页面没有（用户 2026-11-08 定：配置码也用于 web 版 OBS 链接，只加 OBS 页面看得到的）
    'wall_tools_queue_island_open': local('a panel that happened to be open'),
    'folia_navidrome_last_section': local('which section of the Navidrome home was open last'),
    // 用户内容，不是设置
    'folia_scratchpad_entries': local('the user\u2019s own notes, not a setting'),
    'hidden_grid_playlists': local('names library entries by id; another machine may not have them'),
    'folia_search_history_v1': local('the terms this listener searched for, not a preference'),
    // A legacy key kept only so an install that never wrote its replacement still reads something:
    // the store reads it and never writes it, and the newer disable_home_dynamic_background wins
    // whenever it exists. Carrying it would give the bundle two answers to one question.
    // D511（2026-11-08）：旧键：只在迁移成 disable_home_dynamic_background 时读一次（用户 2026-11-08 定：配置码也用于 web 版 OBS 链接，只加 OBS 页面看得到的）
    'enable_home_dynamic_background': local('a fallback shadowed by disable_home_dynamic_background; never written'),
    // The listening report setting is now stored per source, under `folia_playback_report:<source id>`:
    // a key whose second half is the source's id, which a list of literal keys cannot name, and whose
    // set of ids is the source registry's. The one source that keeps a fixed key — NetEase, as
    // folia_netease_scrobble — is a bundle() key above and does travel; the others stay behind
    // until the export learns to carry a key with a variable part.
    // Folium 2.0 S1 的听歌上报设置，每个音源一个键 `folia_playback_report:<音源 id>`（网易云沿用 folia_netease_scrobble）；S2 补登记。
    'folia_playback_report:': local('per source, under a key whose second half is the source id'),
    'folia_playback_report:*': local('the shared scanner writes a variable-key setting with a * (D507); its keys are per-source, named above'),
    // The lyric timeline offset is a per-machine audio latency compensation, measured where the
    // sound is (useLyricSettingsStore.ts): applying another machine's offset desyncs this one.
    'global_lyric_timeline_offset_ms': local('a latency measured on this machine\u2019s audio device'),
    'player_is_muted': local('the mute state of a running player, like the volume next to it'),
    'remote_control_lyric_layout': local('a layout of the remote window on this screen'),
    // 主进程持有的桌面设置。These are the main process's own values: on launch it sends them and
    // setDesktopPreferenceSnapshot writes them over localStorage (stores/useDesktopSettingsStore.ts),
    // so a value written by an import is replaced before the reload that was meant to apply it.
    // Writing them would mean going through the store setters or IPC, which is a follow-up PR.
    'close_to_tray': local('held by the main process; the launch snapshot overwrites an imported value'),
    'minimize_to_tray': local('held by the main process; the launch snapshot overwrites an imported value'),
    'hide_taskbar_icon': local('held by the main process; the launch snapshot overwrites an imported value'),
    'prevent_display_sleep_during_playback': local('held by the main process; the launch snapshot overwrites an imported value'),
    'voice_input_pause_enabled': local('held by the main process; the launch snapshot overwrites an imported value'),
    'background_throttling': local('held by the main process; the launch snapshot overwrites an imported value'),
    'wallpaper_mac_autohide_dock': local('held by the main process; the launch snapshot overwrites an imported value'),
    'remote_control_skip_taskbar': local('held by the main process; the launch snapshot overwrites an imported value'),
    'remote_control_hide_titlebar': local('held by the main process; the launch snapshot overwrites an imported value'),
    'remote_control_click_through': local('held by the main process; the launch snapshot overwrites an imported value'),
    'remote_control_expand_cover': local('held by the main process; the launch snapshot overwrites an imported value'),
    'remote_control_text_shade': local('held by the main process; the launch snapshot overwrites an imported value'),
    // A preference (auto / high-performance / low-power), not a GPU name — another machine's cards
    // only make it fall back. Excluded for the same snapshot reason as the switches above.
    'gpu_preference': local('held by the main process; the launch snapshot overwrites an imported value'),
    // Windows only (#1506): which program registers the system media controls on this machine.
    'native_smtc': local('held by the main process; the launch snapshot overwrites an imported value'),
    // Goes with the switch above: how large a cover this machine hands to programs like Wallpaper Engine.
    'native_smtc_cover_size': local('belongs with the native_smtc switch of this machine, which stays here too'),
    // Also the only switch on a confirmation: writing it straight would put a machine into wallpaper
    // mode without the first-entry prompt (review of #1041).
    'wallpaper_mode': local('held by the main process, and it must not skip the first-entry confirmation'),
    // Turning the mod system on from a file would install and load someone else's mods unasked.
    'mod_system_enabled': local('held by the main process; loading it would enable and load another machine\u2019s mods'),

    // Keys stored outside the stores. D507 reads every renderer key in use (its scan of the whole
    // renderer, not only the stores), so each of these is named here with why it stays.
    // 凭据与账户
    // 网易云更早的版本存登录 cookie / 匿名 cookie 的旧名（之后放在 online_provider:netease: 下）：宿主的页面存储在建网易云的
    // 那一份时搬一次（src/mods/folium/registries/sourcePageStore.ts）；迁成模组之前由宿主的 provider 当旧键读。
    'netease_cookie': local('a sign-in cookie (an older name, migrated under online_provider:netease:)'),
    'netease_anonymous_cookie': local('an anonymous session cookie (an older name, migrated under online_provider:netease:)'),
    'navidrome_config': local('a Navidrome server address and sign-in'),
    'navidrome_config_origin': local('where this install\u2019s Navidrome server came from'),
    'navidrome_enabled': local('whether this install is connected to a Navidrome server'),
    'navidrome_server_profile': local('what this install\u2019s Navidrome server reported about itself'),
    'navidrome_server_preset_dismissed': local('one-time confirmation, not a preference'),
    'folia_ytm_account': local('the YouTube Music account this install is signed in to'),
    'folia_folium_account_salt_v1': local('a random salt of this install, used to key mod accounts'),
    // 同步：本机的同步配置与状态，各台机器各有一份
    'folia_sync_config_v1': local('this install\u2019s sync server and sign-in'),
    'folia_sync_status_v1': local('sync state of this install'),
    'folia_sync_local_settings_updated_at_v1': local('sync state of this install'),
    'folia_sync_theme_registry_v1': local('sync state of this install'),
    'folia_sync_theme_watermark_v1': local('sync state of this install'),
    // 本机设备
    'audio_output_device_label': local('display name of this machine\u2019s output device'),
    'remote_video_export_preset_values': local('window sizes for recording, chosen for this machine\u2019s screen'),
    // 开发者与诊断
    'console_log_capture': local('a diagnostics switch of this install'),
    'console_log_filters': local('a diagnostics filter of this install'),
    'debug_window_pos_*': local('where a debug window was left on this screen'),
    'folia.dev.beatFxDebug': local('a developer switch'),
    // 引导、提示与一次性确认
    'folia_last_seen_guide_version': local('onboarding progress of this install'),
    'folia:gridPanelToggleHintSeen': local('a hint already shown on this install'),
    'folia_loop_shuffle_hint_count': local('how often a hint was shown on this install'),
    'song_notes_music_notes_hint': local('a hint already shown on this install'),
    'player_control_slot_suggestions_offered_v1': local('a suggestion already offered on this install'),
    'folia_perf_check_offered': local('a suggestion already offered on this install'),
    'folia_local_folder_access_checked': local('one-time check of this machine\u2019s folder access'),
    'folia_folium_fault_notice_muted_v1': local('notices muted for the mods installed here'),
    // 使用记录与运行态
    'command_palette_frequency_v1': local('how often each command was used here, not a preference'),
    'command_palette_recent_functional_v1': local('the commands run last here, not a preference'),
    'folia_recent_plays': local('listening history, not a preference'),
    'folia_explore_memory': local('what the explore feed already showed here'),
    'folia_shuffle_round': local('the shuffle round in progress'),
    'folia_bravais_layout:v1:*': local('camera and layout memory of a session (sessionStorage)'),
    'folia_bravais_playing_card:v1': local('the card that was playing on the wall'),
    'folia_local_music_last_row': local('where the local music list was left'),
    'folia_settings_last_section': local('which settings page was open last'),
    'last_app_view': local('which view was open last'),
    'last_applied_theme_pointer': local('which theme was applied last, by id on this install'),
    // Folium 2.0（2026-11-20）：每个音源上次在本窗口加载时声明的能否只用于匹配（音源 id → 布尔），停用的音源靠它在设置与命令面板里仍给三态。
    'folia.sources.matchOnly': local('what each source mod declared when it last loaded here'),
    'i18nextLng': local('a legacy language cache the app deletes on start; folia_app_language is the preference'),
    // 用户数据
    'lyric_timeline_offsets': local('per-song lyric offsets: data about songs in this library, not a setting'),
};
