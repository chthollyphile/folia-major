import { useEffect, useState } from 'react';
import type { LocalSong } from '../../../types';
import type { LocalLibraryAssignment } from '../../../types/localLibrary';
import { getLocalSong } from '../../../services/db';
import { getLocalLibraryAssignment } from '../../../services/localLibraryEntityRepository';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '../../../services/localMusicEvents';
import { useThemeSettingsStore } from '../../../stores/useThemeSettingsStore';
import { LocalSongMetadataMatchDialog } from '../../modal/LocalSongMetadataMatchDialog';
import { closeLocalSongEditor, useLocalSongEditStore } from './localSongEdit';

// src/components/app/local-song-edit/LocalSongEditHost.tsx
// The match window of a local song opened from the player (the cover tab's pencils, the command), mounted once with
// the app's dialogs. It reads the song's latest record when it opens, and after a change tells the library views and
// the player (which refreshes the song if it still plays) to read it again.

type OpenSong = { song: LocalSong; assignment?: LocalLibraryAssignment };

export const LocalSongEditHost = () => {
    const songId = useLocalSongEditStore(state => state.songId);
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const [open, setOpen] = useState<OpenSong | null>(null);

    useEffect(() => {
        setOpen(null);
        if (!songId) return;
        let current = true;
        Promise.all([getLocalSong(songId), getLocalLibraryAssignment(songId)]).then(
            ([song, assignment]) => {
                if (!current) return;
                // The song left the library meanwhile: there is nothing to edit.
                if (song) setOpen({ song, assignment });
                else closeLocalSongEditor();
            },
            (error: unknown) => {
                console.warn('[LocalSongEdit] Reading the song to edit failed:', error);
                if (current) closeLocalSongEditor();
            },
        );
        return () => { current = false; };
    }, [songId]);

    if (!open || open.song.id !== songId) return null;
    return (
        <LocalSongMetadataMatchDialog
            song={open.song}
            assignment={open.assignment}
            isDaylight={isDaylight}
            onClose={closeLocalSongEditor}
            onChanged={() => {
                notifyLocalMusicUpdated();
                notifyLocalSongsPatched([open.song.id]);
                return Promise.resolve();
            }}
        />
    );
};

export default LocalSongEditHost;
