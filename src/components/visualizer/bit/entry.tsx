import React from 'react';
import { PersonStanding } from 'lucide-react';
import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import { cycleValue, QuickControlChip, QuickControlToggle } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import { BIT_LAYOUT_LABEL_KEYS, BIT_PHOSPHOR_LABEL_KEYS } from './bitLabels';
import bitTuning from './tuning';
import { BIT_LAYOUTS, BIT_PHOSPHORS, BIT_SKATE_THRESHOLD, type BitTuning } from './types';

const VisualizerBit = React.lazy(() => import('./VisualizerBit'));
// 面板也按需加载，和别的样式一样不让设置窗口的模块进 entry 的依赖
const BitSettingsPanel = React.lazy(() => import('./BitSettingsPanel'));

// src/components/visualizer/bit/entry.tsx
// Registers 比特 (Bit), an 8-bit "hacker terminal" laid over the whole stage, half see-through, with a
// WebGL scene behind it. The first (and for now only) scene is 码城: towers of falling code along a diagonal boulevard,
// a PCB-circuit obsidian floor, glyph meteors, chasing pixel orbs and a crew of 8-bit skaters.
export default defineVisualizer({
    mode: 'bit',
    order: 27.5,
    labelKey: 'ui.visualizerBit',
    labelFallback: '比特',
    previewSeed: 'bit',
    previewStartOffset: 0,
    // 比特：一块终端屏，提示符和方块光标
    glyph: (
        <>
            <rect x="3" y="4.5" width="18" height="15" rx="1.5" />
            <path d="M6.5 10l3 2.5-3 2.5" />
            <path d="M12 15h3.5" opacity="0.6" />
        </>
    ),
    command: {
        title: 'Visualizer: Bit',
        description: 'Switch to the Bit 8-bit hacker terminal',
        keywords: ['bit', '8-bit', '8bit', 'terminal', 'hacker', 'matrix', 'pixel', 'code city', '比特', '终端', '黑客', '像素', '码城'],
    },
    // The scene draws its own sky and ground: no shared background under it.
    background: false,
    beatEffects: [{
        id: BEAT_EFFECT_IDS.bitSkaterJump,
        nameKey: 'options.beatEffect_bitSkaterJump',
        descKey: 'options.beatEffect_bitSkaterJumpDesc',
        source: 'beats',
    }],
    beatEffectOnScreen: (_, tunings) => {
        const { skaters, speed } = bitTuning.read(tunings);
        return skaters && speed > BIT_SKATE_THRESHOLD;
    },
    render: props => <VisualizerBit {...props} bitTuning={bitTuning.read(props.visualizerTunings)} />,
    renderSettingsPanel: props => (
        <React.Suspense fallback={null}>
            <BitSettingsPanel {...props} />
        </React.Suspense>
    ),
    renderQuickControls: ({ tuning, onTuningChange, t }: VisualizerQuickControlsProps<BitTuning>) => {
        const layoutLabel = t(BIT_LAYOUT_LABEL_KEYS[tuning.layout]);
        const phosphorLabel = t(BIT_PHOSPHOR_LABEL_KEYS[tuning.phosphor]);
        return (
            <>
                <QuickControlChip
                    label={layoutLabel}
                    title={`${t('options.bitLayout')}: ${layoutLabel}`}
                    onClick={() => onTuningChange({ layout: cycleValue(BIT_LAYOUTS, tuning.layout) })}
                />
                <QuickControlChip
                    label={phosphorLabel}
                    title={`${t('options.bitPhosphor')}: ${phosphorLabel}`}
                    onClick={() => onTuningChange({ phosphor: cycleValue(BIT_PHOSPHORS, tuning.phosphor) })}
                />
                <QuickControlToggle
                    active={tuning.skaters}
                    label={t('options.bitSkaters')}
                    onToggle={() => onTuningChange({ skaters: !tuning.skaters })}
                >
                    <PersonStanding size={14} />
                </QuickControlToggle>
            </>
        );
    },
});
