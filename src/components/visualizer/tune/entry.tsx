import React from 'react';
import { cycleValue, QuickControlChip } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import tuning, { characters, normalizeCharacter, type TuneTuning } from './tuning';

// One Pixi stage survives track changes so the old scenery can dissolve into the new one.
const Tune = React.lazy(() => import('./VisualizerTune'));

const SettingsPanel = React.lazy(() => import('./TuneSettingsPanel'));

export default defineVisualizer({
    mode: 'tune',
    order: 125,
    labelKey: 'ui.visualizerTune',
    labelFallback: 'Tune',
    previewSeed: 'tune',
    previewStartOffset: 0,
    background: false,
    // 调谐：上面一行飘过的歌词，下面一个小角色站在地平线上
    glyph: (
        <>
            <path d="M4 6h9" />
            <path d="M15.5 6h4.5" opacity="0.5" />
            <path d="M9.5 11.5h5v4h-5z" />
            <path d="M10.5 15.5v3M13.5 15.5v3" />
            <path d="M3 18.5h4M17 18.5h4" opacity="0.5" />
        </>
    ),
    command: {
        title: 'Visualizer: Tune',
        description: 'Switch to Tune: pixel lyrics drifting over ASCII scenes, with a little character listening along',
        keywords: ['tune', '调谐', 'ascii', 'pixel', 'lofi', '像素', '字符画', '电台'],
    },
    render: props => <Tune {...props} character={normalizeCharacter(tuning.read(props.visualizerTunings).character)} />,
    renderSettingsPanel: props => (
        <React.Suspense fallback={null}>
            <SettingsPanel {...props} />
        </React.Suspense>
    ),
    renderQuickControls: ({ tuning: current, t, onTuningChange }: VisualizerQuickControlsProps<TuneTuning>) => (
        <QuickControlChip
            title={t('options.tuneCharacter')}
            label={t(`options.tuneName_${current.character}`)}
            onClick={() => onTuningChange({ character: cycleValue(characters, current.character) })}
        />
    ),
});
