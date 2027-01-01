import React from 'react';
import { ArrowUpDown, Blend, Snowflake } from 'lucide-react';
import { Group } from '../../modal/settings/kit';
import { QuickControlToggle } from '../../shared/QuickControlChip';
import { percent, SliderRow, ToggleRow } from '../panelRows';
import miroTuning, { type MiroTuning } from './tuning';
import { defineVisualizer, type VisualizerQuickControlsProps, type VisualizerSettingsPanelProps } from '../definition';

// 米偌的纸面和波纹跟着歌词时间一起走。
const VisualizerMiro = React.lazy(() => import('./VisualizerMiro'));

export default defineVisualizer({
    mode: 'miro',
    order: 29.25,
    labelKey: 'ui.visualizerMiro',
    labelFallback: 'Miro',
    previewSeed: 'miro',
    previewStartOffset: 0,
    glyph: (
        <>
            <path d="M3 15Q8 11 12 14T21 10M3 18Q8 14 12 17T21 13" />
            <path d="M6 10l1-3 5-5 2 2-5 5z" />
        </>
    ),
    command: {
        title: 'Visualizer: Miro',
        description: 'Handwritten lyrics over flowing lines',
        keywords: ['paper', 'handwriting', '米偌', '手写', '纸张'],
    },
    background: props => miroTuning.read(props.visualizerTunings).transparent
        ? props.background
        : { ...props.background, transparent: true },
    showsBackground: tunings => miroTuning.read(tunings).transparent,
    render: props => <VisualizerMiro {...props} tuning={miroTuning.read(props.visualizerTunings)} />,
    renderQuickControls: ({ tuning, onTuningChange, t }: VisualizerQuickControlsProps<MiroTuning>) => (
        <>
            <QuickControlToggle active={tuning.snowNight} label={t('options.miroSnowNight')}
                onToggle={() => onTuningChange({ snowNight: !tuning.snowNight })}>
                <Snowflake size={14} />
            </QuickControlToggle>
            <QuickControlToggle active={tuning.swapTranslation} label={t('options.miroSwapTranslation')}
                onToggle={() => onTuningChange({ swapTranslation: !tuning.swapTranslation })}>
                <ArrowUpDown size={14} />
            </QuickControlToggle>
            <QuickControlToggle
                active={tuning.transparent}
                label={t('options.miroTransparent')}
                onToggle={() => onTuningChange({ transparent: !tuning.transparent })}
            >
                <Blend size={14} />
            </QuickControlToggle>
        </>
    ),
    renderSettingsPanel: ({ tuning, onTuningChange, t, onSliderPointerDown, onSliderCommit }: VisualizerSettingsPanelProps<MiroTuning>) => (
        <Group def={{ id: 'vis-miro-paper', titleKey: 'ui.visualizerMiro' }}>
            <ToggleRow label={t('options.miroSnowNight')} note={t('options.miroSnowNightHint')}
                checked={tuning.snowNight} onChange={snowNight => onTuningChange({ snowNight })} />
            <ToggleRow label={t('options.miroSwapTranslation')} note={t('options.miroSwapTranslationHint')}
                checked={tuning.swapTranslation} onChange={swapTranslation => onTuningChange({ swapTranslation })} />
            <ToggleRow label={t('options.miroTransparent')} note={t('options.miroTransparentHint')}
                checked={tuning.transparent} onChange={transparent => onTuningChange({ transparent })} />
            <ToggleRow label={t('options.miroKeywordColors')}
                checked={tuning.keywordColors} onChange={keywordColors => onTuningChange({ keywordColors })} />
            <SliderRow disabled={tuning.snowNight} label={t('options.miroThemeColorMix')} note={t('options.miroThemeColorMixHint')}
                value={tuning.themeColorMix} min={0} max={1} step={0.01} format={percent}
                onChange={themeColorMix => onTuningChange({ themeColorMix })}
                onDragStart={onSliderPointerDown} onDragEnd={onSliderCommit} />
        </Group>
    ),
});
