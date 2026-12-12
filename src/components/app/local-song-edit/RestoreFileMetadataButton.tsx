import { useEffect, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { LOCAL_MUSIC_UPDATED_EVENT, LOCAL_SONGS_PATCHED_EVENT, type LocalSongsPatchedDetail } from '../../../services/localMusicEvents';
import { PanelButton } from '../../panelTab/shell/PanelButton';
import { readAutoMatchedFieldsToRestore, restoreLocalSongToFileMetadata } from './localSongEdit';

// src/components/app/local-song-edit/RestoreFileMetadataButton.tsx
// The file tab's "restore to the file's metadata" for the playing local song. Out of reach while automatic matching
// set nothing of the song; asked again whenever the library says the song (or anything) changed.

type RestoreFileMetadataButtonProps = {
    songId: string;
};

export const RestoreFileMetadataButton = ({ songId }: RestoreFileMetadataButtonProps) => {
    const { t } = useTranslation();
    // Whose answer it is: the one for a song played before stays out of reach until this song's is read.
    const [restorable, setRestorable] = useState<{ songId: string; any: boolean } | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let current = true;
        const check = () => {
            readAutoMatchedFieldsToRestore(songId).then(
                fields => { if (current) setRestorable({ songId, any: fields.length > 0 }); },
                (error: unknown) => console.warn('[LocalSongEdit] Reading what can be restored failed:', error),
            );
        };
        const checkIfThisSong = (event: Event) => {
            if ((event as CustomEvent<LocalSongsPatchedDetail>).detail.songIds.includes(songId)) check();
        };
        check();
        window.addEventListener(LOCAL_MUSIC_UPDATED_EVENT, check);
        window.addEventListener(LOCAL_SONGS_PATCHED_EVENT, checkIfThisSong);
        return () => {
            current = false;
            window.removeEventListener(LOCAL_MUSIC_UPDATED_EVENT, check);
            window.removeEventListener(LOCAL_SONGS_PATCHED_EVENT, checkIfThisSong);
        };
    }, [songId]);

    const canRestore = restorable?.songId === songId && restorable.any;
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
