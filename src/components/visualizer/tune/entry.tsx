import React from 'react';
import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import { cycleValue, QuickControlChip } from '../../shared/QuickControlChip';
import { defineVisualizer, type VisualizerQuickControlsProps } from '../definition';
import { getShownScene } from './shownScene';
import tuning, { characters, nextScene, type TuneTuning } from './tuning';

// One Pixi stage survives track changes so the old scenery can dissolve into the new one.
const Tune = React.lazy(() => import('./VisualizerTune'));

const SettingsPanel = React.lazy(() => import('./TuneSettingsPanel'));

export default defineVisualizer({
    mode: 'tune',
    // 排在所有样式最前面（商籁是 10）；只是展示顺序，默认样式仍是 DEFAULT_VISUALIZER_MODE（classic）
    order: 5,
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
        keywords: ['tune', '调谐', 'ascii', 'pixel', 'lofi', '像素', '字符画'],
    },
    // 角色随拍：点头、踏步、跳都踩在 beat_this 的拍点上；没有节拍表时按低音起音估拍子（mood.ts）
    beatEffects: [
        {
            id: BEAT_EFFECT_IDS.tuneActorBeat,
            nameKey: 'options.beatEffect_tuneActorBeat',
            descKey: 'options.beatEffect_tuneActorBeatDesc',
            source: 'beats',
        },
    ],
    render: props => <Tune {...props} {...tuning.read(props.visualizerTunings)} />,
    renderSettingsPanel: props => (
        <React.Suspense fallback={null}>
            <SettingsPanel {...props} />
        </React.Suspense>
    ),
    renderQuickControls: ({ tuning: current, t, onTuningChange }: VisualizerQuickControlsProps<TuneTuning>) => (
        <>
            <QuickControlChip
                title={t('options.tuneCharacter')}
                label={t(`options.tuneName_${current.character}`)}
                onClick={() => onTuningChange({ character: cycleValue(characters, current.character) })}
            />
            {/* 点一下换下一个场景：从「自动」出发换到正在画的那个的下一个，最后一个之后回到「自动」 */}
            <QuickControlChip
                title={`${t('options.tuneSceneNext')}: ${t(`options.tuneScene_${current.scene}`)}`}
                label={t(`options.tuneScene_${current.scene}`)}
                onClick={() => onTuningChange({ scene: nextScene(current.scene, getShownScene()) })}
            />
        </>
    ),
});
