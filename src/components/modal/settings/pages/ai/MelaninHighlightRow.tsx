import React from 'react';
import { useTranslation } from 'react-i18next';
import { useThemeSettingsStore } from '../../../../../stores/useThemeSettingsStore';
import { Row, Slider, type SettingsOptionDef } from '../../kit';

type MelaninRowProps = { option?: SettingsOptionDef };

// Chroma also affects the palette when keyword highlighting is switched off.
export const MelaninChromaRow: React.FC<MelaninRowProps> = ({ option }) => {
    const { t } = useTranslation();
    const value = useThemeSettingsStore(state => state.melaninChromaPercent);
    const setValue = useThemeSettingsStore(state => state.setMelaninChromaPercent);
    return (
        <Row sub={!!option} option={option} label={t('options.melaninChromaPercent')} note={option && t('options.melaninChromaDesc')}>
            <Slider stacked={!option} value={value} min={0} max={100} step={1} onChange={setValue} format={n => `${n}%`} />
        </Row>
    );
};

// The same display limit applies to Melanin themes and saved Malvi colors.
export const MelaninHighlightRow: React.FC<MelaninRowProps> = ({ option }) => {
    const { t } = useTranslation();
    const value = useThemeSettingsStore(state => state.melaninHighlightPercent);
    const setValue = useThemeSettingsStore(state => state.setMelaninHighlightPercent);
    const enabled = useThemeSettingsStore(state => state.aiThemeWordColorsEnabled);
    return (
        <Row sub={!!option} option={option} label={t('options.melaninHighlightPercent')} note={option && t(enabled ? 'options.melaninHighlightDesc' : 'options.melaninHighlightDisabled')}>
            <Slider stacked={!option} value={value} min={0} max={100} step={1} onChange={setValue} format={n => `${n}%`} disabled={!enabled} />
        </Row>
    );
};
