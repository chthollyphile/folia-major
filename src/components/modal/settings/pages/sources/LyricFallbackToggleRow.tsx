import React from 'react';
import { useTranslation } from 'react-i18next';
import { useLyricFallbackSettingsStore } from '../../../../../stores/useLyricFallbackSettingsStore';
import { Row, Toggle, type SettingsOptionDef } from '../../kit';

// src/components/modal/settings/pages/sources/LyricFallbackToggleRow.tsx
// The master switch of the anonymous lyric fallback as a settings row, with its one line: in the 匿名保底 group of
// Settings → Sources on the desktop, and in the 歌词 page's source group on the web, which has no Sources page.

export const LyricFallbackToggleRow: React.FC<{ option: SettingsOptionDef }> = ({ option }) => {
    const { t } = useTranslation();
    const enabled = useLyricFallbackSettingsStore(state => state.enabled);
    const setEnabled = useLyricFallbackSettingsStore(state => state.handleToggleEnabled);
    return (
        <Row option={option} hint={t('sourcesSettings.fallbackHint')}>
            <Toggle checked={enabled} onChange={setEnabled} />
        </Row>
    );
};

export default LyricFallbackToggleRow;
