import { create } from 'zustand';
import type { SongResult } from '../../../types';
import i18n from '../../../i18n/config';
import { getLocalSong } from '../../../services/db';
import { getLocalLibraryAssignment } from '../../../services/localLibraryEntityRepository';
import { restoreAutoMatchedMetadata } from '../../../services/localMetadataFill';
import { notifyLocalSongsPatched } from '../../../services/localMusicEvents';
import { usePlaybackStore } from '../../../stores/usePlaybackStore';
import { setStatusMessage } from '../../../stores/useStatusMessageStore';
import { isLocalPlaybackSong } from '../../../utils/appPlaybackGuards';
import { getAutoMatchedFieldsToRestore, type LocalSongPlannedField } from '../../../utils/localSongFieldPlan';

// src/components/app/local-song-edit/localSongEdit.ts
// Editing the playing local song's metadata from the player: the match window opened for it (the cover tab's pencils,
// a command), and the restore of what automatic matching set back to the file's own values (the file tab, a command).
// Both leave the player to follow the record: they raise LOCAL_SONGS_PATCHED_EVENT for the song, and the library
// playback controller refreshes the shown song when it is one of them (playback/start/refreshShownLocalSong.ts).

/**
 * The library id of the song if it is a local song, the only kind these edits apply to; null otherwise. The panel's
 * pencils and restore button and the commands' availability all ask this, so they never disagree.
 */
export const getEditableLocalSongId = (song: SongResult | null | undefined): string | null => (
    isLocalPlaybackSong(song) ? song.localRef.songId : null
);

type LocalSongEditState = {
    /** The song whose match window is open; null while none is. */
    songId: string | null;
};

/** Which local song's match window LocalSongEditHost shows. Only this feature uses it. */
export const useLocalSongEditStore = create<LocalSongEditState>(() => ({ songId: null }));

export const openLocalSongEditor = (songId: string): void => {
    useLocalSongEditStore.setState({ songId });
};

export const closeLocalSongEditor = (): void => {
    useLocalSongEditStore.setState({ songId: null });
};

/** Opens the match window for the playing song; false when it is not a local song. */
export const openCurrentLocalSongEditor = (): boolean => {
    const songId = getEditableLocalSongId(usePlaybackStore.getState().currentSong);
    if (!songId) return false;
    openLocalSongEditor(songId);
    return true;
};

/** The fields of this song a restore would take back, read from its latest record and assignment. */
export const readAutoMatchedFieldsToRestore = async (songId: string): Promise<LocalSongPlannedField[]> => {
    const [song, assignment] = await Promise.all([getLocalSong(songId), getLocalLibraryAssignment(songId)]);
    return song ? getAutoMatchedFieldsToRestore(song, assignment) : [];
};

export type RestoreToFileMetadataResult = 'restored' | 'nothing' | 'failed';

/**
 * Puts the file's own metadata back over what automatic matching set for this song (restoreAutoMatchedMetadata:
 * manual edits stay, the song may be matched again later) and says how it went in a status message. With nothing to
 * take back it writes nothing: the restore would also drop the song from the background fill queue for no reason.
 */
export const restoreLocalSongToFileMetadata = async (songId: string): Promise<RestoreToFileMetadataResult> => {
    try {
        const changed = (await readAutoMatchedFieldsToRestore(songId)).length > 0
            ? await restoreAutoMatchedMetadata([songId])
            : [];
        if (changed.length === 0) {
            setStatusMessage({ type: 'info', text: i18n.t('localMusic.restoreToFileMetadataNothing') });
            return 'nothing';
        }
        notifyLocalSongsPatched(changed);
        setStatusMessage({ type: 'success', text: i18n.t('localMusic.restoreToFileMetadataDone') });
        return 'restored';
    } catch (error) {
        console.warn('[LocalSongEdit] Restoring the file metadata failed:', error);
        setStatusMessage({ type: 'error', text: i18n.t('localMusic.restoreToFileMetadataFailed') });
        return 'failed';
    }
};

/** The restore for the playing song; false when it is not a local song or nothing changed. */
export const restoreCurrentLocalSongToFileMetadata = async (): Promise<boolean> => {
    const songId = getEditableLocalSongId(usePlaybackStore.getState().currentSong);
    if (!songId) return false;
    return (await restoreLocalSongToFileMetadata(songId)) === 'restored';
};
