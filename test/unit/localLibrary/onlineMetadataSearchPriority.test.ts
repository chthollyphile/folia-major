import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findAutomaticOnlineMetadataCandidate } from '@/services/onlineMetadataSearchService';
import { getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';

// test/unit/localLibrary/onlineMetadataSearchPriority.test.ts
// The automatic metadata search asks each source at the place the caller gives at the anonymous fallback's gate: the
// background fill's unless told otherwise, 'prefetch' for a song about to play.

vi.mock('@/utils/lyrics/lyricMatchSources', () => ({ getLyricSourceAccess: vi.fn() }));
vi.mock('@/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));

const song = {
    id: 'next',
    fileName: 'Next.flac',
    filePath: 'Library/Next.flac',
    title: 'Next',
    titleOrigin: 'import' as const,
    importedMetadata: { title: 'Next', titleSource: 'filename' as const, artistNames: ['Artist'] },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
};

describe('automatic metadata search priority', () => {
    beforeEach(() => {
        vi.mocked(getLyricSourceAccess).mockReset();
        vi.mocked(getLyricSourceAccess).mockReturnValue({ search: vi.fn(async () => []) } as never);
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true });
    });

    it('asks at the background fill\'s priority by default', async () => {
        await expect(findAutomaticOnlineMetadataCandidate(song)).resolves.toBeNull();
        expect(getLyricSourceAccess).toHaveBeenCalledWith('qq', 'metadata', 'background');
    });

    it('asks at the priority given', async () => {
        await findAutomaticOnlineMetadataCandidate(song, undefined, undefined, 'prefetch');
        expect(getLyricSourceAccess).toHaveBeenCalledWith('qq', 'metadata', 'prefetch');
    });
});
