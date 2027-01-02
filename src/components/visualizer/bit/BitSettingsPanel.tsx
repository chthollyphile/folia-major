import React from 'react';
import { Chips, Group, Row, Segmented, type SettingsGroupDef } from '../../modal/settings/kit';
import type { VisualizerSettingsPanelProps } from '../definition';
import { percent, SliderRow, times, ToggleRow } from '../panelRows';
import {
    BIT_EFFECT_LABEL_KEYS,
    BIT_FONT_LABEL_KEYS,
    BIT_LAYOUT_LABEL_KEYS,
    BIT_PHOSPHOR_LABEL_KEYS,
    BIT_TRANSITION_LABEL_KEYS,
} from './bitLabels';
import { BIT_PALETTES } from './bitPalette';
import {
    BIT_EFFECTS,
    BIT_FONTS,
    BIT_LAYOUTS,
    BIT_LIMITS,
    BIT_PHOSPHORS,
    BIT_TRANSITIONS,
    type BitEffect,
    type BitFont,
    type BitLayout,
    type BitNumberKey,
    type BitPhosphor,
    type BitTuning,
} from './types';

// src/components/visualizer/bit/BitSettingsPanel.tsx
// 比特的参数面板，三组：终端屏（版式、字的动效、换句动画、字体、磷光色）、码城（滑冰小人、推进速度、地面电路）、
// 画面（屏底遮罩、辉光）。滑块遵循歌词样式窗口的草稿 / 松手提交语义。

const SCREEN_GROUP: SettingsGroupDef = { id: 'vis-bit-screen', titleKey: 'options.bitScreenSection' };
const SCENE_GROUP: SettingsGroupDef = { id: 'vis-bit-scene', titleKey: 'options.bitSceneSection' };
const LOOK_GROUP: SettingsGroupDef = { id: 'vis-bit-look', titleKey: 'options.bitLookSection' };

type SliderSpec = [key: BitNumberKey, labelKey: string, format: (value: number) => string, noteKey?: string];

const SCENE_SLIDERS: SliderSpec[] = [
    ['speed', 'options.bitSpeed', times],
    ['circuit', 'options.bitCircuit', times],
];
const LOOK_SLIDERS: SliderSpec[] = [
    ['mask', 'options.bitMask', percent, 'options.bitMaskHint'],
    ['bloom', 'options.bitBloom', times],
];

/** 磷光色选项前面的小色块。 */
const Swatch: React.FC<{ color: string }> = ({ color }) => (
    <span className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: color, boxShadow: `0 0 6px ${color}` }} />
);

const BitSettingsPanel: React.FC<VisualizerSettingsPanelProps<BitTuning>> = ({
    t,
    tuning,
    onTuningChange,
    onSliderPointerDown,
    onSliderCommit,
}) => {
    const renderSlider = ([key, labelKey, format, noteKey]: SliderSpec) => (
        <SliderRow
            key={key}
            label={t(labelKey)}
            note={noteKey && t(noteKey)}
            value={tuning[key]}
            min={BIT_LIMITS[key].min}
            max={BIT_LIMITS[key].max}
            step={0.01}
            format={format}
            onChange={value => onTuningChange({ [key]: value })}
            onDragStart={onSliderPointerDown}
            onDragEnd={onSliderCommit}
        />
    );
    // 逐字扫描版式只用扫描类动效（types.ts 的 resolveBitEffect）
    const sweepOnly = tuning.layout === 'karaoke';

    return (
        <>
            <Group def={SCREEN_GROUP}>
                <Row label={t('options.bitLayout')}>
                    <Segmented<BitLayout>
                        value={tuning.layout}
                        options={BIT_LAYOUTS.map(value => ({ value, label: t(BIT_LAYOUT_LABEL_KEYS[value]) }))}
                        onChange={layout => onTuningChange({ layout })}
                    />
                </Row>
                <Row label={t('options.bitEffect')} note={sweepOnly ? t('options.bitEffectHint') : undefined}>
                    <Segmented<BitEffect>
                        value={tuning.effect}
                        options={BIT_EFFECTS.map(value => ({
                            value,
                            label: t(BIT_EFFECT_LABEL_KEYS[value]),
                            disabled: sweepOnly && (value === 'scramble' || value === 'type'),
                        }))}
                        onChange={effect => onTuningChange({ effect })}
                    />
                </Row>
                <Row label={t('options.bitTransition')} note={t('options.bitTransitionHint')}>
                    <Chips
                        items={BIT_TRANSITIONS.map(value => {
                            const checked = tuning.transitions.includes(value);
                            return {
                                id: `vis-bit-transition-${value}`,
                                label: t(BIT_TRANSITION_LABEL_KEYS[value]),
                                checked,
                                // 至少留一种：最后一个勾着的点不掉
                                disabled: checked && tuning.transitions.length === 1,
                                onChange: (on: boolean) => onTuningChange({
                                    transitions: BIT_TRANSITIONS.filter(option => (option === value ? on : tuning.transitions.includes(option))),
                                }),
                            };
                        })}
                    />
                </Row>
                <Row label={t('options.bitFont')} note={t('options.bitFontHint')}>
                    <Segmented<BitFont>
                        value={tuning.font}
                        options={BIT_FONTS.map(value => ({ value, label: t(BIT_FONT_LABEL_KEYS[value]) }))}
                        onChange={font => onTuningChange({ font })}
                    />
                </Row>
                <Row label={t('options.bitPhosphor')}>
                    <Segmented<BitPhosphor>
                        value={tuning.phosphor}
                        options={BIT_PHOSPHORS.map(value => ({
                            value,
                            label: t(BIT_PHOSPHOR_LABEL_KEYS[value]),
                            icon: <Swatch color={BIT_PALETTES[value].accent} />,
                        }))}
                        onChange={phosphor => onTuningChange({ phosphor })}
                    />
                </Row>
            </Group>

            <Group def={SCENE_GROUP}>
                <ToggleRow
                    label={t('options.bitSkaters')}
                    checked={tuning.skaters}
                    onChange={skaters => onTuningChange({ skaters })}
                />
                {SCENE_SLIDERS.map(renderSlider)}
            </Group>

            <Group def={LOOK_GROUP}>
                {LOOK_SLIDERS.map(renderSlider)}
            </Group>
        </>
    );
};

export default BitSettingsPanel;
