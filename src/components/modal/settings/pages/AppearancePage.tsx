import React from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { ChosenSceneName } from '../../../scenes/settings/SceneWindow';
import { getVisualizerModeLabel } from '../../../visualizer/registry';
import { usePlayerChromeSettingsStore } from '../../../../stores/usePlayerChromeSettingsStore';
import { openSettings } from '../../../../stores/useSettingsModalStore';
import { useThemeSettingsStore } from '../../../../stores/useThemeSettingsStore';
import { useVisualizerSettingsStore } from '../../../../stores/useVisualizerSettingsStore';
import { Button, Group, Reveal, Row, Segmented, Toggle, Value, option, type SettingsGroupDef, type SettingsOptionDef } from '../kit';
import { settingsAnchorSubview } from '../../../../utils/settingsAnchorModel';
import { MelaninChromaRow, MelaninHighlightRow } from './ai/MelaninHighlightRow';
import { useSettingsPage } from './settingsPageContext';

// src/components/modal/settings/pages/AppearancePage.tsx
// The 外观 page: which lyric animation the player uses, which scene (its window holds each scene's
// settings and sound tracing), light or dark, the colour theme, and how a
// song's own theme is made and applied. The AI provider those themes are generated with is not
// here: it is one connection shared by every AI feature, on the AI service page (pages/AiServicePage).
// The lyric animation workbench and the theme colour editor are the existing overlays; their rows
// here only open them.

const LYRICS: SettingsGroupDef = { id: 'lyricsRenderer', titleKey: 'options.lyricsRenderer' };
const THEME: SettingsGroupDef = { id: 'themePresets', titleKey: 'options.settingsHeadingTheme' };
const SONG_THEME: SettingsGroupDef = { id: 'songTheme', titleKey: 'options.settingsHeadingSongTheme' };

const O = {
    lyricsAnimation: option(LYRICS, 'lyricsAnimationAdjust', 'options.lyricsAnimationAdjust'),
    scene: option(LYRICS, 'scene', 'ui.scene'),
    // Not a row of its own: it lives in the scene window, so a search for it lands on the group with the scene row.
    soundTracing: option(LYRICS, 'soundTracing', 'ui.soundTracing'),
    daylight: option(THEME, 'daylightMode', 'options.daylightMode'),
    preset: option(THEME, 'themePreset', 'options.themePresets'),
    themePark: option(THEME, 'openThemePark', 'options.openThemePark'),
    autoSwitch: option(SONG_THEME, 'autoSwitchSongTheme', 'options.autoSwitchSongTheme'),
    autoGenerate: option(SONG_THEME, 'autoGenerateSongTheme', 'options.autoGenerateSongTheme'),
    chroma: option(SONG_THEME, 'melaninChromaPercent', 'options.melaninChromaPercent'),
    highlight: option(SONG_THEME, 'melaninHighlightPercent', 'options.melaninHighlightPercent'),
    wordColors: option(SONG_THEME, 'songThemeWordColors', 'options.aiThemeWordColors', {
        searchKeys: ['options.settingsHeadingAiThemeDecorations'],
    }),
    source: option(SONG_THEME, 'themeGenerationSource', 'options.themeGenerationSource', {
        searchKeys: ['options.themeGenerationSourceFusion', 'options.themeGenerationSourceFusionDesc', 'options.themeGenerationSourceAi', 'options.themeGenerationSourceCover'],
    }),
    preferCustom: option(SONG_THEME, 'preferCustomTheme', 'options.preferCustomTheme'),

};

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

type DaylightChoice = 'light' | 'dark' | 'system';

const AppearancePage: React.FC = () => {
    const { t } = useTranslation();
    const { themeControls, onOpenVisPlayground, onOpenThemePark, onOpenSceneWindow } = useSettingsPage();
    const { isDaylight, followSystemTheme, setDaylightPreference, setFollowSystemTheme } = useThemeSettingsStore(useShallow(state => ({
        isDaylight: state.isDaylight,
        followSystemTheme: state.followSystemTheme,
        setDaylightPreference: state.setDaylightPreference,
        setFollowSystemTheme: state.setFollowSystemTheme,
    })));
    const visualizerMode = useVisualizerSettingsStore(state => state.visualizerMode);
    const wordColors = useThemeSettingsStore(state => state.aiThemeWordColorsEnabled);
    const setWordColors = useThemeSettingsStore(state => state.handleToggleAiThemeWordColors);
    const randomEnabled = useVisualizerSettingsStore(state => state.randomVisualizerModePerSong);
    const nativeBlurEnabled = usePlayerChromeSettingsStore(state => state.enablePlayerPageNativeBlur);

    return (
        <>
            <Group def={LYRICS} bare>
                {nativeBlurEnabled && <Row notice={t('options.nativeBlurBackgroundNotice')} />}
                <Row option={O.lyricsAnimation} hint={t('options.lyricsRendererDesc')} onClick={onOpenVisPlayground}>
                    <Value>{randomEnabled ? t('ui.visualizerRandom') : getVisualizerModeLabel(visualizerMode, t)}</Value>
                </Row>
                <Row option={O.scene} tag={t('ui.sceneBeta')} onClick={onOpenSceneWindow}>
                    <Value><ChosenSceneName /></Value>
                </Row>
            </Group>

            <Group def={THEME}>
                <Row option={O.daylight} note={t('options.followSystemThemeDesc')}>
                    <Segmented<DaylightChoice>
                        value={followSystemTheme ? 'system' : isDaylight ? 'light' : 'dark'}
                        options={[
                            { value: 'light', label: t('options.daylightModeLight') },
                            { value: 'dark', label: t('options.daylightModeDark') },
                            { value: 'system', label: t('options.daylightModeSystem') },
                        ]}
                        onChange={(choice) => {
                            if (choice === 'system') {
                                setFollowSystemTheme(true);
                            } else {
                                // A light or dark picked by hand also stops following the system.
                                setDaylightPreference(choice === 'light');
                            }
                        }}
                    />
                </Row>
                <Row option={O.preset}>
                    <Segmented
                        value={themeControls.bgMode}
                        options={[
                            { value: 'default', label: t('options.themePresetsDefault') },
                            { value: 'custom', label: t('options.customTheme'), disabled: !themeControls.hasCustomTheme },
                        ]}
                        onChange={mode => (mode === 'custom' ? themeControls.onApplyCustomTheme() : themeControls.onApplyDefaultTheme())}
                    />
                </Row>
                <Row option={O.themePark} onClick={onOpenThemePark} />
            </Group>

            <Group def={SONG_THEME}>
                <Row option={O.autoSwitch} note={t('options.autoSwitchSongThemeDesc')}>
                    <Toggle checked={themeControls.songThemeAutoSwitchEnabled} onChange={themeControls.onToggleSongThemeAutoSwitch} />
                </Row>
                <Reveal when={themeControls.songThemeAutoSwitchEnabled}>
                    <Row
                        sub
                        option={O.autoGenerate}
                        note={t({
                            fusion: 'options.autoGenerateSongThemeFusionDesc',
                            cover: 'options.autoGenerateSongThemeCoverDesc',
                            ai: 'options.autoGenerateSongThemeDesc',
                        }[themeControls.themeGenerationSource])}
                    >
                        <Toggle checked={themeControls.songThemeAutoGenerateEnabled} onChange={themeControls.onToggleSongThemeAutoGenerate} />
                    </Row>
                </Reveal>
                <Row
                    option={O.source}
                    note={themeControls.themeGenerationSource !== 'fusion' && t(themeControls.themeGenerationSource === 'cover'
                        ? 'options.themeGenerationSourceCoverDesc' : 'options.themeGenerationSourceAiDesc')}
                    below={themeControls.themeGenerationSource === 'fusion' && (
                        <p className="text-xs leading-5 text-[color:var(--st-t2)]">{t('options.themeGenerationSourceFusionDesc')}</p>
                    )}
                >
                    <Segmented
                        value={themeControls.themeGenerationSource}
                        options={[
                            { value: 'fusion', label: t('options.themeGenerationSourceFusion') },
                            { value: 'ai', label: t('options.themeGenerationSourceAi'), disabled: themeControls.aiApiKeyStatus !== 'configured' },
                            { value: 'cover', label: t('options.themeGenerationSourceCover') },
                        ]}
                        onChange={themeControls.onChangeThemeGenerationSource}
                    />
                </Row>
                <Reveal when={themeControls.themeGenerationSource !== 'cover'}>
                    <Row sub option={O.wordColors} tag={t('options.settingsHeadingAiThemeDecorations')}
                        hint={themeControls.themeGenerationSource === 'ai' && t('options.melaninFillHint')}
                        note={t('options.melaninQuickAbout')}>
                        <Toggle checked={wordColors} onChange={setWordColors} />
                    </Row>
                    <MelaninHighlightRow option={O.highlight} />
                    <MelaninChromaRow option={O.chroma} />
                </Reveal>
                <Reveal when={themeControls.aiApiKeyStatus === 'missing'}>
                    <Row sub notice={t('options.themeGenerationSourceAiUnavailable')}>
                        <Button onClick={() => openSettings('options', settingsAnchorSubview('electronSettings'), null, 'electronSettings')}>
                            {t('options.configureAiApiKey')}
                        </Button>
                    </Row>
                </Reveal>
                <Row option={O.preferCustom} hint={t('options.preferCustomThemeDesc')}>
                    <Toggle
                        checked={themeControls.isCustomThemePreferred}
                        onChange={themeControls.onToggleCustomThemePreferred}
                        disabled={!themeControls.hasCustomTheme}
                    />
                </Row>
            </Group>
        </>
    );
};

export default AppearancePage;
