import React from 'react';
import { useTranslation } from 'react-i18next';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import { Group, Row, Segmented, type SettingsOptionDef } from '../kit';
import FolderWatchGroup from './localLibrary/FolderWatchGroup';
import IgnoreRulesGroup from './localLibrary/IgnoreRulesGroup';
import OnlineFillGroup from './localLibrary/OnlineFillGroup';
import { LYRICS, O } from './localLibrary/options';

// src/components/modal/settings/pages/LocalLibraryPage.tsx
// The 本地曲库 page: what an online match may fill in on a local song and the background fill, whether a local
// song's own lyric file or the online lyrics come first, the watch on imported folders, and the .foliaignore rules
// and app-ignored subfolders of each imported folder. Each group is its own file under localLibrary/.

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const LyricsGroup: React.FC = () => {
    const { t } = useTranslation();
    const localPriority = useLyricSettingsStore(state => state.localLyricsPriority);
    const setLocalPriority = useLyricSettingsStore(state => state.handleSetLocalLyricsPriority);

    return (
        <Group def={LYRICS}>
            <Row
                option={O.localPriority}
                hint={t(localPriority === 'local' ? 'options.localLyricsPriorityLocalDesc' : 'options.localLyricsPriorityOnlineDesc')}
                note={t('options.localLyricsPriorityDesc')}
            >
                <Segmented
                    value={localPriority}
                    options={[
                        { value: 'local', label: t('options.localLyricsPriorityLocal') },
                        { value: 'online', label: t('options.localLyricsPriorityOnline') },
                    ]}
                    onChange={setLocalPriority}
                />
            </Row>
        </Group>
    );
};

const LocalLibraryPage: React.FC = () => (
    <>
        <OnlineFillGroup />
        <LyricsGroup />
        <FolderWatchGroup />
        <IgnoreRulesGroup />
    </>
);

export default LocalLibraryPage;
