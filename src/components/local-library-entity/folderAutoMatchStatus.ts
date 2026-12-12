import type { LocalSong } from '../../types';
import type { LocalLibraryAssignment } from '../../types/localLibrary';
import type { LocalSongMetadataMatchUpdate } from '../../services/localSongMetadataMatchService';
import { getLocalSongFieldsToFill, isLocalSongReadyForFieldPlan, type LocalSongFieldPlanSettings } from '../../utils/localSongFieldPlan';

// src/components/local-library-entity/folderAutoMatchStatus.ts
// What the folder batch match says about each song, told apart by what really happened: a gap filled, a match that
// had nothing to add, a song whose file already has every switched-on field (not searched at all), nothing found.

export type FolderAutoMatchOutcome = 'filled' | 'nothing-new' | 'nothing-to-fill' | 'not-found' | 'failed' | 'skipped';

/** The outcome of one finished search. */
export const folderAutoMatchOutcome = (update: LocalSongMetadataMatchUpdate): FolderAutoMatchOutcome => {
    switch (update.status) {
        case 'matched':
        case 'matched-cover-failed':
            return update.changed ? 'filled' : 'nothing-new';
        case 'no-match': return 'not-found';
        case 'failed': return 'failed';
        case 'skipped': return 'skipped';
    }
};

/**
 * Splits the picked songs into those worth a search and those whose file already has every switched-on field: the
 * strict fill only fills gaps, so searching those could change nothing. A song whose tags are not read yet is searched,
 * and so is one the fill passes over by itself (instrumental, matched by hand): it reports it as skipped.
 */
export const partitionFolderAutoMatchSongs = (
    songs: readonly LocalSong[],
    assignmentBySongId: ReadonlyMap<string, LocalLibraryAssignment>,
    settings: LocalSongFieldPlanSettings,
): { toSearch: LocalSong[]; complete: LocalSong[] } => {
    const toSearch: LocalSong[] = [];
    const complete: LocalSong[] = [];
    songs.forEach(song => {
        const hasGap = !isLocalSongReadyForFieldPlan(song)
            || song.markedPureMusic
            || song.onlineMetadata?.matchMode === 'manual'
            || getLocalSongFieldsToFill(song, assignmentBySongId.get(song.id), settings).length > 0;
        (hasGap ? toSearch : complete).push(song);
    });
    return { toSearch, complete };
};
