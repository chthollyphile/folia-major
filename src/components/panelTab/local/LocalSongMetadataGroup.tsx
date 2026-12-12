import React from 'react';
import { Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalSongFieldPlan } from '../../../utils/localSongFieldPlan';
import { openLocalSongEditor } from '../../app/local-song-edit/localSongEdit';
import { RestoreFileMetadataButton } from '../../app/local-song-edit/RestoreFileMetadataButton';
import { PanelButton } from '../shell/PanelButton';
import { LocalSongSourceGrid } from './LocalSongSourceGrid';

// src/components/panelTab/local/LocalSongMetadataGroup.tsx
// The local tab's group for the song's title, artists, album and cover: where each comes from, then the two actions on
// them. Matching opens the metadata match window the cover tab's pencils and the "edit current song info" command
// open; the restore, which takes back what automatic matching set, comes last.

type LocalSongMetadataGroupProps = {
    /** The song's library id (getEditableLocalSongId). */
    songId: string;
    sources: LocalSongFieldPlan;
};

export const LocalSongMetadataGroup: React.FC<LocalSongMetadataGroupProps> = ({ songId, sources }) => {
    const { t } = useTranslation();
    return (
        <>
            <LocalSongSourceGrid sources={sources} />
            <div className="flex flex-wrap gap-2 px-1 py-2">
                <PanelButton grow icon={Pencil} aria-haspopup="dialog" onClick={() => openLocalSongEditor(songId)}>
                    {t('localMusic.matchMetadataAction')}
                </PanelButton>
                <RestoreFileMetadataButton songId={songId} />
            </div>
        </>
    );
};

export default LocalSongMetadataGroup;
