import { create } from 'zustand';
import type { SongResult } from '../../../types';
import i18n from '../../../i18n/config';
import { getLocalSong } from '../../../services/db';
import { getLocalLibraryAssignment } from '../../../services/localLibraryEntityRepository';
import { restoreAutoMatchedMetadata } from '../../../services/localMetadataFill';
import {
    LOCAL_MUSIC_UPDATED_EVENT,
    LOCAL_SONG_MATCH_STORED_EVENT,
    LOCAL_SONGS_PATCHED_EVENT,
    notifyLocalSongsPatched,
    type LocalSongsPatchedDetail,
} from '../../../services/localMusicEvents';
import { usePlaybackStore } from '../../../stores/usePlaybackStore';
import { setStatusMessage } from '../../../stores/useStatusMessageStore';
import { isLocalPlaybackSong } from '../../../utils/appPlaybackGuards';
import { isLocalSongRestorableToFile } from '../../../utils/localSongFieldPlan';

// src/components/app/local-song-edit/localSongEdit.ts
// Editing the playing local song's metadata from the player: the match window opened for it (the cover tab's pencils,
// a command), and the restore of what automatic matching set back to the file's own values (the file tab, a command).
// Both leave the player to follow the record: they raise LOCAL_SONGS_PATCHED_EVENT for the song, and the library
// playback controller refreshes the shown song when it is one of them (playback/start/refreshShownLocalSong.ts).
// Whether the playing song has anything to restore is read here once, kept in a small store and read by the file
// tab's button and the command alike (watchCurrentLocalSongRestorable).

/**
 * The library id of the song if it is a local song, the only kind these edits apply to; null otherwise. The panel's
 * pencils and restore button and both commands ask this first, so they never disagree on which song it is.
 */
export const getEditableLocalSongId = (song: SongResult | null | undefined): string | null => (
    // isLocalPlaybackSong also lets through a song marked isLocal without a localRef, though its type says localRef is
    // there: such a song gives no id instead of throwing.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- the guard's type claims more than it checks
    isLocalPlaybackSong(song) ? song.localRef?.songId ?? null : null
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

/**
 * Whether a restore would change this song, read from its latest record and assignment: a field to take back, or only
 * a stored automatic match to forget (isLocalSongRestorableToFile).
 */
export const readLocalSongRestorable = async (songId: string): Promise<boolean> => {
    const [song, assignment] = await Promise.all([getLocalSong(songId), getLocalLibraryAssignment(songId)]);
    return song ? isLocalSongRestorableToFile(song, assignment) : false;
};

type LocalSongRestorableState = {
    /** The song the answer is for: the playing local song, or null while none plays. */
    songId: string | null;
    /** Whether a restore would change it; null until its answer is read. */
    canRestore: boolean | null;
};

/** Whether the playing local song has anything to restore. Only this feature uses it. */
export const useLocalSongRestorableStore = create<LocalSongRestorableState>(() => ({ songId: null, canRestore: null }));

/** Whether the answer in the store says this song can be restored (false while it is another song's or not read yet). */
export const canRestoreLocalSong = (state: LocalSongRestorableState, songId: string): boolean => (
    state.songId === songId && state.canRestore === true
);

/** Whether the playing song is a local one with something to restore: the command's availability. */
export const canRestoreCurrentLocalSong = (): boolean => {
    const songId = getEditableLocalSongId(usePlaybackStore.getState().currentSong);
    return songId !== null && canRestoreLocalSong(useLocalSongRestorableStore.getState(), songId);
};

let restorableChecksBegun = 0;

/**
 * Reads again whether the playing song has anything to restore. Another song's answer is dropped at once (nothing is
 * offered for the new song until its own is read), and only the latest check writes.
 */
export const checkCurrentLocalSongRestorable = async (): Promise<void> => {
    const songId = getEditableLocalSongId(usePlaybackStore.getState().currentSong);
    const check = ++restorableChecksBegun;
    if (useLocalSongRestorableStore.getState().songId !== songId) {
        useLocalSongRestorableStore.setState({ songId, canRestore: null });
    }
    if (!songId) return;
    try {
        const canRestore = await readLocalSongRestorable(songId);
        if (check === restorableChecksBegun) useLocalSongRestorableStore.setState({ songId, canRestore });
    } catch (error) {
        console.warn('[LocalSongEdit] Reading what can be restored failed:', error);
    }
};

/**
 * Keeps the store's answer for the playing song: read when another song plays, when the library changed
 * (LOCAL_MUSIC_UPDATED_EVENT), when this song's record was patched (LOCAL_SONGS_PATCHED_EVENT) and when the
 * background fill stored a match for it that changed nothing shown (LOCAL_SONG_MATCH_STORED_EVENT). Started once by
 * LocalSongEditHost, which is mounted with the app's dialogs; returns the stop.
 */
export const watchCurrentLocalSongRestorable = (): (() => void) => {
    let playingId = getEditableLocalSongId(usePlaybackStore.getState().currentSong);
    const check = () => { void checkCurrentLocalSongRestorable(); };
    const unsubscribe = usePlaybackStore.subscribe((state) => {
        const songId = getEditableLocalSongId(state.currentSong);
        if (songId === playingId) return;
        playingId = songId;
        check();
    });
    const checkIfPlaying = (event: Event) => {
        if (playingId && (event as CustomEvent<LocalSongsPatchedDetail>).detail.songIds.includes(playingId)) check();
    };
    window.addEventListener(LOCAL_MUSIC_UPDATED_EVENT, check);
    window.addEventListener(LOCAL_SONGS_PATCHED_EVENT, checkIfPlaying);
    window.addEventListener(LOCAL_SONG_MATCH_STORED_EVENT, checkIfPlaying);
    check();
    return () => {
        unsubscribe();
        window.removeEventListener(LOCAL_MUSIC_UPDATED_EVENT, check);
        window.removeEventListener(LOCAL_SONGS_PATCHED_EVENT, checkIfPlaying);
        window.removeEventListener(LOCAL_SONG_MATCH_STORED_EVENT, checkIfPlaying);
    };
};

export type RestoreToFileMetadataResult = 'restored' | 'nothing' | 'failed';

/**
 * Puts the file's own metadata back over what automatic matching set for this song and forgets the match it took
 * (restoreAutoMatchedMetadata: manual edits stay, the song is matched again only when the user asks or the file
 * changes), and says how it went in a status message. A song whose only change is the forgotten match counts as
 * restored. With nothing to do it writes nothing: the restore would also drop the song from the background fill queue
 * for no reason.
 */
export const restoreLocalSongToFileMetadata = async (songId: string): Promise<RestoreToFileMetadataResult> => {
    try {
        const changed = await readLocalSongRestorable(songId)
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

/**
 * The restore for the playing song; false when it is not a local song or nothing changed. Run even where the store
 * has no answer yet: restoreLocalSongToFileMetadata asks the record itself.
 */
export const restoreCurrentLocalSongToFileMetadata = async (): Promise<boolean> => {
    const songId = getEditableLocalSongId(usePlaybackStore.getState().currentSong);
    if (!songId) return false;
    return (await restoreLocalSongToFileMetadata(songId)) === 'restored';
};
