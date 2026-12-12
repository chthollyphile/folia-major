import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PanelButton } from '../../panelTab/shell/PanelButton';
import { canRestoreLocalSong, restoreLocalSongToFileMetadata, useLocalSongRestorableStore } from './localSongEdit';

// src/components/app/local-song-edit/RestoreFileMetadataButton.tsx
// The file tab's "restore to the file's metadata" for the playing local song. Out of reach while a restore would
// change nothing of the song, and until that is known for it: the answer is the one the command reads, kept up to
// date by watchCurrentLocalSongRestorable (localSongEdit.ts).

type RestoreFileMetadataButtonProps = {
    songId: string;
};

export const RestoreFileMetadataButton = ({ songId }: RestoreFileMetadataButtonProps) => {
    const { t } = useTranslation();
    const canRestore = useLocalSongRestorableStore(state => canRestoreLocalSong(state, songId));
    const [busy, setBusy] = useState(false);

    const restore = async () => {
        setBusy(true);
        try {
            await restoreLocalSongToFileMetadata(songId);
        } finally {
            setBusy(false);
        }
    };

    return (
        <PanelButton
            grow
            icon={Undo2}
            disabled={busy || !canRestore}
            title={canRestore ? t('localMusic.restoreToFileMetadataHint') : t('localMusic.restoreToFileMetadataNothing')}
            onClick={() => { void restore(); }}
        >
            {t('localMusic.restoreToFileMetadata')}
        </PanelButton>
    );
};

export default RestoreFileMetadataButton;
