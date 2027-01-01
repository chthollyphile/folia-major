import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, LyricData } from '@/types';

// test/unit/lyricExport/collectLocalLyrics.test.ts
// The local-library export only carries lyrics Folia matched online, named after the audio file.

const localSongsMock = vi.hoisted(() => vi.fn());
vi.mock('@/services/db', () => ({ getLocalSongs: localSongsMock }));
const catalogMock = vi.hoisted(() => vi.fn(async () => ({ entities: [] as unknown[], assignments: [] as unknown[] })));
vi.mock('@/services/localLibraryEntityRepository', () => ({ getLocalLibraryCatalogSnapshot: catalogMock }));

const { collectLocalLyrics } = await import('@/services/lyricExport/collectLocalLyrics');

const lyrics = (text: string): LyricData => ({
    isWordByWord: false,
    lines: [{ startTime: 1, endTime: 2, fullText: text, words: [] }],
});

const song = (id: string, patch: Partial<LocalSong>): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/Album/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'filename', artistNames: ['Artist'] },
    duration: 1000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 0,
    ...patch,
} as LocalSong);

beforeEach(() => {
    localSongsMock.mockReset();
    catalogMock.mockClear();
});

describe('collectLocalLyrics', () => {
    it('exports only online-matched lyrics, with the audio path for naming', async () => {
        localSongsMock.mockResolvedValue([
            song('matched', { matchedLyrics: lyrics('from online'), lyricsSource: 'online' }),
            song('sidecar', { hasLocalLyrics: true, localLyricsContent: '[00:01.00]on disk' }),
            song('embedded', { hasEmbeddedLyrics: true, embeddedLyricsContent: '[00:01.00]in tags' }),
            song('none', {}),
        ]);

        const result = await collectLocalLyrics('local');

        expect(result.entries.map(entry => [entry.localPath, entry.lyrics.lines[0].fullText, entry.source])).toEqual([
            ['Music/Album/matched', 'from online', 'online'],
        ]);
        expect(result.skipped).toEqual([]);
    });

    it('follows the priority setting when no source was pinned', async () => {
        const both = song('both', { matchedLyrics: lyrics('from online'), hasLocalLyrics: true, localLyricsContent: '[00:01.00]on disk' });
        localSongsMock.mockResolvedValue([both]);

        expect((await collectLocalLyrics('local')).entries).toHaveLength(0);
        expect((await collectLocalLyrics('online')).entries).toHaveLength(1);
    });

    // 第二轮中-4：导出的歌手专辑是曲库显示的那份（assignment），不按 titleOrigin 整首拿在线匹配的。
    it('names the artist and album the library shows, not the whole stored online match', async () => {
        localSongsMock.mockResolvedValue([song('filled', {
            matchedLyrics: lyrics('from online'),
            lyricsSource: 'online',
            title: 'Online Title',
            titleOrigin: 'auto-match',
            importedMetadata: { title: 'filled', titleSource: 'filename', artistNames: ['Tag Artist'], artistSource: 'embedded' },
            onlineMetadata: {
                source: 'qq', songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
                matchMode: 'strict', matchedAt: 1,
            },
        })]);
        catalogMock.mockResolvedValue({
            entities: [{ id: 'artist-1', kind: 'artist', displayName: 'Tag Artist', normalizedAliases: ['tag artist'], createdAt: 1, updatedAt: 1 }],
            assignments: [{ songId: 'filled', artistEntityIds: ['artist-1'], artistOrigin: 'import', albumOrigin: 'import', updatedAt: 1 }],
        });

        const [entry] = (await collectLocalLyrics('local')).entries;

        expect(entry.song).toMatchObject({ title: 'Online Title', artist: 'Tag Artist' });
        expect(entry.song.album).toBeUndefined();
    });

    it('reports online matches that turned out to be instrumental', async () => {
        localSongsMock.mockResolvedValue([song('inst', { lyricsSource: 'online', matchedIsPureMusic: true })]);
        const result = await collectLocalLyrics('local');
        expect(result.entries).toHaveLength(0);
        expect(result.skipped).toEqual([expect.objectContaining({ reason: 'pureMusic' })]);
    });
});
