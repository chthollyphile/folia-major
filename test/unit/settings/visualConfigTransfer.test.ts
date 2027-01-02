// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { applyImportedConfig, buildCurrentConfig, type ConfigThemeControls } from '@/components/modal/settings/pages/storage/visualConfigTransfer';
import { useStageSettingsStore } from '@/stores/useStageSettingsStore';
import { useLatticeSettingsStore } from '@/stores/useLatticeSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import type { DualTheme } from '@/types';
import { ACTIVATE_CUSTOM_THEME_KEY, THEME_DARK_KEY } from '@/utils/appearanceImportPlan';
import { compressConfig, decompressConfig } from '@/utils/appearanceCodec';

// test/unit/settings/visualConfigTransfer.test.ts
// Applying an imported config: which picked field ends up in which store, and what is left alone.
// Nobody sees this by looking: a field applied to the wrong place, or one applied without being
// picked, only shows up later as a setting that changed by itself. The cases are the ones that
// differ in where a value goes: a settings store, the now playing card's store, the app shell.

const dual = (name: string) => ({ light: { name: `${name} light` }, dark: { name: `${name} dark` } }) as unknown as DualTheme;

const controls = (over: Partial<ConfigThemeControls> = {}): ConfigThemeControls => ({
    bgMode: 'default',
    aiTheme: null,
    customTheme: null,
    isCustomThemePreferred: false,
    songThemeAutoSwitchEnabled: true,
    songThemeAutoGenerateEnabled: false,
    onSaveCustomTheme: vi.fn(),
    onApplyCustomTheme: vi.fn(),
    onToggleSongThemeAutoSwitch: vi.fn(),
    onToggleSongThemeAutoGenerate: vi.fn(),
    onChangeThemeGenerationSource: vi.fn(),
    ...over,
});

describe('applyImportedConfig', () => {
    it('imports only the selected colour intensity, including zero, independently of highlight density', () => {
        const store = useThemeSettingsStore.getState();
        onTestFinished(() => {
            store.setMelaninChromaPercent(store.melaninChromaPercent);
            store.setMelaninHighlightPercent(store.melaninHighlightPercent);
        });
        store.setMelaninChromaPercent(0);
        store.setMelaninHighlightPercent(20);
        const config = decompressConfig(compressConfig(buildCurrentConfig(controls(), 'none')));
        store.setMelaninChromaPercent(75);
        store.setMelaninHighlightPercent(90);
        applyImportedConfig(config, ['melaninChromaPercent'], controls());
        expect(useThemeSettingsStore.getState()).toMatchObject({ melaninChromaPercent: 0, melaninHighlightPercent: 90 });
        expect(decompressConfig(compressConfig({ melaninChromaPercent: 77 }))).toMatchObject({ melaninChromaPercent: 77 });
    });
    it('round-trips the Melanin highlight percentage including a deliberate zero', () => {
        const store = useThemeSettingsStore.getState();
        const before = store.melaninHighlightPercent;
        onTestFinished(() => store.setMelaninHighlightPercent(before));
        store.setMelaninHighlightPercent(0);
        const config = decompressConfig(compressConfig(buildCurrentConfig(controls(), 'none')));
        store.setMelaninHighlightPercent(75);
        applyImportedConfig(config, ['melaninHighlightPercent'], controls());
        expect(useThemeSettingsStore.getState().melaninHighlightPercent).toBe(0);
    });
    it('preserves the provider and word colors for the side chosen from a theme code', () => {
        const local = dual('local');
        local.dark.provider = 'Melanin';
        local.dark.wordColors = [{ word: 'silver moon', color: '#aabbcc' }];
        const restored = decompressConfig(compressConfig({ theme: local }));
        const other = controls({ customTheme: dual('other') });
        applyImportedConfig(restored, [THEME_DARK_KEY], other);
        expect(other.onSaveCustomTheme).toHaveBeenCalledWith({
            light: dual('other').light,
            dark: expect.objectContaining({ provider: 'Melanin', wordColors: local.dark.wordColors }),
        });
    });

    it('applies the picked fields and leaves the others as they are', () => {
        const before = useVisualizerSettingsStore.getState().backgroundOpacity;

        applyImportedConfig({ visualizerOpacity: 0.5, backgroundOpacity: before === 0.3 ? 0.4 : 0.3 }, ['visualizerOpacity'], controls());

        expect(useVisualizerSettingsStore.getState().visualizerOpacity).toBe(0.5);
        expect(useVisualizerSettingsStore.getState().backgroundOpacity).toBe(before);
    });

    it('writes the now playing card to its store', () => {
        applyImportedConfig(
            { stageTrackPillMode: 'always', stageTrackPillTimeoutSec: 20, stageTrackPillOnHome: true },
            ['stageTrackPillMode', 'stageTrackPillTimeoutSec', 'stageTrackPillOnHome'],
            controls(),
        );

        const card = useStageSettingsStore.getState();
        expect([card.stageTrackPillMode, card.stageTrackPillTimeoutSec, card.stageTrackPillOnHome]).toEqual(['always', 20, true]);
    });

    it('skips a card mode it does not know and a timeout that is not a number', () => {
        useStageSettingsStore.getState().handleSetStageTrackPillMode('never');
        useStageSettingsStore.getState().handleSetStageTrackPillTimeoutSec(12);

        applyImportedConfig(
            { stageTrackPillMode: 'sometimes', stageTrackPillTimeoutSec: 'soon' },
            ['stageTrackPillMode', 'stageTrackPillTimeoutSec'],
            controls(),
        );

        const card = useStageSettingsStore.getState();
        expect([card.stageTrackPillMode, card.stageTrackPillTimeoutSec]).toEqual(['never', 12]);
    });

    // 用户 2026-11-08 定：歌词画布的分辨率与抗锯齿进外观配置（OBS 页面看得到）；导出带上，导入读成合法值
    it('exports and imports the lyric render quality', () => {
        useVisualizerSettingsStore.getState().handleSetLyricRenderQuality({ scale: 1.5, antialias: 'on' });
        expect((buildCurrentConfig(controls(), 'none') as Record<string, unknown>).lyricRenderQuality).toEqual({ scale: 1.5, antialias: 'on' });
        applyImportedConfig({ lyricRenderQuality: { scale: 0.75, antialias: 'sharp' } }, ['lyricRenderQuality'], controls());
        expect(useVisualizerSettingsStore.getState().lyricRenderQuality).toEqual({ scale: 0.75, antialias: 'auto' });
        useVisualizerSettingsStore.getState().handleSetLyricRenderQuality({ scale: 1, antialias: 'auto' });
    });

    it('turns following the system theme on and off', () => {
        applyImportedConfig({ followSystemTheme: true }, ['followSystemTheme'], controls());
        expect(useThemeSettingsStore.getState().followSystemTheme).toBe(true);

        applyImportedConfig({ followSystemTheme: false }, ['followSystemTheme'], controls());
        expect(useThemeSettingsStore.getState().followSystemTheme).toBe(false);
    });

    it('exports and imports the keyword-color and lyric-icon switches independently', () => {
        const before = useThemeSettingsStore.getState();
        onTestFinished(() => {
            useThemeSettingsStore.getState().handleToggleAiThemeWordColors(before.aiThemeWordColorsEnabled);
            useThemeSettingsStore.getState().handleToggleAiThemeLyricsIcons(before.aiThemeLyricsIconsEnabled);
        });
        useThemeSettingsStore.getState().handleToggleAiThemeWordColors(false);
        useThemeSettingsStore.getState().handleToggleAiThemeLyricsIcons(true);
        const exported = buildCurrentConfig(controls(), 'none') as Record<string, unknown>;
        expect(exported.aiThemeWordColorsEnabled).toBe(false);
        expect(exported.aiThemeLyricsIconsEnabled).toBe(true);
        const decoded = decompressConfig(compressConfig(exported));
        expect(decoded.aiThemeWordColorsEnabled).toBe(false);
        expect(decoded.aiThemeLyricsIconsEnabled).toBe(true);
        // Only the picked switch moves; the other keeps this device's value.
        applyImportedConfig({ aiThemeWordColorsEnabled: true, aiThemeLyricsIconsEnabled: false }, ['aiThemeWordColorsEnabled'], controls());
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(true);
        applyImportedConfig({ aiThemeWordColorsEnabled: true, aiThemeLyricsIconsEnabled: false }, ['aiThemeWordColorsEnabled', 'aiThemeLyricsIconsEnabled'], controls());
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);
        // A config from the single-switch version still carries its old field and moves both switches.
        const legacy = decompressConfig(compressConfig({ aiThemeDecorationsEnabled: false }));
        expect(legacy.aiThemeDecorationsEnabled).toBe(false);
        applyImportedConfig(legacy, ['aiThemeDecorationsEnabled'], controls());
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(false);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);
        expect(decompressConfig(JSON.stringify({ aiThemeDecorationsEnabled: true })).aiThemeDecorationsEnabled).toBe(true);
    });

    it('writes numbering only the playing song to the tile wall store, and only when picked', () => {
        onTestFinished(() => useLatticeSettingsStore.getState().handleToggleLatticeBadgeCurrentOnly(false));
        applyImportedConfig({ latticeBadgeCurrentOnly: true }, ['latticeBadgeCurrentOnly'], controls());
        expect(useLatticeSettingsStore.getState().latticeBadgeCurrentOnly).toBe(true);

        applyImportedConfig({ latticeBadgeCurrentOnly: false }, [], controls());
        expect(useLatticeSettingsStore.getState().latticeBadgeCurrentOnly).toBe(true);

        applyImportedConfig({ latticeBadgeCurrentOnly: false }, ['latticeBadgeCurrentOnly'], controls());
        expect(useLatticeSettingsStore.getState().latticeBadgeCurrentOnly).toBe(false);
    });

    it('takes the picked side of an incoming theme and keeps the saved other side', () => {
        const saved = dual('saved');
        const incoming = dual('incoming');
        const theme = controls({ customTheme: saved });

        applyImportedConfig({ theme: incoming }, [THEME_DARK_KEY], theme);

        expect(theme.onSaveCustomTheme).toHaveBeenCalledWith({ light: saved.light, dark: incoming.dark });
        expect(theme.onApplyCustomTheme).not.toHaveBeenCalled();
    });

    it('only switches to the custom theme when no side is to be saved', () => {
        const theme = controls({ customTheme: dual('saved') });

        applyImportedConfig({ theme: dual('saved') }, [ACTIVATE_CUSTOM_THEME_KEY], theme);

        expect(theme.onApplyCustomTheme).toHaveBeenCalledTimes(1);
        expect(theme.onSaveCustomTheme).not.toHaveBeenCalled();
    });

    it('hands the song theme switches to the app shell, and no source it does not know', () => {
        const theme = controls();

        applyImportedConfig(
            { songThemeAutoSwitchEnabled: false, songThemeAutoGenerateEnabled: true, themeGenerationSource: 'somewhere' },
            ['songThemeAutoSwitchEnabled', 'songThemeAutoGenerateEnabled', 'themeGenerationSource'],
            theme,
        );

        expect(theme.onToggleSongThemeAutoSwitch).toHaveBeenCalledWith(false);
        expect(theme.onToggleSongThemeAutoGenerate).toHaveBeenCalledWith(true);
        expect(theme.onChangeThemeGenerationSource).not.toHaveBeenCalled();

        applyImportedConfig({ themeGenerationSource: 'cover' }, ['themeGenerationSource'], theme);
        expect(theme.onChangeThemeGenerationSource).toHaveBeenCalledWith('cover');
        applyImportedConfig({ themeGenerationSource: 'fusion' }, ['themeGenerationSource'], theme);
        expect(theme.onChangeThemeGenerationSource).toHaveBeenCalledWith('fusion');
    });
});

describe('buildCurrentConfig', () => {
    it('carries the chosen theme, or none, and the two song theme switches', () => {
        const theme = controls({ aiTheme: dual('ai'), customTheme: dual('custom'), songThemeAutoGenerateEnabled: true });

        expect(buildCurrentConfig(theme, 'ai').theme).toBe(theme.aiTheme);
        expect(buildCurrentConfig(theme, 'custom').theme).toBe(theme.customTheme);
        const bare = buildCurrentConfig(theme, 'none');
        expect(bare.theme).toBeNull();
        expect([bare.songThemeAutoSwitchEnabled, bare.songThemeAutoGenerateEnabled]).toEqual([true, true]);
    });
});
