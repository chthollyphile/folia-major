import React from 'react';
import { cycleValue, QuickControlChip } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import tuning, { characters, normalizeCharacter, type ClaudeFmTuning } from './tuning';

// One Pixi stage survives track changes so the old scenery can dissolve into the new one.
const ClaudeFm = React.lazy(() => import('./VisualizerClaudeFm'));

const SettingsPanel = React.lazy(() => import('./ClaudeFmSettingsPanel'));

export default defineVisualizer({
    mode: 'claudefm',
    order: 125,
    labelKey: 'ui.visualizerClaudeFm',
    labelFallback: 'Tune',
    previewSeed: 'claudefm',
    previewStartOffset: 0,
    background: false,
    glyph: <path d="M3 6h18v12H3z M7 10l2 2-2 2 M12 14h4" />,
    command: {
        title: 'Visualizer: Tune',
        description: 'Switch to drifting pixel lyrics in animated ASCII scenes',
        keywords: ['tune', '调谐', 'ascii', 'pixel', 'lofi', '像素', '字符画', '电台'],
    },
    render: props => <ClaudeFm {...props} character={normalizeCharacter(tuning.read(props.visualizerTunings).character)} />,
    renderSettingsPanel: props => (
        <React.Suspense fallback={null}>
            <SettingsPanel {...props} />
        </React.Suspense>
    ),
    renderQuickControls: ({ tuning: current, t, onTuningChange }: VisualizerQuickControlsProps<ClaudeFmTuning>) => (
        <QuickControlChip
            title={t('options.claudeFmCharacter')}
            label={t(`options.claudeFmName_${current.character}`)}
            onClick={() => onTuningChange({ character: cycleValue(characters, current.character) })}
        />
    ),
});
