import React from 'react';
import { Group, type SettingsGroupDef } from '../../modal/settings/kit';
import type { VisualizerSettingsPanelProps } from '../definition';
import { SliderRow, times, ToggleRow } from '../panelRows';
import LyricRenderQualityRows from '../renderQuality/LyricRenderQualityRows';
import { GLACIAL_LIMITS, type GlacialBooleanKey, type GlacialNumberKey, type GlacialTuning } from './types';

// The style's own settings: what is in the picture, the camera, colour and sound, and the resolution.

const SCENE_GROUP: SettingsGroupDef = { id: 'vis-glacial-scene', titleKey: 'options.glacialSceneSection' };
const CAMERA_GROUP: SettingsGroupDef = { id: 'vis-glacial-camera', titleKey: 'options.glacialCameraSection' };
const LOOK_GROUP: SettingsGroupDef = { id: 'vis-glacial-look', titleKey: 'options.glacialLookSection' };
const RENDER_GROUP: SettingsGroupDef = { id: 'vis-glacial-render', titleKey: 'options.lyricRenderSection' };

type Spec<K> = [key: K, labelKey: string, noteKey?: string];

const SCENE: Spec<GlacialBooleanKey>[] = [
    ['cloud', 'options.glacialCloud'],
    ['debris', 'options.glacialDebris'],
    ['sparks', 'options.glacialSparks'],
    ['runner', 'options.glacialRunner'],
    ['sculptures', 'options.glacialSculptures', 'options.glacialSculpturesHint'],
    ['transparent', 'options.glacialTransparent', 'options.glacialTransparentHint'],
];
const CAMERA: Spec<GlacialNumberKey>[] = [
    ['cameraFollow', 'options.glacialCameraFollow', 'options.glacialCameraFollowHint'],
    ['cameraShake', 'options.glacialCameraShake', 'options.glacialCameraShakeHint'],
];
const LOOK: Spec<GlacialNumberKey>[] = [
    ['response', 'options.glacialResponse', 'options.glacialResponseHint'],
    ['dispersion', 'options.glacialDispersion'],
];

const GlacialSettingsPanel: React.FC<VisualizerSettingsPanelProps<GlacialTuning>> = ({
    t, tuning, onTuningChange, onSliderPointerDown, onSliderCommit,
}) => {
    const slider = ([key, labelKey, noteKey]: Spec<GlacialNumberKey>) => (
        <SliderRow
            key={key}
            label={t(labelKey)}
            note={noteKey && t(noteKey)}
            value={tuning[key]}
            min={GLACIAL_LIMITS[key].min}
            max={GLACIAL_LIMITS[key].max}
            step={0.05}
            format={times}
            onChange={value => onTuningChange({ [key]: value })}
            onDragStart={onSliderPointerDown}
            onDragEnd={onSliderCommit}
        />
    );
    const toggle = ([key, labelKey, noteKey]: Spec<GlacialBooleanKey>) => (
        <ToggleRow
            key={key}
            label={t(labelKey)}
            note={noteKey && t(noteKey)}
            checked={tuning[key]}
            onChange={value => onTuningChange({ [key]: value })}
        />
    );
    return (
        <>
            <Group def={SCENE_GROUP}>{SCENE.map(toggle)}</Group>
            <Group def={CAMERA_GROUP}>{CAMERA.map(slider)}</Group>
            <Group def={LOOK_GROUP}>
                {toggle(['keywordColors', 'options.glacialKeywordColors', 'options.glacialKeywordColorsHint'])}
                {LOOK.map(slider)}
            </Group>
            <Group def={RENDER_GROUP}>
                <LyricRenderQualityRows
                    value={tuning.render}
                    onChange={patch => onTuningChange({ render: { ...tuning.render, ...patch } })}
                    antialias={false}
                />
            </Group>
        </>
    );
};

export default GlacialSettingsPanel;
