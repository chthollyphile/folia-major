import React, { useId } from 'react';
import { Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalSongFieldPlan } from '../../../utils/localSongFieldPlan';
import { openLocalSongEditor } from '../../app/local-song-edit/localSongEdit';
import { RestoreFileMetadataButton } from '../../app/local-song-edit/RestoreFileMetadataButton';
import { PanelButton } from '../shell/PanelButton';
import { LocalSongSourceGrid } from './LocalSongSourceGrid';

// src/components/panelTab/local/LocalSongMetadataGroup.tsx
// The local tab's group for the song's title, artists, album and cover: where each comes from, then the two actions on
// them, under a row name like the tab's other groups (Lyrics, Audio gain). Matching opens the metadata match window the
// cover tab's pencils and the "Match metadata for current song" command (playback-edit-local-song-info) open; the
// restore, which takes back what automatic matching set, comes last.

type LocalSongMetadataGroupProps = {
    /** The song's library id (getEditableLocalSongId). */
    songId: string;
    sources: LocalSongFieldPlan;
};

export const LocalSongMetadataGroup: React.FC<LocalSongMetadataGroupProps> = ({ songId, sources }) => {
    const { t } = useTranslation();
    const labelId = useId();
    return (
        <div role="group" aria-labelledby={labelId}>
            <div id={labelId} className="px-1 pt-1.5 text-sm leading-5">{t('localMusic.infoGroupLabel')}</div>
            <LocalSongSourceGrid sources={sources} />
            <div className="flex flex-wrap gap-2 px-1 py-2">
                <PanelButton grow icon={Pencil} aria-haspopup="dialog" onClick={() => openLocalSongEditor(songId)}>
                    {t('localMusic.matchMetadataAction')}
                </PanelButton>
                <RestoreFileMetadataButton songId={songId} />
            </div>
        </div>
    );
};

export default LocalSongMetadataGroup;
