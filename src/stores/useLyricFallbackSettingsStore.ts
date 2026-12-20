import { create } from 'zustand';
import i18n from '../i18n/config';
import { getStoredBoolean, setStoredBoolean } from './storagePrimitives';
import { setStatusMessage } from './useStatusMessageStore';

// src/stores/useLyricFallbackSettingsStore.ts
// 匿名歌词与信息保底的总开关（src/services/lyricFallback/）：没装某个平台、或平台没就绪时，由宿主匿名去平台网页接口取歌词、
// 歌曲信息和副歌。默认开，新装和升级都一样。设置 → 音源页的「匿名保底」一组和命令面板 lyric-fallback-toggle 读写它；保底的
// 路由经 fallbackSwitch.ts 读它。
//
// 存成布尔值（'true' / 'false'，没存过是开）。将来要按平台分别开关时，另加一个键记「关掉的平台」，这个键照旧是总开关、
// 不改形状：读旧值的版本把别的形状读成关。

/** 总开关的存储键：已经发布的名字，不改名。 */
export const LYRIC_FALLBACK_ENABLED_KEY = 'lyric_fallback_enabled';

export type LyricFallbackSettingsState = {
    enabled: boolean;
    /** Sets it quietly (the fallback's own switch, fallbackSwitch.ts). */
    setEnabled: (enabled: boolean) => void;
    /** What the listener's controls call (the settings toggle, the command palette): sets it and says so. */
    handleToggleEnabled: (enabled: boolean) => void;
    toggleEnabled: () => void;
};

export const useLyricFallbackSettingsStore = create<LyricFallbackSettingsState>((set, get) => ({
    enabled: getStoredBoolean(LYRIC_FALLBACK_ENABLED_KEY, true),
    setEnabled: (enabled) => {
        if (get().enabled === enabled) return;
        set({ enabled });
        setStoredBoolean(LYRIC_FALLBACK_ENABLED_KEY, enabled);
    },
    handleToggleEnabled: (enabled) => {
        get().setEnabled(enabled);
        setStatusMessage({ type: 'info', text: i18n.t(enabled ? 'notifications.lyricFallbackOn' : 'notifications.lyricFallbackOff'), channel: `setting:${LYRIC_FALLBACK_ENABLED_KEY}` });
    },
    toggleEnabled: () => get().handleToggleEnabled(!get().enabled),
}));
