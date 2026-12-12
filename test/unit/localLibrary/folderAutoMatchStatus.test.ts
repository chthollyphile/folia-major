import { describe, expect, it } from 'vitest';
import { folderAutoMatchOutcome, partitionFolderAutoMatchSongs } from '../../../src/components/local-library-entity/folderAutoMatchStatus';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';

// test/unit/localLibrary/folderAutoMatchStatus.test.ts
// The folder batch match tells songs apart by what really happened: a match that filled a gap, one that only confirmed
// what the file says, a song with nothing missing (never searched), nothing found.

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const song = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: 'Name Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    ...patch,
});

const tagged = (id: string, patch: Partial<LocalSong> = {}) => song(id, {
    title: 'Tag Title',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag'], artistSource: 'embedded', albumName: 'Album' },
    localCoverAssetId: `sha256:${'c'.repeat(64)}`,
    ...patch,
});

describe('folder auto match status', () => {
    it('tells a filled gap from a match that had nothing to add', () => {
        expect(folderAutoMatchOutcome({ songId: 'a', status: 'matched', changed: true })).toBe('filled');
        expect(folderAutoMatchOutcome({ songId: 'a', status: 'matched-cover-failed', changed: true })).toBe('filled');
        expect(folderAutoMatchOutcome({ songId: 'a', status: 'matched', changed: false })).toBe('nothing-new');
        expect(folderAutoMatchOutcome({ songId: 'a', status: 'no-match' })).toBe('not-found');
        expect(folderAutoMatchOutcome({ songId: 'a', status: 'failed' })).toBe('failed');
        expect(folderAutoMatchOutcome({ songId: 'a', status: 'skipped' })).toBe('skipped');
    });

    it('searches only songs with a switched-on gap, and those the fill reports on itself', () => {
        const { toSearch, complete } = partitionFolderAutoMatchSongs([
            song('from-name'),
            tagged('complete'),
            tagged('instrumental', { markedPureMusic: true }),
            song('unread', { embeddedMetadataVersion: undefined }),
        ], new Map(), ALL_ON);

        expect(toSearch.map(item => item.id)).toEqual(['from-name', 'instrumental', 'unread']);
        expect(complete.map(item => item.id)).toEqual(['complete']);
    });

    it('counts a gap only for a switch that is on', () => {
        // Tagged but without a cover: a gap only while the cover switch is on.
        const noCover = tagged('no-cover', { localCoverAssetId: undefined });
        expect(partitionFolderAutoMatchSongs([noCover], new Map(), ALL_ON).toSearch).toHaveLength(1);
        expect(partitionFolderAutoMatchSongs([noCover], new Map(), { ...ALL_ON, autoMatchCover: false }).complete).toHaveLength(1);
    });
});
