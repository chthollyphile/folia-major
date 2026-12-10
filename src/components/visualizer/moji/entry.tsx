import React from 'react';
import { LayoutPanelTop } from 'lucide-react';
import { QuickControlToggle } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import MojiSettingsPanel from './MojiSettingsPanel';
import mojiTuning from './tuning';
import type { MojiTuning } from './types';

const VisualizerMoji = React.lazy(() => import('./VisualizerMoji'));

// src/components/visualizer/moji/entry.tsx
// Registers Moji: the song drawn as a VS Code window. The lyric is a TypeScript file typed one
// character at a time on the song's own timing, the caret on the line being sung, with the editor's
// own chrome around it.

export default defineVisualizer({
    mode: 'moji',
    order: 35,
    labelKey: 'ui.visualizerMoji',
    labelFallback: 'Moji',
    previewSeed: 'moji',
    previewStartOffset: 0,
    // Moji：编辑器里一行被逐字打出来的歌词，左边行号，右边光标
    glyph: (
        <>
            <path d="M4 6h3M4 12h4M4 18h3" opacity="0.65" />
            <path d="M11 6h9M11 12h7M11 18h9" />
            <path d="M20 9v6" opacity="0.9" />
        </>
    ),
    command: {
        title: 'Visualizer: Moji',
        description: 'Switch to the Moji code editor style',
        keywords: ['moji', 'code', 'editor', 'typing', 'vscode', '代码', '编辑器', '打字'],
    },
    render: props => <VisualizerMoji {...props} mojiTuning={mojiTuning.read(props.visualizerTunings)} />,
    renderSettingsPanel: props => <MojiSettingsPanel {...props} />,
    renderQuickControls: ({ tuning, onTuningChange, t }: VisualizerQuickControlsProps<MojiTuning>) => (
        <QuickControlToggle
            active={tuning.showChrome}
            label={t('options.mojiShowChrome')}
            onToggle={() => onTuningChange({ showChrome: !tuning.showChrome })}
        >
            <LayoutPanelTop size={14} />
        </QuickControlToggle>
    ),
});
