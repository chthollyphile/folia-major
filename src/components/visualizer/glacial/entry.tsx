import React from 'react';
import { Blend, Palette } from 'lucide-react';
import { QuickControlToggle } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import glacialTuning from './tuning';
import type { GlacialTuning } from './types';

// The glass bends whatever is behind it, so the scene draws its own air and takes no shared background,
// unless it is asked to be see-through.
const VisualizerGlacial = React.lazy(() => import('./VisualizerGlacial'));
// Loaded on demand: it reads the settings store, which itself knows the registry.
const GlacialSettingsPanel = React.lazy(() => import('./GlacialSettingsPanel'));

export default defineVisualizer({
    mode: 'glacial',
    order: 125,
    usesWordSegmentation: true,
    labelKey: 'ui.visualizerGlacial',
    labelFallback: 'Glacial',
    previewSeed: 'glacial',
    previewStartOffset: 1.8,
    background: props => glacialTuning.read(props.visualizerTunings).transparent
        ? props.background
        : { ...props.background, transparent: true },
    showsBackground: tunings => glacialTuning.read(tunings).transparent,
    glyph: (
        <>
            <path d="M12 2v20M3.34 7l17.32 10M3.34 17 20.66 7" />
            <path d="m9 4 3 3 3-3M9 20l3-3 3 3M4 10l3.7-.5L6.5 6M17.5 18l-1.2-3.5L20 14M4 14l3.7.5L6.5 18M17.5 6l-1.2 3.5 3.7.5" />
        </>
    ),
    command: {
        title: 'Visualizer: Glacial',
        description: 'Run through an explosion of ice in stopped time as the lyrics are set in place',
        keywords: ['glacial', 'freeze', 'ice', '3d', '冰凝', '冻结', '冰晶', '穿梭', '时停', '爆炸', 'bullet time'],
    },
    render: props => <VisualizerGlacial {...props} tuning={glacialTuning.read(props.visualizerTunings)} />,
    renderSettingsPanel: props => (
        <React.Suspense fallback={null}>
            <GlacialSettingsPanel {...props} />
        </React.Suspense>
    ),
    renderQuickControls: ({ tuning, onTuningChange, t }: VisualizerQuickControlsProps<GlacialTuning>) => (
        <>
            <QuickControlToggle
                active={tuning.keywordColors}
                label={t('options.glacialKeywordColors')}
                onToggle={() => onTuningChange({ keywordColors: !tuning.keywordColors })}
            >
                <Palette size={14} />
            </QuickControlToggle>
            <QuickControlToggle
                active={tuning.transparent}
                label={t('options.glacialTransparent')}
                onToggle={() => onTuningChange({ transparent: !tuning.transparent })}
            >
                <Blend size={14} />
            </QuickControlToggle>
        </>
    ),
});
