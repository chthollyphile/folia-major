import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '@/services/appDatabase';
import { assignImportedSongs } from '@/services/localLibraryCatalogService';
import { enqueueLocalMetadataFill, prioritizeLocalMetadataFill, resetLocalMetadataFill } from '@/services/localMetadataFill';
import { getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';
import type { LocalSong } from '@/types';

// test/unit/localLibrary/onlineMetadataSearchPriority.test.ts
// The metadata fill searches at the background priority at the anonymous fallback's gate, the songs put at the front
// (about to play) as much as the others: the gate times a prefetch call from when it is made, its wait included, so
// behind a busy fill it would time out and count as the song's failure. Only their turn in the fill is earlier.

vi.mock('@/utils/lyrics/lyricMatchSources', () => ({ getLyricSourceAccess: vi.fn() }));
vi.mock('@/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));
vi.mock('@/services/coverCache', () => ({ removeCachedCover: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));

const fromFileName = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: `Title ${id}`,
    titleOrigin: 'import',
    importedMetadata: { title: `Title ${id}`, titleSource: 'filename', artistNames: ['Artist'], artistSource: 'filename' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

describe('metadata fill search priority', () => {
    const searched: string[] = [];

    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        searched.length = 0;
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true });
        vi.mocked(getLyricSourceAccess).mockReset();
        vi.mocked(getLyricSourceAccess).mockImplementation(() => ({
            search: vi.fn(async (query: string) => { searched.push(query); return []; }),
        }) as never);
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        await appDatabase.delete();
    });

    it('searches a song put at the front at the background priority, as the others', async () => {
        await assignImportedSongs([fromFileName('library'), fromFileName('next')]);
        await enqueueLocalMetadataFill(['library']);
        await prioritizeLocalMetadataFill(['next']);
        await vi.waitFor(() => expect(searched).toHaveLength(2));

        expect(searched.some(query => query.includes('Title next'))).toBe(true);
        expect(vi.mocked(getLyricSourceAccess).mock.calls.map(call => call.slice(1))).toEqual([
            ['metadata', 'background'], ['metadata', 'background'],
        ]);
    });
});
