// @builtin-sources
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import { matchLocalSongLyrics } from '@/services/localLyricsMatch';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { patchLocalSongLyricMatch } from '@/services/localLibraryFieldPlanWrites';
import { getLocalLibraryCatalogSnapshot } from '@/services/localLibraryEntityRepository';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import type * as CrossSource from '@/services/onlineMusic/crossSource';

// test/unit/services/localMusicLyricsMatch.test.ts
// The automatic lyric match of a local song: it writes the lyric fields only, takes nothing autoMatchBestLyric did not
// take (no title-only fallback), and asks no source with the lyric switch off.

const lyricSettings = vi.hoisted(() => ({
    autoUseBestLyric: true,
    preferredAlternativeLyricSource: 'amll',
    localLyricsPriority: 'local' as 'local' | 'online',
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({ autoMatchBestLyric: vi.fn() }));
vi.mock('@/services/localLibraryFieldPlanWrites', () => ({ patchLocalSongLyricMatch: vi.fn() }));
vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: vi.fn().mockResolvedValue({ entities: [], assignments: [] }),
}));
const metadataSources = vi.hoisted(() => ({ ready: null as string[] | null }));
const lyricSources = vi.hoisted(() => ({ ready: null as string[] | null }));
vi.mock('@/services/onlineMusic/crossSource', async (importOriginal) => {
    const real = await importOriginal<typeof CrossSource>();
    return {
        ...real,
        participants: ((kind: Parameters<typeof real.participants>[0], options?: Parameters<typeof real.participants>[1]) => (
            kind === 'metadata' && metadataSources.ready ? { ready: metadataSources.ready, skipped: [] }
                : kind === 'lyrics' && lyricSources.ready ? { ready: lyricSources.ready, skipped: [] }
                    : real.participants(kind, options)
        )) as typeof real.participants,
    };
});
vi.mock('@/stores/useLyricSettingsStore', () => ({
    useLyricSettingsStore: {
        getState: () => lyricSettings,
    },
}));

const LYRIC_FIELDS = new Set([
    'matchedLyrics', 'matchedIsPureMusic', 'matchedLyricsSongId', 'matchedLyricsSource', 'matchedLyricsProviderPlatform',
    // A hit forgets the misses in a row counted before it (localLyricSearchStop.ts).
    'lyricSearchMisses',
]);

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

const match = () => ({
    lyrics: { lines: [], isWordByWord: true },
    source: 'qq' as const,
    id: 'mid-987',
    song: {
        id: 'mid-987',
        name: 'Correct title',
        artists: [{ id: 1, name: 'Correct artist' }],
        album: { id: 2, name: 'Correct album' },
        durationMs: 200000,
    },
});

describe('matchLocalSongLyrics', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        lyricSettings.localLyricsPriority = 'local';
        lyricSettings.autoUseBestLyric = true;
        metadataSources.ready = null;
        lyricSources.ready = null;
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true });
        vi.mocked(getLocalLibraryCatalogSnapshot).mockResolvedValue({ entities: [], assignments: [] });
    });

    it('never matches a song the user marked as instrumental', async () => {
        lyricSettings.localLyricsPriority = 'online';
        const marked = { ...song(), markedPureMusic: true, matchedIsPureMusic: true, hasManualLyricSelection: false };

        await expect(matchLocalSongLyrics(marked)).resolves.toBeNull();

        expect(autoMatchBestLyric).not.toHaveBeenCalled();
        expect(patchLocalSongLyricMatch).not.toHaveBeenCalled();
    });

    it('asks no lyric source while the lyric auto-match switch is off', async () => {
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: false });

        await expect(matchLocalSongLyrics(song())).resolves.toBeNull();

        expect(autoMatchBestLyric).not.toHaveBeenCalled();
        expect(getLocalLibraryCatalogSnapshot).not.toHaveBeenCalled();
    });

    it('looks up by the selected identity and writes the lyric fields only', async () => {
        const found = match();
        vi.mocked(autoMatchBestLyric).mockResolvedValue(found);

        await expect(matchLocalSongLyrics(song())).resolves.toBe(found.lyrics);

        expect(autoMatchBestLyric).toHaveBeenCalledWith('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            preferredSource: 'amll',
            metadataCandidate: { source: 'qq', songId: 'mid-987' },
            exactMatchOnly: false,
            songHasLyrics: false,
            retryWithoutAlbum: true,
            fallbackPriority: 'foreground',
            onOutcome: expect.any(Function),
        });
        expect(patchLocalSongLyricMatch).toHaveBeenCalledOnce();
        const [songId, patch, options] = vi.mocked(patchLocalSongLyricMatch).mock.calls[0];
        expect(songId).toBe('local-song');
        expect(Object.keys(patch).every(key => LYRIC_FIELDS.has(key))).toBe(true);
        expect(patch).toMatchObject({ matchedLyrics: found.lyrics, matchedLyricsSongId: 'mid-987', matchedLyricsSource: 'qq' });
        // 写回时在事务里按最新记录检查：匹配途中被标记为纯音乐就放弃。
        expect(options).toEqual({ skipIfMarkedPureMusic: true });
    });

    // A local song's album is its own tag, not the platform's: a source is searched again without it (autoMatchBestLyric).
    it('asks the match to search again without the album', async () => {
        vi.mocked(autoMatchBestLyric).mockResolvedValue(null);
        await matchLocalSongLyrics(song());
        expect(vi.mocked(autoMatchBestLyric).mock.calls[0][3]).toMatchObject({ retryWithoutAlbum: true });
    });

    it('fetches an online match when online lyrics are preferred over local lyrics', async () => {
        lyricSettings.localLyricsPriority = 'online';
        const found = match();
        vi.mocked(autoMatchBestLyric).mockResolvedValue(found);

        await expect(matchLocalSongLyrics({ ...song(), hasLocalLyrics: true, localLyricsContent: '[00:00.00]Local' })).resolves.toBe(found.lyrics);

        // The file's own lyrics are there: an original's lyrics taken on a cover's timing alone do not replace them.
        expect(autoMatchBestLyric).toHaveBeenCalledWith('Correct title', 'Correct artist', 200000, expect.objectContaining({
            preferredSource: 'amll',
            songHasLyrics: true,
        }));
    });

    // #1437：AMLL DB 自己的搜索给的是歌词条目（artists 是同一歌手的多语言别名），不是歌曲详情。歌词流程本来就只写歌词字段，
    // 来源记为 amll、平台照填。
    it('writes only the lyric fields of a match AMLL DB\'s own search gave', async () => {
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
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as LocalSong;

        await expect(matchLocalSongLyrics(local)).resolves.toBe(lyrics);

        const [songId, patch] = vi.mocked(patchLocalSongLyricMatch).mock.calls[0];
        expect(songId).toBe('local-song');
        expect(Object.keys(patch).every(key => LYRIC_FIELDS.has(key))).toBe(true);
        expect(patch).toMatchObject({ matchedLyrics: lyrics, matchedLyricsSource: 'amll', matchedLyricsSongId: 555, matchedLyricsProviderPlatform: 'ncm' });
    });

    it('leaves a song with its own lyrics alone when local lyrics come first', async () => {
        await expect(matchLocalSongLyrics({ ...song(), hasEmbeddedLyrics: true, embeddedLyricsContent: '[00:00.00]Tag' })).resolves.toBeNull();
        expect(autoMatchBestLyric).not.toHaveBeenCalled();
    });

    // 中-2（维护者定）：「自动使用最佳歌词」关、没有已选身份：只问第一个参与歌词匹配的源，同一套打分。
    // 取歌词经 getLyricSourceAccess 的 'lyrics' 路由，所以这个源也从 'lyrics' 的就绪列表取，不能拿元数据的列表：
    // 两张列表不同时（某模组只声明元数据、歌词走保底或不参与），用的必须是歌词那张。
    it('asks only the first source that takes part in lyric matching when best lyric is off and no identity is selected', async () => {
        lyricSettings.autoUseBestLyric = false;
        metadataSources.ready = ['qq', 'kugou'];
        lyricSources.ready = ['kugou', 'qq'];
        vi.mocked(autoMatchBestLyric).mockResolvedValue(null);
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as LocalSong;

        await matchLocalSongLyrics(local);

        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(vi.mocked(autoMatchBestLyric).mock.calls[0][3]).toMatchObject({ onlySource: 'kugou', metadataCandidate: undefined });
        expect(vi.mocked(autoMatchBestLyric).mock.calls[0][3]?.preferredSource).toBeUndefined();
    });

    it('matches nothing when best lyric is off, no identity is selected and no source takes part in lyric matching', async () => {
        lyricSettings.autoUseBestLyric = false;
        metadataSources.ready = ['qq'];
        lyricSources.ready = [];
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as LocalSong;

        await expect(matchLocalSongLyrics(local)).resolves.toBeNull();

        expect(autoMatchBestLyric).not.toHaveBeenCalled();
        expect(patchLocalSongLyricMatch).not.toHaveBeenCalled();
    });

    // #1391：autoMatchBestLyric 不认的（同名不同歌手），不再退到只比标题的宽松匹配。
    it('takes nothing when the scored match finds nothing, without searching a source by title', async () => {
        lyricSettings.autoUseBestLyric = false;
        const searchQq = vi.spyOn(getOnlineMusicProvider('qq')!.search!, 'searchSongs').mockResolvedValue({
            items: [{
                id: 'other', qqMid: 'other', name: 'Plain title', artists: [{ id: 1, name: 'Someone else' }],
                album: { id: 2, name: 'Album' }, durationMs: 200000,
                sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'other' },
            }],
            hasMore: false,
            nextOffset: 1,
        });
        vi.mocked(autoMatchBestLyric).mockResolvedValue(null);
        const local = { ...song(), title: 'Plain title', titleOrigin: 'import', onlineMetadata: undefined } as LocalSong;

        await expect(matchLocalSongLyrics(local)).resolves.toBeNull();

        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(searchQq).not.toHaveBeenCalled();
        expect(patchLocalSongLyricMatch).not.toHaveBeenCalled();
    });

    it('records an instrumental verdict as a lyric field', async () => {
        vi.mocked(autoMatchBestLyric).mockResolvedValue({ isPureMusic: true, source: 'qq', id: 'mid-987' });

        await expect(matchLocalSongLyrics(song())).resolves.toBeNull();

        const [, patch] = vi.mocked(patchLocalSongLyricMatch).mock.calls[0];
        expect(patch).toEqual({ matchedIsPureMusic: true, matchedLyrics: undefined, matchedLyricsSongId: 'mid-987', matchedLyricsSource: 'qq' });
    });
});
