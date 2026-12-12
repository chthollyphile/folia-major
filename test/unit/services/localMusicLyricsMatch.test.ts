// @builtin-sources
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import { matchLyrics } from '@/services/localMusicService';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { applyMatchedMetadata } from '@/services/localLibraryCatalogService';
import { getLocalLibraryCatalogSnapshot } from '@/services/localLibraryEntityRepository';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';

// test/unit/services/localMusicLyricsMatch.test.ts

const lyricSettings = vi.hoisted(() => ({
    autoUseBestLyric: true,
    preferredAlternativeLyricSource: 'amll',
    localLyricsPriority: 'local' as 'local' | 'online',
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({ autoMatchBestLyric: vi.fn() }));
vi.mock('@/services/localLibraryCatalogService', () => ({ applyMatchedMetadata: vi.fn() }));
vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: vi.fn().mockResolvedValue({ entities: [], assignments: [] }),
}));
// Lyric sourcing moved to its own store; this suite drives it through the same fixture.
vi.mock('@/stores/useLyricSettingsStore', () => ({
    useLyricSettingsStore: {
        getState: () => lyricSettings,
    },
}));

const song = (): LocalSong => ({
    id: 'local-song',
    fileName: 'wrong-file.flac',
    filePath: 'Library/wrong-file.flac',
    title: 'Correct title',
    titleOrigin: 'manual-match',
    importedMetadata: { title: 'Wrong title', titleSource: 'filename', artistNames: ['Wrong artist'], albumName: 'Wrong album' },
    onlineMetadata: {
        source: 'qq', songId: 'mid-987', title: 'Correct title', artists: [{ name: 'Correct artist' }],
        album: { name: 'Correct album' }, matchMode: 'manual', matchedAt: 1,
    },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
});

describe('localMusicService lyric matching', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        lyricSettings.localLyricsPriority = 'local';
        vi.mocked(applyMatchedMetadata).mockResolvedValue(undefined);
        vi.mocked(getLocalLibraryCatalogSnapshot).mockResolvedValue({ entities: [], assignments: [] });
    });

    it('never matches a song the user marked as instrumental', async () => {
        lyricSettings.localLyricsPriority = 'online';
        const marked = { ...song(), markedPureMusic: true, matchedIsPureMusic: true, hasManualLyricSelection: false };

        await expect(matchLyrics(marked)).resolves.toBeNull();

        expect(autoMatchBestLyric).not.toHaveBeenCalled();
        expect(applyMatchedMetadata).not.toHaveBeenCalled();
    });

    it('passes the selected metadata identity into playback matching without replacing it', async () => {
        const lyrics = { lines: [], isWordByWord: true };
        vi.mocked(autoMatchBestLyric).mockResolvedValue({
            lyrics,
            source: 'qq',
            id: 'mid-987',
            song: {
                id: 'mid-987',
                name: 'Correct title',
                artists: [{ id: 1, name: 'Correct artist' }],
                album: { id: 2, name: 'Correct album' },
                durationMs: 200000,
            },
        });
        const localSong = song();

        await expect(matchLyrics(localSong)).resolves.toBe(lyrics);

        expect(autoMatchBestLyric).toHaveBeenCalledWith('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            preferredSource: 'amll',
            metadataCandidate: { source: 'qq', songId: 'mid-987' },
            exactMatchOnly: false,
        });
        expect(applyMatchedMetadata).toHaveBeenCalledWith('local-song', {}, expect.objectContaining({
            lyricsOnly: true,
            // 写回时在事务里按最新记录检查：匹配途中被标记为纯音乐就放弃。
            skipIfMarkedPureMusic: true,
            songPatch: expect.objectContaining({
                onlineMetadata: expect.objectContaining({ source: 'qq', songId: 'mid-987' }),
                matchedLyricsSongId: 'mid-987',
            }),
        }));
    });

    it('fetches and uses an online match when online lyrics are preferred over local lyrics', async () => {
        lyricSettings.localLyricsPriority = 'online';
        const lyrics = { lines: [], isWordByWord: true };
        vi.mocked(autoMatchBestLyric).mockResolvedValue({
            lyrics,
            source: 'qq',
            id: 'mid-987',
            song: {
                id: 'mid-987',
                name: 'Correct title',
                artists: [{ id: 1, name: 'Correct artist' }],
                album: { id: 2, name: 'Correct album' },
                durationMs: 200000,
            },
        });
        const localSong = {
            ...song(),
            hasLocalLyrics: true,
            localLyricsContent: '[00:00.00]Local lyrics',
        };

        await expect(matchLyrics(localSong)).resolves.toBe(lyrics);

        expect(autoMatchBestLyric).toHaveBeenCalledWith('Correct title', 'Correct artist', 200000, expect.objectContaining({
            preferredSource: 'amll',
        }));
        expect(localSong.matchedLyrics).toBe(lyrics);
    });

    // AMLL DB's own search gives lyric entries, not songs: their artists are one artist's names in several languages.
    it('writes only the lyrics of a match AMLL DB\'s own search gave, leaving the song\'s metadata as it is', async () => {
        const lyrics = { lines: [], isWordByWord: true };
        vi.mocked(autoMatchBestLyric).mockResolvedValue({
            lyrics,
            source: 'amll',
            id: 555,
            matchedLyricsProviderPlatform: 'ncm',
            song: {
                id: 555,
                name: 'Plain title',
                artists: [{ id: 0, name: 'Singer' }, { id: 1, name: 'Singer in another script' }],
                album: { id: 0, name: 'Album' },
                durationMs: 0,
                amllDbPlatform: 'ncm',
            },
        });
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as unknown as LocalSong;

        await expect(matchLyrics(local)).resolves.toBe(lyrics);

        expect(applyMatchedMetadata).toHaveBeenCalledTimes(1);
        expect(applyMatchedMetadata).toHaveBeenCalledWith('local-song', {}, expect.objectContaining({
            lyricsOnly: true,
            songPatch: expect.objectContaining({ matchedLyricsSource: 'amll', matchedLyricsSongId: 555, matchedLyricsProviderPlatform: 'ncm' }),
        }));
    });

    it('writes the details of the platform song the same match found when AMLL DB\'s own search gave the lyrics', async () => {
        const lyrics = { lines: [], isWordByWord: true };
        vi.mocked(autoMatchBestLyric).mockResolvedValue({
            lyrics,
            source: 'amll',
            id: 555,
            matchedLyricsProviderPlatform: 'ncm',
            song: { id: 555, name: 'Plain title', artists: [{ id: 0, name: 'Singer' }], album: { id: 0, name: 'Album' }, durationMs: 0, amllDbPlatform: 'ncm' },
            platformSong: {
                source: 'qq',
                song: {
                    id: 'mid-4242', qqMid: 'mid-4242', name: 'Plain title', artists: [{ id: 1, name: 'Singer' }],
                    album: { id: 2, name: 'Album', coverUrl: 'https://cover.test/qq.jpg' }, durationMs: 200000,
                },
            },
        });
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as unknown as LocalSong;

        await expect(matchLyrics(local)).resolves.toBe(lyrics);

        // With no selected identity the details are written, so the match is asked to look for a platform song.
        expect(autoMatchBestLyric).toHaveBeenCalledWith('Plain title', expect.any(String), 200000, expect.objectContaining({ findPlatformSong: true }));
        expect(applyMatchedMetadata).toHaveBeenCalledWith('local-song', expect.objectContaining({
            source: 'qq', songId: 'mid-4242', coverUrl: 'https://cover.test/qq.jpg', artists: [expect.objectContaining({ name: 'Singer' })],
        }), expect.objectContaining({
            songPatch: expect.objectContaining({ matchedLyricsSource: 'amll', matchedLyricsSongId: 555, useOnlineCover: true }),
        }));
    });

    it('writes the details of the NetEase song an AMLL DB match was found under, as before', async () => {
        const lyrics = { lines: [], isWordByWord: true };
        vi.mocked(autoMatchBestLyric).mockResolvedValue({
            lyrics,
            source: 'amll',
            id: 101,
            matchedLyricsProviderPlatform: 'ncm',
            song: {
                id: 101, name: 'Plain title', artists: [{ id: 1, name: 'Singer' }],
                album: { id: 2, name: 'Album', coverUrl: 'https://cover.test/ncm.jpg' }, durationMs: 200000,
            },
        });
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as unknown as LocalSong;

        await matchLyrics(local);

        expect(applyMatchedMetadata).toHaveBeenCalledWith('local-song', expect.objectContaining({
            source: 'netease', songId: 101, coverUrl: 'https://cover.test/ncm.jpg',
        }), expect.not.objectContaining({ lyricsOnly: true }));
    });

    // Folium 2.0 方案 §7.1（审查第 1 条）：按能匹配本地歌的来源匹配，写进本地歌的是那个来源和它认歌的 id，不是写死的网易云
    // （网易云现在是外部音源模组，这里没有注册）。
    it('writes the source it matched with, and that source\'s own song id', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        try {
            lyricSettings.autoUseBestLyric = false;
            // QQ is a source mod (registered here by @builtin-sources): the match searches and fetches through its provider.
            const qq = getOnlineMusicProvider('qq')!;
            vi.spyOn(qq.search!, 'searchSongs').mockResolvedValue({ items: [{
                id: 'mid-4242', qqMid: 'mid-4242', name: 'Plain title', artists: [{ id: 1, name: 'Singer' }],
                album: { id: 2, name: 'Album' }, durationMs: 200000,
                sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'mid-4242', providerData: { songId: 4242 } },
            }], hasMore: false, nextOffset: 1 });
            const lyrics = { lines: [{ startTime: 0, endTime: 1, fullText: 'line', words: [] }], isWordByWord: false };
            vi.spyOn(qq.lyrics!, 'getLyrics').mockResolvedValue({ lyrics: lyrics as never, isPureMusic: false });
            const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as unknown as LocalSong;

            await matchLyrics(local);

            expect(applyMatchedMetadata).toHaveBeenCalledWith('local-song', expect.objectContaining({ source: 'qq', songId: 'mid-4242' }), expect.anything());
            expect(local.matchedLyricsSource).toBe('qq');
        } finally {
            lyricSettings.autoUseBestLyric = true;
        }
    });
});
