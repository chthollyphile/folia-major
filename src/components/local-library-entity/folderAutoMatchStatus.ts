import type { LocalSong } from '../../types';
import type { LocalLibraryAssignment } from '../../types/localLibrary';
import type { LocalSongMetadataMatchUpdate } from '../../services/localSongMetadataMatchService';
import {
    getLocalSongFieldsToFill,
    isLocalSongExcludedFromAutoMatch,
    isLocalSongReadyForFieldPlan,
    type LocalSongFieldPlanSettings,
    type LocalSongFillOptions,
} from '../../utils/localSongFieldPlan';

// src/components/local-library-entity/folderAutoMatchStatus.ts
// What the folder batch match says about each song, told apart by what really happened: a gap filled, a match that
// had nothing to add, nothing found. Songs whose answer is known without a search are settled before it, each with its
// own reason: the file already has every switched-on field, the fill never matches the song, its tags are not read yet.
// A song found only by another artist's name (a near candidate) is told apart from one not found: the user may take it.
// A skip reported by the search itself has several causes (switches or sources gone mid-run, a song that changed
// meanwhile) and carries none of them, so it is said without a reason.

export type FolderAutoMatchOutcome =
    | 'filled' | 'nothing-new' | 'near' | 'not-found' | 'failed' | 'skipped'
    | 'nothing-to-fill' | 'passed-over' | 'not-ready';

export type SettledFolderAutoMatchOutcome = Extract<FolderAutoMatchOutcome, 'nothing-to-fill' | 'passed-over' | 'not-ready'>;

/** The outcome of one finished search. */
export const folderAutoMatchOutcome = (update: LocalSongMetadataMatchUpdate): FolderAutoMatchOutcome => {
    switch (update.status) {
        case 'matched':
        case 'matched-cover-failed':
            return update.changed ? 'filled' : 'nothing-new';
        case 'no-match': return update.nearCandidate ? 'near' : 'not-found';
        case 'failed': return 'failed';
        case 'skipped': return 'skipped';
    }
};

/** The answer known without a search, or null when only a search can tell. */
const settledOutcome = (
    song: LocalSong,
    assignment: LocalLibraryAssignment | undefined,
    settings: LocalSongFieldPlanSettings,
    fill: LocalSongFillOptions,
): SettledFolderAutoMatchOutcome | null => {
    // The same songs fillLocalSongMetadataOnline turns away before searching.
    if (isLocalSongExcludedFromAutoMatch(song)) return 'passed-over';
    // The field plan waits for the tags: a search now could fill nothing and would record a miss.
    if (!isLocalSongReadyForFieldPlan(song)) return 'not-ready';
    // The strict fill only fills gaps (and, when asked, the file's cover): with every switched-on field in the file a search could change nothing.
    if (getLocalSongFieldsToFill(song, assignment, settings, fill).length === 0) return 'nothing-to-fill';
    return null;
};

/** Splits the picked songs into those worth a search and those settled without one, in the order picked. */
export const partitionFolderAutoMatchSongs = (
    songs: readonly LocalSong[],
    assignmentBySongId: ReadonlyMap<string, LocalLibraryAssignment>,
    settings: LocalSongFieldPlanSettings,
    fill: LocalSongFillOptions = {},
): { toSearch: LocalSong[]; settled: Array<{ song: LocalSong; outcome: SettledFolderAutoMatchOutcome }> } => {
    const toSearch: LocalSong[] = [];
    const settled: Array<{ song: LocalSong; outcome: SettledFolderAutoMatchOutcome }> = [];
    songs.forEach(song => {
        const outcome = settledOutcome(song, assignmentBySongId.get(song.id), settings, fill);
        if (outcome) settled.push({ song, outcome });
        else toSearch.push(song);
    });
    return { toSearch, settled };
};
