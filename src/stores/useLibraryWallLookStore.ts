import { create } from 'zustand';
import {
    clampLibraryWallWindowsPerBlock,
    normalizeLibraryWallLook,
    type LibraryWallLook,
} from '../utils/libraryWallLook';
import { normalizeLibraryWallSeamStyle, type LibraryWallSeamStyle } from '../utils/libraryWallSeamStyle';
import { normalizeLibraryWallSeamDirection, type LibraryWallSeamDirection } from '../utils/libraryWallSeamDirection';

// src/stores/useLibraryWallLookStore.ts
// bravais 资料库界面的墙面偏好：「透光」档位 look（实色 / 部分透明 / 全透明，默认实色）与部分透明时每块的窗数
// windowsPerBlock（1–6，默认 3）；集合磁贴的叠页边开关 collectionStackEdges（默认开，设计稿 §7.7）；
// 集合页张开竖的信息条时整层倾不倾斜 collectionTilt（默认开；关掉就是集合页的倾斜角取 0，见 bravaisTilt）；
// 信息条（缝）的材质：始终透明 seamClear（默认开，用户定 2026-10-09）与实色模式的预设 seamStyle（默认主题纸色，透明开着时不生效）；
// 透出的播放页画面（backdrop）要不要画歌词文字 backdropLyrics、要不要模糊 backdropBlur（都默认关，§11「墙后的画面」）；
// 信息条的方向 seamDirection：竖向 / 横向（从块的横向缝隙裂开成横条）/ 自动（按视口宽高比，默认）/ 自动（反向），见 utils/libraryWallSeamDirection。
// 首页只用有限墙 homeFinite（默认关）：开着时首页墙不再无限循环重复，浏览与管理隐藏也是以缝为中心、按 rank 排、不重复的
// 有限拼贴（过滤、批量、只看隐藏时本来就是），见 bravaisHomeProjection 的 resolveHomeWallMode；探索页签的版面不受它管。
// 首页宽信息条 homeWideSeam（默认开）：开着时宽视口（≥ 1100px）下首页竖的窄缝换成书背 + 目录页的宽版；关掉后任何视口
// 都是 120px 的窄缝，见 bravaisSeamTarget 的 usesWideHomeSeam。
// 放在 app 层而不是 suite 里，因为设置 UI（components/modal/settings）不能 import suite；bravais 的 stage 读这里。
// 只在 bravais 是生效 suite 时才有界面入口（library/app/bravaisLibraryActive；界面设置的「Bravais」分组）。
//
// @note look 与 windowsPerBlock 是用户明确决定「不进外观配置导入导出」的视觉偏好（2026-10-06）。不要按
// settings-feature-integration「视觉设置必须进 buildCurrentConfig / compressConfig / decompressConfig / validKeys /
// handleImportConfig」的规则把它们补进短码或 JSON，也不进同步的视觉设置快照。
// collectionStackEdges 没有这样的用户决定，按规则进了外观配置的导入导出（visualSettingsConfig、appearanceCodec 的 bse、
// 导入确认的「资料库墙」组）；不进同步快照（同步只覆盖播放页的视觉设置）。
// seamClear / seamStyle / backdropLyrics / backdropBlur / seamDirection 同样没有用户例外，按规则进外观配置导入导出
// （libraryWallSeamClear / libraryWallSeamStyle / libraryWallBackdropLyrics / libraryWallBackdropBlur / libraryWallSeamDirection，
// 短码 lwsc / lwss / lwbl / lwbb / lwsd），同样不进同步快照。
// collectionTilt 按用户 2026-11-08 的决定不进外观配置导入导出：配置码也用于 web 版 OBS 链接，只加 OBS 页面看得到的，
// OBS 页面没有资料库墙（src/services/settingsTransfer/settingDestinations.ts 记着原因）。
//
// homeFinite 按 collectionTilt 那条同样的决定不进外观配置导入导出：它管的是首页墙怎么排，OBS 页面同样看不到这面墙。
// homeWideSeam 同理：它管的是首页信息条的排版，OBS 页面同样看不到这面墙。
//
// 存储读写都包 try/catch：存储不可用（隐私模式、配额满）时本次会话照常用内存里的值。
// 读到非法档位回默认档，读到越界或非数字的窗数钳制 / 回默认（规则在 utils/libraryWallLook）。

const LIBRARY_WALL_LOOK_KEY = 'library_wall_look';
const LIBRARY_WALL_WINDOWS_PER_BLOCK_KEY = 'library_wall_windows_per_block';
const LIBRARY_WALL_STACK_EDGES_KEY = 'library_wall_stack_edges';
const LIBRARY_WALL_SEAM_CLEAR_KEY = 'library_wall_seam_clear';
const LIBRARY_WALL_SEAM_STYLE_KEY = 'library_wall_seam_style';
const LIBRARY_WALL_BACKDROP_LYRICS_KEY = 'library_wall_backdrop_lyrics';
const LIBRARY_WALL_BACKDROP_BLUR_KEY = 'library_wall_backdrop_blur';
const LIBRARY_WALL_SEAM_DIRECTION_KEY = 'library_wall_seam_direction';
const LIBRARY_WALL_COLLECTION_TILT_KEY = 'library_wall_collection_tilt';
const LIBRARY_WALL_HOME_FINITE_KEY = 'library_wall_home_finite';
const LIBRARY_WALL_HOME_WIDE_SEAM_KEY = 'library_wall_home_wide_seam';

const readStored = (key: string): string | null => {
    if (typeof window === 'undefined') return null;
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};

const writeStored = (key: string, value: string) => {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(key, value);
    } catch {
        // Keep the value for this session when storage is unavailable.
    }
};

const readStoredLook = (): LibraryWallLook => normalizeLibraryWallLook(readStored(LIBRARY_WALL_LOOK_KEY));
const readStoredWindowsPerBlock = (): number => clampLibraryWallWindowsPerBlock(readStored(LIBRARY_WALL_WINDOWS_PER_BLOCK_KEY));
/** 默认开；只认 'false' 为关（读不到、非法值都按默认）。 */
const readStoredStackEdges = (): boolean => readStored(LIBRARY_WALL_STACK_EDGES_KEY) !== 'false';
/** 默认关的开关：只认 'true' 为开。 */
const readStoredFlag = (key: string): boolean => readStored(key) === 'true';
/** 信息条始终透明：默认开（用户定，2026-10-09）；只认 'false' 为关。 */
const readStoredSeamClear = (): boolean => readStored(LIBRARY_WALL_SEAM_CLEAR_KEY) !== 'false';
const readStoredSeamStyle = (): LibraryWallSeamStyle => normalizeLibraryWallSeamStyle(readStored(LIBRARY_WALL_SEAM_STYLE_KEY));

const readAll = () => ({
    look: readStoredLook(),
    windowsPerBlock: readStoredWindowsPerBlock(),
    collectionStackEdges: readStoredStackEdges(),
    seamClear: readStoredSeamClear(),
    seamStyle: readStoredSeamStyle(),
    backdropLyrics: readStoredFlag(LIBRARY_WALL_BACKDROP_LYRICS_KEY),
    backdropBlur: readStoredFlag(LIBRARY_WALL_BACKDROP_BLUR_KEY),
    seamDirection: normalizeLibraryWallSeamDirection(readStored(LIBRARY_WALL_SEAM_DIRECTION_KEY)),
    /** 默认开；只认 'false' 为关。 */
    collectionTilt: readStored(LIBRARY_WALL_COLLECTION_TILT_KEY) !== 'false',
    /** 默认关；只认 'true' 为开。 */
    homeFinite: readStoredFlag(LIBRARY_WALL_HOME_FINITE_KEY),
    /** 默认开；只认 'false' 为关。 */
    homeWideSeam: readStored(LIBRARY_WALL_HOME_WIDE_SEAM_KEY) !== 'false',
});

export type LibraryWallLookState = {
    look: LibraryWallLook;
    /** 部分透明时每块（12 个 slot）开几个窗；档位不是部分透明时保留原值，切回来照旧。 */
    windowsPerBlock: number;
    /** 集合磁贴（专辑 / 歌单 / 文件夹 / 每日推荐）右下边缘的叠页边；关掉时集合就是普通海报（曲目数仍在标签里）。 */
    collectionStackEdges: boolean;
    /**
     * 信息条始终透明：缝（首页窄缝 / 书脊、集合与歌手页的信息条、面板）不画实色纸，透出后面的 visualizer。
     * 开着时实色墙也不算完全遮挡（visualizer 不卸载），seamStyle 不生效。
     */
    seamClear: boolean;
    /** 信息条实色模式的预设（seamClear 开着时不生效，值保留）。 */
    seamStyle: LibraryWallSeamStyle;
    /** 透出的 visualizer（窗、透明的缝）画不画歌词文字；只影响首页墙后面，播放页照常。 */
    backdropLyrics: boolean;
    /** 透出的 visualizer 加模糊（visualizer 那一层的 CSS filter，只在有透出时生效）。 */
    backdropBlur: boolean;
    /**
     * 信息条的方向：横向时首页窄缝 / 书脊与集合、歌手页的信息条 / 书脊从块的横向缝隙裂开，墙上下分开（列表面板、表单与
     * 歌手 / 专辑海报仍是竖的开口）；自动时竖着的屏幕用横向。
     */
    seamDirection: LibraryWallSeamDirection;
    /** 集合页（歌单、专辑与不画海报的歌手页）张开竖的信息条时整层倾斜；关掉时集合页端正（海报页照旧倾斜）。 */
    collectionTilt: boolean;
    /** 首页只用有限墙：开着时首页墙一直是以缝为中心、不重复的有限拼贴（拖到尽头停住），关掉是平常的无限拼贴。 */
    homeFinite: boolean;
    /** 首页宽信息条：开着时宽视口下首页的竖缝是书背 + 目录页的宽版；关掉后始终是窄缝。 */
    homeWideSeam: boolean;
    /** 非法值回默认档后再写入。 */
    setLook: (look: LibraryWallLook) => void;
    /** 先钳到 1–6 再写入。 */
    setWindowsPerBlock: (windowsPerBlock: number) => void;
    setCollectionStackEdges: (enabled: boolean) => void;
    setSeamClear: (enabled: boolean) => void;
    /** 非法值回默认（主题纸色）后再写入。 */
    setSeamStyle: (style: LibraryWallSeamStyle) => void;
    setBackdropLyrics: (enabled: boolean) => void;
    setBackdropBlur: (enabled: boolean) => void;
    /** 非法值回默认（自动）后再写入。 */
    setSeamDirection: (direction: LibraryWallSeamDirection) => void;
    setCollectionTilt: (enabled: boolean) => void;
    setHomeFinite: (enabled: boolean) => void;
    setHomeWideSeam: (enabled: boolean) => void;
    /** 从存储重新读一遍（存储被别处改写、或测试模拟重启时用）。 */
    hydrate: () => void;
};

const writeFlag = (key: string, enabled: boolean): boolean => {
    const value = Boolean(enabled);
    writeStored(key, String(value));
    return value;
};

export const useLibraryWallLookStore = create<LibraryWallLookState>(set => ({
    ...readAll(),
    setLook: (look) => {
        const normalized = normalizeLibraryWallLook(look);
        writeStored(LIBRARY_WALL_LOOK_KEY, normalized);
        set({ look: normalized });
    },
    setWindowsPerBlock: (windowsPerBlock) => {
        const clamped = clampLibraryWallWindowsPerBlock(windowsPerBlock);
        writeStored(LIBRARY_WALL_WINDOWS_PER_BLOCK_KEY, String(clamped));
        set({ windowsPerBlock: clamped });
    },
    setCollectionStackEdges: (enabled) => {
        const value = Boolean(enabled);
        writeStored(LIBRARY_WALL_STACK_EDGES_KEY, String(value));
        set({ collectionStackEdges: value });
    },
    setSeamClear: enabled => set({ seamClear: writeFlag(LIBRARY_WALL_SEAM_CLEAR_KEY, enabled) }),
    setSeamStyle: (style) => {
        const normalized = normalizeLibraryWallSeamStyle(style);
        writeStored(LIBRARY_WALL_SEAM_STYLE_KEY, normalized);
        set({ seamStyle: normalized });
    },
    setBackdropLyrics: enabled => set({ backdropLyrics: writeFlag(LIBRARY_WALL_BACKDROP_LYRICS_KEY, enabled) }),
    setBackdropBlur: enabled => set({ backdropBlur: writeFlag(LIBRARY_WALL_BACKDROP_BLUR_KEY, enabled) }),
    setSeamDirection: (direction) => {
        const normalized = normalizeLibraryWallSeamDirection(direction);
        writeStored(LIBRARY_WALL_SEAM_DIRECTION_KEY, normalized);
        set({ seamDirection: normalized });
    },
    setCollectionTilt: enabled => set({ collectionTilt: writeFlag(LIBRARY_WALL_COLLECTION_TILT_KEY, enabled) }),
    setHomeFinite: enabled => set({ homeFinite: writeFlag(LIBRARY_WALL_HOME_FINITE_KEY, enabled) }),
    setHomeWideSeam: enabled => set({ homeWideSeam: writeFlag(LIBRARY_WALL_HOME_WIDE_SEAM_KEY, enabled) }),
    hydrate: () => set(readAll()),
}));
