import React from 'react';
import { Group, type SettingsGroupDef } from '../../modal/settings/kit';
import type { VisualizerSettingsPanelProps } from '../definition';
import { ToggleRow } from '../panelRows';
import type { MojiTuning } from './types';

// src/components/visualizer/moji/MojiSettingsPanel.tsx
// Moji's options: which parts of the editor window are drawn. The window's geometry and palette are
// fixed, so there is nothing to slide.

const MOJI_GROUP: SettingsGroupDef = { id: 'vis-moji', titleKey: 'options.mojiSettings' };

const MojiSettingsPanel: React.FC<VisualizerSettingsPanelProps<MojiTuning>> = ({
    t,
    tuning: mojiTuning,
    onTuningChange,
}) => (
    <Group def={MOJI_GROUP}>
        <ToggleRow
            label={t('options.mojiShowChrome')}
            checked={mojiTuning.showChrome}
            onChange={showChrome => onTuningChange({ showChrome })}
        />
        <ToggleRow
            label={t('options.mojiShowMinimap')}
            checked={mojiTuning.showMinimap}
            onChange={showMinimap => onTuningChange({ showMinimap })}
        />
        <ToggleRow
            label={t('options.mojiShowTerminal')}
            checked={mojiTuning.showTerminal}
            onChange={showTerminal => onTuningChange({ showTerminal })}
        />
    </Group>
);

export default MojiSettingsPanel;
