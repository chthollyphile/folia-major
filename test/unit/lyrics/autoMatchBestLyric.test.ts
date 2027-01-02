// @builtin-sources
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoMatchBestLyric, hasOwnLyricAnswer, type AutoMatchProviderCandidate } from '@/utils/lyrics/autoMatchBestLyric';
import type { FoliumSourceDef, FoliumSourceSong } from '@/mods/folium/sources/contract';
import { registerFoliumSource, sourcesRegistry } from '@/mods/folium/registries/sources';
import { markFoliumSourceMod } from '@/mods/runtime/guard';
import type { ModRuntimeInfo } from '@/mods/types';
import { searchKugouLyrics, fetchKugouLyrics } from '../../manual/kugouLyricProvider';
import { fetchAmllDbLyrics, searchAmllDbSongs } from '@/utils/lyrics/providers/amllDbProvider';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { resetArtistAliasCache } from '@/utils/lyrics/matchAliases';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import type { LyricData, SongResult, UnifiedSong } from '@/types';
import type { PlatformLyricSource } from '@/utils/lyrics/lyricSources';
import type { AmllApiSongItem } from '@/utils/lyrics/providers/amllApi';

// test/unit/lyrics/autoMatchBestLyric.test.ts
// Unit tests for the best lyric auto-matcher. Apple Music and Spotify are source mods: they are registered (the marker
// below), and their ids are lyric sources the host's type of the built-in ones does not name.
// @builtin-sources

// The NetEase lyric source. NetEase's source is an external mod now, but the matcher still names its id (the AMLL DB
// probe goes by a NetEase id, `neteaseCandidate`), so a stand-in source registers under it, as the mod does: searched
// through `cloudSearchMock` (songs in NetEase's shape: id, name, dt, ar, al), its lyrics fetched as `getLyricMock`
// then `processNeteaseLyricsMock` (spied on in the provider below), a song picked by id known by that id (songIdOf).
type RawSong = { id: number; name: string; dt?: number; ar?: Array<{ id?: number; name: string }>; al?: { id: number; name: string } };
type ProcessedLyrics = {
    lyrics: LyricData | null;
    isPureMusic?: boolean;
    chorusRanges?: Array<{ startTime: number; endTime: number }>;
    mainLrc?: string;
    yrcLrc?: string | null;
    transLrc?: string | null;
};
const cloudSearchMock = vi.fn<(query: string, limit: number, offset: number) => Promise<{ result?: { songs?: RawSong[] } }>>();
const getLyricMock = vi.fn<(id: number) => Promise<unknown>>();
const processNeteaseLyricsMock = vi.fn<(response: unknown) => Promise<ProcessedLyrics | null>>();
const NETEASE_MOD = 'lyric-netease-stand-in';
const sourceSongOf = (song: RawSong): FoliumSourceSong => ({
    id: String(song.id),
    title: song.name,
    artists: (song.ar ?? []).map(artist => ({ id: artist.id === undefined ? '' : String(artist.id), name: artist.name })),
    ...(song.al ? { album: { id: String(song.al.id), name: song.al.name } } : {}),
    ...(song.dt === undefined ? {} : { durationMs: song.dt }),
});

beforeAll(() => {
    const mod: ModRuntimeInfo = {
        id: NETEASE_MOD, name: 'NetEase', version: '1.0.0', author: null, description: null, permissions: [], status: 'loaded', error: null,
        enabled: true, trustStale: false, signature: { status: 'unsigned', reason: null, keyId: null, keyLabel: null, signedAt: null },
        devSource: false, experimental: [], embedOrigins: [], folia: null, hasMain: false, clientUrl: null,
        folium: 2, kind: 'source', sources: [{ id: 'netease', localId: 'netease', name: 'netease', state: 'enabled', keepForMatching: false, takeover: false, requires: [] }],
    };
    markFoliumSourceMod(NETEASE_MOD, true);
    registerFoliumSource({ mod, stopped: () => false }, {
        id: 'netease',
        displayName: 'NetEase Cloud Music',
        shortName: 'NetEase',
        capabilities: {
            'search@1': {
                searchSongs: async (query, limit, offset) => {
                    const songs = (await cloudSearchMock(query, limit, offset))?.result?.songs ?? [];
                    return { items: songs.map(sourceSongOf), hasMore: false };
                },
            },
            'songs@1': {
                getSong: async () => null,
                getSongs: async (ids) => ids.map(() => null),
            },
            'playback.audio@1': { getAudioSource: async () => null },
            'lyrics@1': {
                crossSource: {},
                getLyrics: async () => null,
                songIdOf: (id: string) => (/^\d+$/.test(id) ? id : null),
            },
            'auth@1': { getLoginStatus: async () => null, logout: async () => {} },
        },
    } satisfies FoliumSourceDef);
});

afterAll(() => {
    sourcesRegistry.unregisterAll(NETEASE_MOD);
    markFoliumSourceMod(NETEASE_MOD, false);
});

vi.mock('../../manual/kugouLyricProvider', () => ({
    searchKugouLyrics: vi.fn(),
    fetchKugouLyrics: vi.fn()
}));

vi.mock('@/utils/lyrics/providers/amllDbProvider', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/lyrics/providers/amllDbProvider')>(),
    fetchAmllDbLyrics: vi.fn(),
    searchAmllDbSongs: vi.fn(),
}));

const createLyrics = (isWordByWord: boolean) => ({
    lines: [{
        fullText: 'Test lyric',
        startTime: 0,
        endTime: 1,
        words: [],
    }],
    isWordByWord,
});

describe('autoMatchBestLyric', () => {
    // QQ is a source mod: the lyric match searches and fetches it through its provider (search.searchSongs and
    // lyrics.getLyrics, spied on below), which these two stand in for as the lyric module's search and fetch did.
    const searchQQLyricsMock = vi.fn<(query: string, limit: number, offset: number) => Promise<SongResult[]>>();
    const fetchQQLyricsMock = vi.fn<(song: SongResult) => Promise<LyricData | null>>();
    const qqProvider = () => getOnlineMusicProvider('qq')!;
    const searchKugouLyricsMock = vi.mocked(searchKugouLyrics);
    const fetchKugouLyricsMock = vi.mocked(fetchKugouLyrics);
    const fetchAmllDbLyricsMock = vi.mocked(fetchAmllDbLyrics);
    const searchAmllDbSongsMock = vi.mocked(searchAmllDbSongs);

    beforeEach(() => {
        vi.resetAllMocks();
        fetchAmllDbLyricsMock.mockResolvedValue(null);
        searchAmllDbSongsMock.mockResolvedValue([]);
        vi.spyOn(qqProvider().search!, 'searchSongs').mockImplementation(async (query, limit, offset) => {
            const items = (await searchQQLyricsMock(query, limit, offset) ?? []) as UnifiedSong[];
            return { items, hasMore: false, nextOffset: offset + items.length };
        });
        // The stand-in NetEase source's lyrics: the lyric request, then the processing of its answer.
        vi.spyOn(getOnlineMusicProvider('netease')!.lyrics!, 'getLyrics').mockImplementation(async (song) => {
            const response = await getLyricMock(Number(song.id));
            const processed = await processNeteaseLyricsMock(response);
            return { lyrics: processed?.lyrics ?? null, isPureMusic: processed?.isPureMusic ?? false, chorusRanges: processed?.chorusRanges ?? [] };
        });
        vi.spyOn(qqProvider().lyrics!, 'getLyrics').mockImplementation(async (song) => {
            return { lyrics: await fetchQQLyricsMock(song), isPureMusic: false };
        });
    });

    describe('a provider that keeps its own word timing (Apple Music)', () => {
        const appleSong = {
            id: 'apple-song',
            name: 'Song Title',
            artists: [{ id: '', name: 'Artist Name' }],
            album: { id: '', name: 'Album' },
            durationMs: 200000,
            sourceRef: { kind: 'online' as const, providerId: 'appleMusic', mediaId: 'apple-song' },
        };
        const appleCandidate = {
            providerId: 'appleMusic' as PlatformLyricSource,
            song: appleSong,
            lyricsResult: { lyrics: createLyrics(true), isPureMusic: false },
        };
        const qqSong = {
            id: 201,
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 2, name: 'Album' },
            durationMs: 200000,
            qqMid: 'qq-mid',
        };
        const spyKugou = (wordByWord: boolean) => {
            const kugouProvider = getOnlineMusicProvider('kugou')!;
            const search = vi.spyOn(kugouProvider.search!, 'searchSongs').mockResolvedValue({
                items: [{
                    id: 301,
                    name: 'Song Title',
                    durationMs: 200000,
                    artists: [{ id: 1, name: 'Artist Name' }],
                    album: { id: 0, name: '' },
                    kgHash: 'hash123',
                    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: 'hash123' },
                }],
                hasMore: false,
                nextOffset: 1,
            });
            vi.spyOn(kugouProvider.lyrics!, 'getLyrics').mockResolvedValue({ lyrics: createLyrics(wordByWord), isPureMusic: false });
            return search;
        };

        it('keeps its own word-level timing when the preferred source finds nothing, asking no other source', async () => {
            searchQQLyricsMock.mockResolvedValue([]);
            const kugouSearch = spyKugou(true);

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { providerCandidate: appleCandidate });

            expect(result).toMatchObject({ source: 'appleMusic', id: 'apple-song', lyrics: { isWordByWord: true } });
            expect(searchQQLyricsMock).toHaveBeenCalledTimes(1);
            expect(cloudSearchMock).not.toHaveBeenCalled();
            expect(kugouSearch).not.toHaveBeenCalled();
        });

        it('takes the preferred source\'s word-level lyrics over its own timing (issue #1127)', async () => {
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'qq',
                providerCandidate: appleCandidate,
            });

            expect(result).toMatchObject({ source: 'qq', id: 201, lyrics: { isWordByWord: true } });
        });

        it('keeps its own timing when the preferred source has only lines', async () => {
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(false));
            const kugouSearch = spyKugou(true);

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'qq',
                providerCandidate: appleCandidate,
            });

            expect(result).toMatchObject({ source: 'appleMusic', lyrics: { isWordByWord: true } });
            expect(kugouSearch).not.toHaveBeenCalled();
        });

        it('asks the preferred source again under the original name before keeping its own timing', async () => {
            // A Latin-letter Apple Music title finds nothing on QQ; the original name does.
            const alias = vi.fn().mockResolvedValueOnce({ song: appleSong, title: '原名', artist: '原歌手' });
            searchQQLyricsMock.mockImplementation(async query => query.includes('原名') ? [{ ...qqSong, name: '原名', artists: [{ id: 1, name: '原歌手' }] }] : []);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'qq',
                providerCandidate: appleCandidate,
                searchAlias: alias,
            });

            expect(result).toMatchObject({ source: 'qq', id: 201 });
            expect(alias).toHaveBeenCalledOnce();
        });

        it('keeps its own timing without a search when it is the preferred source, before its account is read', async () => {
            // At startup the account is not read yet, so Apple Music is not "on offer"; its own lyrics are in hand anyway.
            useOnlineProviderAccountStore.setState({ accounts: {} });
            const alias = vi.fn().mockResolvedValue(null);

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'appleMusic',
                providerCandidate: appleCandidate,
                searchAlias: alias,
            });

            expect(result).toMatchObject({ source: 'appleMusic', lyrics: { isWordByWord: true } });
            expect(searchQQLyricsMock).not.toHaveBeenCalled();
            expect(alias).not.toHaveBeenCalled();
        });

        it('matches its own lyrics like any other source\'s when keeping them is off', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(false));
            spyKugou(true);

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'qq',
                keepOwnWordTiming: false,
                providerCandidate: appleCandidate,
            });

            expect(result).toMatchObject({ source: 'kugou', id: 301 });
        });
    });

    it('tries the default QQ preference before a prefetched NetEase word-by-word candidate', async () => {
        const neteaseSong = {
            id: 101,
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 2, name: 'Album' },
            durationMs: 200000,
            sourceRef: { kind: 'online' as const, providerId: 'netease', mediaId: '101' },
        };
        searchQQLyricsMock.mockResolvedValue([{
            id: 201,
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 2, name: 'Album' },
            durationMs: 200000,
            qqMid: 'qq-mid',
        }]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            providerCandidate: {
                providerId: 'netease',
                song: neteaseSong,
                lyricsResult: { lyrics: createLyrics(true), isPureMusic: false },
            },
        });

        expect(result && 'lyrics' in result ? result.source : null).toBe('qq');
        expect(searchQQLyricsMock).toHaveBeenCalledTimes(1);
        expect(cloudSearchMock).not.toHaveBeenCalled();
    });

    it('reuses the active QQ provider candidate without searching or fetching QQ again', async () => {
        const qqSong = {
            id: 201,
            qqMid: 'qq-mid',
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 2, name: 'Album' },
            durationMs: 200000,
            sourceRef: { kind: 'online' as const, providerId: 'qq', mediaId: 'qq-mid' },
        };
        const lyrics = createLyrics(true);

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'qq',
            providerCandidate: {
                providerId: 'qq',
                song: qqSong,
                lyricsResult: { lyrics, isPureMusic: false },
            },
        });

        expect(result).toMatchObject({ source: 'qq', id: 201, qqMid: 'qq-mid', lyrics });
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
        expect(fetchQQLyricsMock).not.toHaveBeenCalled();
    });

    it('bridges a KuGou baseline through a scored NetEase id before probing AMLLDB', async () => {
        searchQQLyricsMock.mockResolvedValue([]);
        cloudSearchMock.mockResolvedValue({ result: { songs: [{
            id: 101,
            name: 'Song Title',
            dt: 200000,
            ar: [{ id: 1, name: 'Artist Name' }],
            al: { id: 2, name: 'Album' },
        }] } });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: '[00:00.00]line',
            yrcLrc: null,
            transLrc: null,
            isPureMusic: false,
            chorusRanges: [],
        });
        fetchAmllDbLyricsMock.mockResolvedValue(createLyrics(true));
        const kugouSong = {
            id: 'KUGOU-HASH',
            kgHash: 'KUGOU-HASH',
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 2, name: 'Album' },
            durationMs: 200000,
            sourceRef: { kind: 'online' as const, providerId: 'kugou', mediaId: 'KUGOU-HASH' },
        };

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            album: 'Album',
            providerCandidate: {
                // A source mod's lyric source: the host's own list no longer names it.
                providerId: 'kugou' as AutoMatchProviderCandidate['providerId'],
                song: kugouSong,
                lyricsResult: { lyrics: createLyrics(false), isPureMusic: false },
            },
        });

        expect(result && 'lyrics' in result ? result.source : null).toBe('amll');
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['101']);
        expect(fetchAmllDbLyricsMock).not.toHaveBeenCalledWith('ncm', ['KUGOU-HASH']);
    });

    it('prioritizes NetEase when perfect word-by-word match exists', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]test' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(true),
            mainLrc: 'test',
            yrcLrc: 'test',
            transLrc: '',
            isPureMusic: false
        });

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'netease' }) as any;
        expect(result).not.toBeNull();
        expect(result.source).toBe('netease');
        expect(result.id).toBe('101');
        expect(cloudSearchMock).toHaveBeenCalled();
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
    });

    it('accepts the selected NetEase lyric directly when best-lyric selection is disabled', async () => {
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]selected' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: 'selected',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false,
            chorusRanges: [],
        });

        const result = await autoMatchBestLyric('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            metadataCandidate: { source: 'netease', songId: 987 },
            exactMatchOnly: true,
        }) as any;

        expect(result).toMatchObject({ source: 'netease', id: '987' });
        expect(getLyricMock).toHaveBeenCalledTimes(1);
        expect(getLyricMock).toHaveBeenCalledWith(987);
        expect(cloudSearchMock).not.toHaveBeenCalled();
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
    });

    // The QQ source mod's songs are known by their mid (the numeric id rides in providerData), so the metadata
    // dialog's pick (a mid) is compared with the mid.
    it('accepts the selected QQ lyric directly when best-lyric selection is disabled', async () => {
        searchQQLyricsMock.mockResolvedValue([
            { id: 'distractor-mid', name: 'Correct title', durationMs: 200000, artists: [{ id: 1, name: 'Wrong artist' }], album: { id: 2, name: 'Wrong album' }, qqMid: 'distractor-mid', sourceRef: { kind: 'online' as const, providerId: 'qq', mediaId: 'distractor-mid', providerData: { songId: 201 } } },
            { id: 'selected-mid', name: 'Correct title', durationMs: 200000, artists: [{ id: 3, name: 'Correct artist' }], album: { id: 4, name: 'Correct album' }, qqMid: 'selected-mid', sourceRef: { kind: 'online' as const, providerId: 'qq', mediaId: 'selected-mid', providerData: { songId: 202 } } },
        ]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(false));

        const result = await autoMatchBestLyric('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            metadataCandidate: { source: 'qq', songId: 'selected-mid' },
            exactMatchOnly: true,
        }) as any;

        expect(searchQQLyricsMock).toHaveBeenCalledWith('Correct title - Correct artist - Correct album', 10, 0);
        expect(fetchQQLyricsMock).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'selected-mid', qqMid: 'selected-mid' }),
        );
        expect(result).toMatchObject({ source: 'qq', id: 'selected-mid', qqMid: 'selected-mid' });
        expect(cloudSearchMock).not.toHaveBeenCalled();
    });

    it('uses a selected NetEase id to probe preferred AMLLDB before fetching NetEase lyrics', async () => {
        fetchAmllDbLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            preferredSource: 'amll',
            metadataCandidate: { source: 'netease', songId: 987 },
        }) as any;

        expect(result).toMatchObject({ source: 'amll', id: '987', matchedLyricsProviderPlatform: 'ncm' });
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['987']);
        expect(getLyricMock).not.toHaveBeenCalled();
        expect(cloudSearchMock).not.toHaveBeenCalled();
    });

    it('keeps the preferred lyric source ahead of the metadata source', async () => {
        searchQQLyricsMock.mockResolvedValue([
            { id: 202, name: 'Correct title', durationMs: 200000, artists: [{ id: 3, name: 'Correct artist' }], album: { id: 4, name: 'Correct album' }, qqMid: 'preferred-mid' },
        ]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            preferredSource: 'qq',
            metadataCandidate: { source: 'netease', songId: 987 },
        }) as any;

        expect(result).toMatchObject({ source: 'qq', id: 202, qqMid: 'preferred-mid' });
        expect(getLyricMock).not.toHaveBeenCalled();
        expect(cloudSearchMock).not.toHaveBeenCalled();
    });

    it('continues to other providers when an exact NetEase result is not word-by-word', async () => {
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]line lyric' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: 'line lyric',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false,
            chorusRanges: [],
        });
        searchQQLyricsMock.mockResolvedValue([
            { id: 202, name: 'Correct title', durationMs: 200000, artists: [{ id: 3, name: 'Correct artist' }], album: { id: 4, name: 'Correct album' }, qqMid: 'word-mid' },
        ]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            preferredSource: 'netease',
            metadataCandidate: { source: 'netease', songId: 987 },
        }) as any;

        expect(getLyricMock).toHaveBeenCalledWith(987);
        expect(searchQQLyricsMock).toHaveBeenCalledWith('Correct title - Correct artist - Correct album', 10, 0);
        expect(result).toMatchObject({ source: 'qq', id: 202, qqMid: 'word-mid' });
        expect(cloudSearchMock).not.toHaveBeenCalled();
    });

    it('uses a selected QQ mid to probe preferred QQ AMLLDB lyrics', async () => {
        searchQQLyricsMock.mockResolvedValue([
            { id: 'selected-mid', name: 'Correct title', durationMs: 200000, artists: [{ id: 3, name: 'Correct artist' }], album: { id: 4, name: 'Correct album' }, qqMid: 'selected-mid', sourceRef: { kind: 'online' as const, providerId: 'qq', mediaId: 'selected-mid', providerData: { songId: 202 } } },
        ]);
        fetchAmllDbLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Correct title', 'Correct artist', 200000, {
            album: 'Correct album',
            preferredSource: 'amll',
            metadataCandidate: { source: 'qq', songId: 'selected-mid' },
        }) as any;

        expect(searchQQLyricsMock).toHaveBeenCalledWith('Correct title - Correct artist - Correct album', 10, 0);
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('qq', ['selected-mid', '202']);
        expect(result).toMatchObject({ source: 'amll', id: 'selected-mid', matchedLyricsProviderPlatform: 'qq' });
        expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        expect(cloudSearchMock).not.toHaveBeenCalled();
    });

    it('falls back to QQ Music if NetEase match does not have word-by-word lyrics', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]test' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: 'test',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false
        });

        searchQQLyricsMock.mockResolvedValue([
            { id: 201, name: 'Song Title', durationMs: 201000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' }
        ]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000) as any;
        expect(result).not.toBeNull();
        expect(result.source).toBe('qq');
        expect(result.id).toBe(201);
        expect(result.qqMid).toBe('mid123');
        expect(searchKugouLyricsMock).not.toHaveBeenCalled();
    });

    // 中-2（维护者定）：本地歌、「自动使用最佳歌词」关、没有已选身份 → 只问一个源，同一套打分，不跨源、不挑逐字、不探 AMLL。
    describe('asking one source only', () => {
        const qqSong = {
            id: 201,
            qqMid: 'qq-mid',
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 2, name: 'Album' },
            durationMs: 200000,
            sourceRef: { kind: 'online' as const, providerId: 'qq', mediaId: 'qq-mid' },
        };

        it('takes that source\'s line-by-line lyrics and asks no other source', async () => {
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            const lines = createLyrics(false);
            fetchQQLyricsMock.mockResolvedValue(lines);
            const kugouSearch = vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs');

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: 'Album', onlySource: 'qq' });

            expect(result).toMatchObject({ source: 'qq', id: 201, lyrics: lines });
            expect(cloudSearchMock).not.toHaveBeenCalled();
            expect(kugouSearch).not.toHaveBeenCalled();
            expect(fetchAmllDbLyricsMock).not.toHaveBeenCalled();
            expect(searchAmllDbSongsMock).not.toHaveBeenCalled();
        });

        it('scores that source\'s songs as always: a same-title song by another artist is not taken, and nothing falls back', async () => {
            searchQQLyricsMock.mockResolvedValue([{ ...qqSong, artists: [{ id: 9, name: 'Someone Else' }], album: { id: 3, name: 'Other' } }]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const kugouSearch = vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs');

            await expect(autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: 'Album', onlySource: 'qq' })).resolves.toBeNull();

            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
            expect(cloudSearchMock).not.toHaveBeenCalled();
            expect(kugouSearch).not.toHaveBeenCalled();
            expect(fetchAmllDbLyricsMock).not.toHaveBeenCalled();
            // Not even AMLL DB's own search, which the full pick asks when no platform candidate gives AMLL DB lyrics.
            expect(searchAmllDbSongsMock).not.toHaveBeenCalled();
        });

        // The album does not stand in for an artist written alike that differs: a soundtrack's "Main Theme" is on many.
        it('does not take a same-title song of the same length by another artist on an album of the same name', async () => {
            searchQQLyricsMock.mockResolvedValue([{ ...qqSong, artists: [{ id: 9, name: 'Someone Else' }] }]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

            await expect(autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: 'Album', onlySource: 'qq' })).resolves.toBeNull();

            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });
    });

    it('returns a high-confidence line-by-line fallback when no source has word-by-word lyrics', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]line lyric' });
        const lineByLineLyrics = createLyrics(false);
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: lineByLineLyrics,
            mainLrc: 'line lyric',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false,
            chorusRanges: [],
        });
        searchQQLyricsMock.mockResolvedValue([]);
        const kugouProvider = getOnlineMusicProvider('kugou')!;
        const kugouSearchSpy = vi.spyOn(kugouProvider.search!, 'searchSongs').mockResolvedValue({
            items: [],
            hasMore: false,
            nextOffset: 0,
        });

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'netease',
        }) as any;

        expect(result).toMatchObject({
            source: 'netease',
            id: '101',
            lyrics: lineByLineLyrics,
        });
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['101']);
        expect(searchQQLyricsMock).toHaveBeenCalled();
        expect(kugouSearchSpy).toHaveBeenCalled();
        kugouSearchSpy.mockRestore();
    });

    it('stops matching when the NetEase candidate is pure music', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lrc: { lyric: '[00:00.00]纯音乐，请欣赏' } });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: null,
            mainLrc: '[00:00.00]纯音乐，请欣赏',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: true,
            chorusRanges: []
        });

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'netease' });

        expect(result).toEqual({ isPureMusic: true, source: 'netease', id: '101' });
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
        expect(searchKugouLyricsMock).not.toHaveBeenCalled();
    });

    it('stops matching when the preprocessed NetEase candidate is pure music', async () => {
        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'netease',
            neteaseCandidate: {
                id: 101,
                lyrics: null,
                isPureMusic: true,
                chorusRanges: []
            }
        });

        expect(result).toEqual({ isPureMusic: true, source: 'netease', id: 101 });
        expect(cloudSearchMock).not.toHaveBeenCalled();
        expect(getLyricMock).not.toHaveBeenCalled();
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
        expect(searchKugouLyricsMock).not.toHaveBeenCalled();
    });

    it('normalizes accidental ms * 1000 durations before filtering candidates', async () => {
        cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
        searchQQLyricsMock.mockResolvedValue([
            {
                id: 201,
                name: 'Night of Bloom',
                durationMs: 286000,
                artists: [{ id: 1, name: 'Kirara Magic' }, { id: 2, name: 'Xomu' }, { id: 3, name: 'nayuta' }],
                album: { id: 0, name: '' },
                qqMid: 'mid-night'
            }
        ]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric(
            'Night of Bloom (feat. nayuta)',
            'Kirara Magic/Xomu/nayuta',
            286000000
        ) as any;

        expect(result.source).toBe('qq');
        expect(result.qqMid).toBe('mid-night');
    });

    it('scores the top 10 QQ results and fetches only the highest scoring candidate', async () => {
        cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
        const distractors = [
            { id: 200, name: 'Night Of Bloom (Starling Remix)', durationMs: 286000, artists: [{ id: 1, name: 'Xomu' }, { id: 2, name: 'StarlingEDM' }, { id: 3, name: 'nayuta' }], album: { id: 0, name: '' }, qqMid: 'remix' },
            { id: 201, name: 'Night of Bloom', durationMs: 286000, artists: [{ id: 1, name: 'Ayrex' }], album: { id: 0, name: '' }, qqMid: 'wrong-artist-1' },
            { id: 202, name: 'Night of Bloom', durationMs: 286000, artists: [{ id: 1, name: 'Nightcore Vibe' }], album: { id: 0, name: '' }, qqMid: 'wrong-artist-2' },
            { id: 203, name: 'Night of Bloom (K歌版)', durationMs: 286000, artists: [{ id: 1, name: '東京都立中央精神病院院長' }], album: { id: 0, name: '' }, qqMid: 'karaoke' },
            { id: 204, name: 'Night of Bloom remix', durationMs: 286000, artists: [{ id: 1, name: 'Gphuuuuuc' }], album: { id: 0, name: '' }, qqMid: 'remix-2' }
        ];
        const correct = {
            id: 205,
            name: 'Night of Bloom',
            durationMs: 286000,
            artists: [{ id: 1, name: 'Kirara Magic' }, { id: 2, name: 'Xomu' }, { id: 3, name: 'nayuta' }],
            album: { id: 1, name: 'Night of Bloom' },
            qqMid: 'correct-mid'
        };
        searchQQLyricsMock.mockResolvedValue([...distractors, correct]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric(
            'Night of Bloom (feat. nayuta)',
            'Kirara Magic/Xomu/nayuta',
            286000,
            { album: 'Night of Bloom' }
        ) as any;

        expect(searchQQLyricsMock).toHaveBeenCalledWith(
            'Night of Bloom (feat. nayuta) - Kirara Magic/Xomu/nayuta - Night of Bloom',
            10,
            0
        );
        expect(fetchQQLyricsMock).toHaveBeenCalledTimes(1);
        expect(fetchQQLyricsMock).toHaveBeenCalledWith(
            expect.objectContaining({ id: 205, qqMid: 'correct-mid' }));
        expect(result.source).toBe('qq');
        expect(result.qqMid).toBe('correct-mid');
    });

    it('takes the singer\'s own recording of a cover whose title names the singer', async () => {
        cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
        const original = { id: 210, name: 'Henceforth', durationMs: 240000, artists: [{ id: 1, name: 'Orangestar' }, { id: 2, name: 'IA' }], album: { id: 3, name: 'Henceforth' }, qqMid: 'original' };
        const cover = { id: 211, name: 'Henceforth', durationMs: 240000, artists: [{ id: 4, name: '結城さくな' }], album: { id: 0, name: '' }, qqMid: 'cover' };
        searchQQLyricsMock.mockResolvedValue([original, cover]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Henceforth / 結城さくな(Cover)', 'Sakuna Ch. 結城さくな', 240000);

        expect(searchQQLyricsMock).toHaveBeenCalledWith('Henceforth (Cover) - Sakuna Ch. 結城さくな', 10, 0);
        expect(fetchQQLyricsMock).toHaveBeenCalledTimes(1);
        expect(fetchQQLyricsMock).toHaveBeenCalledWith(expect.objectContaining({ qqMid: 'cover' }));
        expect(result).toMatchObject({ source: 'qq', qqMid: 'cover' });
    });

    // A cover with no lyrics of its own may take the original's, as the last resort, when its title carries a cover mark,
    // reads without it as the original's title, naming the same cut, and the lengths match; never otherwise.
    describe('a cover with no lyrics of its own', () => {
        const qqEntry = (qqMid: string, name: string, singer: string, album: string, durationMs = 200000) => ({
            id: qqMid, name, durationMs, artists: [{ id: 1, name: singer }], album: { id: 2, name: album }, qqMid,
        });
        const noOtherSources = () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs').mockResolvedValue({ items: [], hasMore: false, nextOffset: 0 });
        };
        beforeEach(() => {
            noOtherSources();
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
        });

        it.each([
            ['Lemon (Cover)', 'Ado', 'Covers', 'Lemon', '米津玄師'],
            ['夜に駆ける (Cover)', 'Sakuna Ch. 結城さくな', '歌ってみた', '夜に駆ける', 'YOASOBI'],
            ['Henceforth / 結城さくな(Cover)', 'Sakuna Ch. 結城さくな', '', 'Henceforth', 'Orangestar'],
            ['Lemon（Cover：米津玄師）', 'Ado', 'Covers', 'Lemon', '米津玄師'],
        ])('takes the original\'s lyrics for %s when the lengths match, and none when they do not', async (title, artist, album, originalTitle, originalSinger) => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', originalTitle, originalSinger, originalTitle)]);
            expect(await autoMatchBestLyric(title, artist, 200000, { album })).toMatchObject({ source: 'qq', qqMid: 'original', coverTimingOnly: true });

            fetchQQLyricsMock.mockClear();
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', originalTitle, originalSinger, originalTitle, 205000)]);
            expect(await autoMatchBestLyric(title, artist, 200000, { album })).toBeNull();
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });

        // A title naming its singer alone does not say the song is a cover: another singer's song of that name is
        // someone else's.
        it.each([
            ['Lemon / Ado', 'Ado', 'Lemon', '米津玄師'],
            ['Stay / Aimer', 'Aimer', 'Stay', 'Justin Bieber'],
            ['YOASOBI - 夜に駆ける', 'YOASOBI', '夜に駆ける', '某翻唱'],
        ])('takes nothing for %s, a title that names its singer but marks no cover', async (title, artist, otherTitle, otherSinger) => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('other', otherTitle, otherSinger, 'Other Album')]);
            expect(await autoMatchBestLyric(title, artist, 200000, { album: 'Some Album' })).toBeNull();
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });

        it.each([
            ['Song Title (Cover)', 'Song Title (Instrumental)'],
            ['Song Title (Cover)', 'Song Title (Remix)'],
            ['Lemon (Cover)', 'Lemon (Live)'],
            ['Lemon (Cover)', 'Melon'],
            ['Hello (Cover)', 'Hole'],
            ['Stay (Cover)', 'Stray'],
        ])('takes nothing for %s from %s of the same length', async (title, otherTitle) => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('other', otherTitle, 'Someone Else', 'Other Album')]);
            expect(await autoMatchBestLyric(title, 'Cover Singer', 200000)).toBeNull();
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });

        it.each([
            ['打上花火【中文翻唱】', '打上花火', 'DAOKO'],
            ['Lemon (English Cover)', 'Lemon', '米津玄師'],
            ['紅蓮華 (粤语翻唱)', '紅蓮華', 'LiSA'],
            ['Lemon (Cover：米津玄師)', 'Lemon', '別人'],
        ])('takes nothing for %s from %s by %s, not the singer its mark names', async (title, otherTitle, otherSinger) => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('other', otherTitle, otherSinger, otherTitle)]);
            expect(await autoMatchBestLyric(title, 'Cover Singer', 200000)).toBeNull();
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });

        // The original may be a backing track its title does not say: its source's pure-music verdict is not the cover's.
        it('gives no pure-music verdict from an original taken on the lengths alone', async () => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', 'Lemon', '米津玄師', 'Lemon')]);
            vi.spyOn(qqProvider().lyrics!, 'getLyrics').mockResolvedValue({ lyrics: null, isPureMusic: true });
            expect(await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000)).toBeNull();
        });

        // Searched again without the album, the original found with it is the one kept for the cover's timing.
        it('keeps the original found with the album for the cover\'s timing over one found without it', async () => {
            searchQQLyricsMock.mockImplementation(async query => [qqEntry(query.includes('Covers') ? 'with-album' : 'without-album', 'Lemon', '米津玄師', 'Lemon')]);
            expect(await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000, { album: 'Covers', retryWithoutAlbum: true }))
                .toMatchObject({ source: 'qq', qqMid: 'with-album', coverTimingOnly: true });
            expect(searchQQLyricsMock.mock.calls.map(call => call[0])).toEqual(['Lemon (Cover) - Ado - Covers', 'Lemon (Cover) - Ado']);
        });

        it('takes the cover singer\'s own lyrics over the original\'s', async () => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', 'Lemon', '米津玄師', 'Lemon'), qqEntry('cover', 'Lemon', 'Ado', 'Covers')]);
            const result = await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000, { album: 'Covers' });
            expect(result).toMatchObject({ source: 'qq', qqMid: 'cover' });
            expect(result).not.toHaveProperty('coverTimingOnly');
        });

        it('takes another source\'s lines of the cover singer\'s own over the original\'s words', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [{ id: 101, name: 'Lemon', dt: 200000, ar: [{ name: 'Ado' }], al: { id: 3, name: 'Covers' } }] } });
            getLyricMock.mockResolvedValue({});
            processNeteaseLyricsMock.mockResolvedValue({ lyrics: createLyrics(false), isPureMusic: false });
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', 'Lemon', '米津玄師', 'Lemon')]);
            expect(await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000, { album: 'Covers' })).toMatchObject({ source: 'netease' });
        });

        it('leaves a song with lyrics of its own as it is', async () => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', 'Lemon', '米津玄師', 'Lemon')]);
            expect(await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000, { songHasLyrics: true })).toBeNull();

            const kugouSong = {
                id: 'KUGOU-HASH', kgHash: 'KUGOU-HASH', name: 'Lemon (Cover)', durationMs: 200000,
                artists: [{ id: 1, name: 'Ado' }], album: { id: 0, name: '' },
                sourceRef: { kind: 'online' as const, providerId: 'kugou', mediaId: 'KUGOU-HASH' },
            };
            const result = await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000, {
                providerCandidate: {
                    providerId: 'kugou' as AutoMatchProviderCandidate['providerId'],
                    song: kugouSong,
                    lyricsResult: { lyrics: createLyrics(false), isPureMusic: false },
                },
            });
            expect(result).not.toMatchObject({ qqMid: 'original' });
        });

        // A song its platform calls pure music has its answer (hasOwnLyricAnswer, which playback and prefetch pass on).
        it('takes no original for a song its platform calls pure music', async () => {
            searchQQLyricsMock.mockResolvedValue([qqEntry('original', 'Lemon', '米津玄師', 'Lemon')]);
            const ytmSong = {
                id: 'ytm-song', name: 'Lemon (Cover)', durationMs: 200000, artists: [{ id: 1, name: 'Ado' }], album: { id: 0, name: '' },
                sourceRef: { kind: 'online' as const, providerId: 'ytm', mediaId: 'ytm-song' },
            };
            const result = await autoMatchBestLyric('Lemon (Cover)', 'Ado', 200000, {
                providerCandidate: {
                    providerId: 'ytm' as AutoMatchProviderCandidate['providerId'],
                    song: ytmSong,
                    lyricsResult: { lyrics: null, isPureMusic: true },
                },
            });
            expect(result).not.toMatchObject({ qqMid: 'original' });
            expect(hasOwnLyricAnswer(null, true)).toBe(true);
            expect(hasOwnLyricAnswer(createLyrics(false), false)).toBe(true);
            expect(hasOwnLyricAnswer(null, false)).toBe(false);
        });

        it('asks the artist\'s other name before taking the original on the lengths alone', async () => {
            searchQQLyricsMock.mockImplementation(async (query: string) => query.includes('結城さくな')
                ? [qqEntry('cover', 'Lemon', '結城さくな', 'Covers')]
                : [qqEntry('original', 'Lemon', '米津玄師', 'Lemon')]);
            const result = await autoMatchBestLyric('Lemon (Cover)', 'Sakuna', 200000, { alternateArtist: async () => '結城さくな' });
            expect(result).toMatchObject({ source: 'qq', qqMid: 'cover' });
        });

        // A search under the song's other title that finds only the original on the timing does not displace the lines
        // the first search found by the song's identity.
        it('keeps the lines found by identity over an original found under the other title', async () => {
            cloudSearchMock.mockImplementation(async (query: string) => query.includes('レモン')
                ? { result: { songs: [{ id: 101, name: 'レモン', dt: 200000, ar: [{ name: 'Ado' }], al: { id: 3, name: 'Covers' } }] } }
                : { result: { songs: [] } });
            getLyricMock.mockResolvedValue({});
            processNeteaseLyricsMock.mockResolvedValue({ lyrics: createLyrics(false), isPureMusic: false });
            searchQQLyricsMock.mockImplementation(async (query: string) => query.includes('Lemon') ? [qqEntry('original', 'Lemon', '米津玄師', 'Lemon')] : []);

            const result = await autoMatchBestLyric('レモン', 'Ado', 200000, { searchAlias: async () => ({ song: qqEntry('alias', 'Lemon (Cover)', 'Ado', ''), title: 'Lemon (Cover)', artist: 'Ado' }) });

            expect(result).toMatchObject({ source: 'netease' });
            expect(result).not.toHaveProperty('coverTimingOnly');
        });

        it('asks the artist\'s other name after the other title finds only an original on the timing, and falls back to it', async () => {
            searchQQLyricsMock.mockImplementation(async (query: string) => query.includes('結城さくな')
                ? [qqEntry('cover', 'Lemon', '結城さくな', 'Covers')]
                : query.includes('Lemon') ? [qqEntry('original', 'Lemon', '米津玄師', 'Lemon')] : []);
            const alternateArtist = vi.fn(async () => '結城さくな');
            const searchAlias = async () => ({ song: qqEntry('alias', 'Lemon (Cover)', 'Sakuna', ''), title: 'Lemon (Cover)', artist: 'Sakuna' });

            expect(await autoMatchBestLyric('Lemon', 'Sakuna', 200000, { searchAlias, alternateArtist })).toMatchObject({ qqMid: 'cover' });
            expect(alternateArtist).toHaveBeenCalledOnce();

            const nothingElse = vi.fn(async () => 'Nobody');
            expect(await autoMatchBestLyric('Lemon', 'Sakuna', 200000, { searchAlias, alternateArtist: nothingElse }))
                .toMatchObject({ qqMid: 'original', coverTimingOnly: true });
            expect(nothingElse).toHaveBeenCalledOnce();
        });

        // #1415: a song with no cover mark is not given another singer's cover of the same name, its length close or not.
        it.each([
            ['I wish (Covered by 椎名真昼)', '椎名真昼(CV.石見舞菜香)'],
            ['I wish', '椎名真昼（石見舞菜香）'],
        ])('takes no %s by %s for I wish by 来栖りん', async (otherTitle, otherSinger) => {
            for (const durationMs of [192000, 194000]) {
                searchQQLyricsMock.mockResolvedValue([qqEntry('other', otherTitle, otherSinger, '夏祭り', durationMs)]);
                expect(await autoMatchBestLyric('I wish', '来栖りん', 192000)).toBeNull();
            }
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });

        // #1395: an OST's "Main Theme" is not another album's, by another artist, under a similar name.
        it.each([5000, 180000])('takes no Main Theme by another artist from a similar album (%i ms)', async (durationMs) => {
            searchQQLyricsMock.mockResolvedValue([
                qqEntry('other', 'Main Theme', 'RADWIMPS', 'Kumo no Mukou Original Soundtrack Complete Edition', durationMs),
                qqEntry('other-2', 'Main Theme', '天門', 'Hoshi wo Ou Kodomo Original Soundtrack', durationMs),
            ]);
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 5000, { album: 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack' })).toBeNull();
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });
    });

    // A singer QQ lists under another name (lyrics@1.getArtistAliases): asked only when no candidate was taken and one
    // would be but for the singer's name. Each case has artist ids of its own: the host keeps what it was told a while.
    describe('a singer QQ writes another way', () => {
        const lyricsOfQq = () => qqProvider().lyrics as unknown as Record<string, unknown>;
        let original: unknown;
        let hadMember = false;
        beforeEach(() => {
            hadMember = 'getArtistAliases' in lyricsOfQq();
            original = lyricsOfQq().getArtistAliases;
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs').mockResolvedValue({ items: [], hasMore: false, nextOffset: 0 });
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
        });
        afterEach(() => {
            if (hadMember) lyricsOfQq().getArtistAliases = original;
            else delete lyricsOfQq().getArtistAliases;
        });
        const marigold = (artistId: string) => ({
            id: `mari-${artistId}`, qqMid: `mari-${artistId}`, name: 'マリーゴールド (金盏花)', durationMs: 308000,
            artists: [{ id: artistId, name: '爱缪' }], album: { id: 2, name: 'マリーゴールド' },
        });

        it('takes マリーゴールド by 爱缪 for the song by あいみょん', async () => {
            searchQQLyricsMock.mockResolvedValue([marigold('lyr-aimyon-1')]);
            const aliases = vi.fn(async () => ({ 'lyr-aimyon-1': ['あいみょん'] }));
            lyricsOfQq().getArtistAliases = aliases;
            expect(await autoMatchBestLyric('マリーゴールド', 'あいみょん', 308000, { album: 'マリーゴールド' })).toMatchObject({ source: 'qq', qqMid: 'mari-lyr-aimyon-1' });
            expect(aliases).toHaveBeenCalledTimes(1);
        });

        it('matches and asks as before for a source without the member', async () => {
            delete lyricsOfQq().getArtistAliases;
            searchQQLyricsMock.mockResolvedValue([marigold('lyr-aimyon-2')]);
            expect(await autoMatchBestLyric('マリーゴールド', 'あいみょん', 308000, { album: 'マリーゴールド' })).toBeNull();
            expect(searchQQLyricsMock).toHaveBeenCalledTimes(1);
            expect(fetchQQLyricsMock).not.toHaveBeenCalled();
        });

        it('goes on without aliases when asking for them fails', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            searchQQLyricsMock.mockResolvedValue([marigold('lyr-aimyon-3')]);
            lyricsOfQq().getArtistAliases = vi.fn(async () => { throw new Error('offline'); });
            expect(await autoMatchBestLyric('マリーゴールド', 'あいみょん', 308000, { album: 'マリーゴールド' })).toBeNull();
            warn.mockRestore();
        });
    });

    // With `retryWithoutAlbum` (local and Navidrome songs), a source whose search with the album answers with no song
    // taken is searched once more without it, in the first round only (the given title and artist). The song is still
    // scored against its album; a failed or timed-out search is not made again. Without it (online songs) one search.
    describe('searching again without the album', () => {
        const ALBUM = 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack';
        // The album is cut to 48 characters in the query (searchQuery.ts).
        const WITH_ALBUM = 'Main Theme - TENMON - Kumo no Mukou, Yakusoku no Basho Original Soundt';
        const WITHOUT_ALBUM = 'Main Theme - TENMON';
        const lyricsOfQq = () => qqProvider().lyrics as unknown as Record<string, unknown>;
        const qqOf = (name: string, artistName: string, album: string, durationMs: number) => ({
            id: `qq-${durationMs}`, qqMid: `qq-${durationMs}`, name, durationMs,
            artists: [{ id: 'tenmon-1', name: artistName }], album: { id: 8, name: album },
        });
        const otherTheme = qqOf('MainTheme', '天门', '「彼女と彼女の猫」-Soundtracks', 83000);
        const ostTheme = qqOf('メインテーマ (Main Theme)', '天门', '劇場映画「雲のむこう、約束の場所 」SoundTracks', 88000);
        let original: unknown;
        let hadMember = false;
        let aliases: ReturnType<typeof vi.fn>;
        const qqQueries = () => searchQQLyricsMock.mock.calls.map(call => call[0]);
        beforeEach(() => {
            resetArtistAliasCache();
            hadMember = 'getArtistAliases' in lyricsOfQq();
            original = lyricsOfQq().getArtistAliases;
            // QQ lists 天门 as てんもん (the alias calibration of #1395), not as TENMON.
            aliases = vi.fn(async () => ({ 'tenmon-1': ['てんもん'] }));
            lyricsOfQq().getArtistAliases = aliases;
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs').mockResolvedValue({ items: [], hasMore: false, nextOffset: 0 });
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            // #1395 as QQ answers it: nothing for the query with the album; without it, another OST's theme and this one's.
            searchQQLyricsMock.mockImplementation(async query => (query.includes('Kumo') ? [] : [otherTheme, ostTheme]));
        });
        afterEach(() => {
            if (hadMember) lyricsOfQq().getArtistAliases = original;
            else delete lyricsOfQq().getArtistAliases;
        });

        it('takes メインテーマ (Main Theme) by 天门 found without the album (#1395)', async () => {
            const result = await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM, retryWithoutAlbum: true });
            expect(result).toMatchObject({ source: 'qq', id: ostTheme.id, qqMid: ostTheme.qqMid });
            expect(qqQueries()).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
            // The search without the album asks the aliases as the first one would have.
            expect(aliases).toHaveBeenCalledTimes(1);
        });

        it('searches once without the option, as for an online song', async () => {
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM })).toBeNull();
            expect(qqQueries()).toEqual([WITH_ALBUM]);
        });

        it('searches again for the song picked in the metadata dialog when only it is wanted', async () => {
            const metadataCandidate = { source: 'qq' as const, songId: ostTheme.id };
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM, retryWithoutAlbum: true, metadataCandidate, exactMatchOnly: true }))
                .toMatchObject({ source: 'qq', id: ostTheme.id });
            expect(qqQueries()).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
        });

        it('does not search again when the search with the album fails', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            searchQQLyricsMock.mockRejectedValue(new Error('network'));
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM, retryWithoutAlbum: true })).toBeNull();
            expect(qqQueries()).toEqual([WITH_ALBUM]);
            warn.mockRestore();
        });

        it('does not search again when the search with the album times out', async () => {
            vi.useFakeTimers();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                searchQQLyricsMock.mockImplementation(query => (query.includes('Kumo') ? new Promise(() => {}) : Promise.resolve([otherTheme, ostTheme])));
                const pending = autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM, retryWithoutAlbum: true });
                await vi.advanceTimersByTimeAsync(20_000);
                await expect(pending).resolves.toBeNull();
                expect(qqQueries()).toEqual([WITH_ALBUM]);
            } finally {
                warn.mockRestore();
                vi.useRealTimers();
            }
        });

        it('does not search again when the search with the album finds a song taken', async () => {
            const asWritten = qqOf('Main Theme', 'TENMON', ALBUM, 88000);
            searchQQLyricsMock.mockResolvedValue([asWritten]);
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM, retryWithoutAlbum: true })).toMatchObject({ source: 'qq', id: asWritten.id });
            expect(qqQueries()).toEqual([WITH_ALBUM]);
        });

        it('searches once for a song with no album', async () => {
            searchQQLyricsMock.mockResolvedValue([]);
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { retryWithoutAlbum: true })).toBeNull();
            expect(qqQueries()).toEqual([WITHOUT_ALBUM]);
        });

        it('does not search again without the album under the alias or the other artist name', async () => {
            searchQQLyricsMock.mockResolvedValue([]);
            const searchAlias = vi.fn(async () => ({ song: {} as SongResult, title: 'メインテーマ', artist: '天門' }));
            const alternateArtist = vi.fn(async () => 'てんもん');
            expect(await autoMatchBestLyric('Main Theme', 'TENMON', 88000, { album: ALBUM, retryWithoutAlbum: true, searchAlias, alternateArtist })).toBeNull();
            expect(qqQueries()).toEqual([
                WITH_ALBUM,
                WITHOUT_ALBUM,
                'メインテーマ - 天門 - Kumo no Mukou, Yakusoku no Basho Original Soundt',
                'Main Theme - てんもん - Kumo no Mukou, Yakusoku no Basho Original Soundt',
            ]);
        });
    });

    it('applies KuGou active-provider chorus ranges to a QQ best lyric match', async () => {
        const kugouSong = {
            id: 'KUGOU-HASH',
            kgHash: 'KUGOU-HASH',
            name: 'Song Title',
            durationMs: 200000,
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 0, name: '' },
            sourceRef: { kind: 'online' as const, providerId: 'kugou', mediaId: 'KUGOU-HASH' },
        };

        searchQQLyricsMock.mockResolvedValue([
            { id: 201, name: 'Song Title', durationMs: 201000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' }
        ]);
        fetchQQLyricsMock.mockResolvedValue({
            lines: [
                { fullText: 'Verse', startTime: 10, endTime: 20, words: [] },
                { fullText: 'API Chorus', startTime: 40, endTime: 45, words: [], isChorus: true, chorusEffect: 'bars' }
            ],
            isWordByWord: true
        });

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'qq',
            providerCandidate: {
                // A source mod's lyric source: the host's own list no longer names it.
                providerId: 'kugou' as AutoMatchProviderCandidate['providerId'],
                song: kugouSong,
                lyricsResult: {
                    lyrics: createLyrics(false),
                    mainText: 'test',
                    isPureMusic: false,
                    chorusRanges: [{ startTime: 34, endTime: 89 }],
                },
            },
        }) as any;

        expect(result.source).toBe('qq');
        expect(fetchQQLyricsMock).toHaveBeenCalledWith(
            expect.objectContaining({ id: 201 }));
        expect(result.lyrics.lines[0].isChorus).toBeUndefined();
        expect(result.lyrics.lines[0].chorusEffect).toBeUndefined();
        // The QQ lyric's own mark carries no origin (a guess): KuGou's range is put over it as the source's chorus.
        expect(result.lyrics.lines[1].isChorus).toBe(true);
        expect(result.lyrics.lines[1].chorusOrigin).toBe('source');
        expect(['bars', 'circles', 'beams']).toContain(result.lyrics.lines[1].chorusEffect);
        expect(result.lyrics.sourceChorusRanges).toEqual([{ startTime: 34, endTime: 89 }]);
    });

    it('reuses a preprocessed NetEase candidate for the same song id', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        searchQQLyricsMock.mockResolvedValue([
            { id: 201, name: 'Song Title', durationMs: 201000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' }
        ]);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'netease',
            neteaseCandidate: {
                id: 101,
                lyrics: createLyrics(false),
                chorusRanges: [{ startTime: 71.288, endTime: 100.79 }]
            }
        }) as any;

        expect(result.source).toBe('qq');
        expect(cloudSearchMock).not.toHaveBeenCalled();
        expect(getLyricMock).not.toHaveBeenCalled();
        expect(processNeteaseLyricsMock).not.toHaveBeenCalled();
        expect(fetchQQLyricsMock).toHaveBeenCalledWith(
            expect.objectContaining({ id: 201 }));
    });

    it('returns the preprocessed NetEase candidate directly when it is word-by-word', async () => {
        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'netease',
            neteaseCandidate: {
                id: 101,
                lyrics: createLyrics(true),
                chorusRanges: [{ startTime: 10, endTime: 30 }]
            }
        }) as any;

        expect(result.source).toBe('netease');
        expect(result.id).toBe(101);
        expect(cloudSearchMock).not.toHaveBeenCalled();
        expect(getLyricMock).not.toHaveBeenCalled();
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
        expect(searchKugouLyricsMock).not.toHaveBeenCalled();
    });

    it('prioritizes AMLLDB when preferred and a NetEase candidate id has TTML', async () => {
        fetchAmllDbLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'amll',
            neteaseCandidate: {
                id: 101,
                lyrics: createLyrics(false),
                chorusRanges: []
            }
        }) as any;

        expect(result.source).toBe('amll');
        expect(result.id).toBe(101);
        expect(result.matchedLyricsProviderPlatform).toBe('ncm');
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['101']);
        expect(cloudSearchMock).not.toHaveBeenCalled();
        expect(fetchQQLyricsMock).not.toHaveBeenCalled();
    });

    it('tries AMLLDB for the NetEase id before falling back to QQ or Kugou', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]test' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: 'test',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false
        });
        fetchAmllDbLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'netease' }) as any;

        expect(result.source).toBe('amll');
        expect(result.matchedLyricsProviderPlatform).toBe('ncm');
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['101']);
        expect(searchQQLyricsMock).not.toHaveBeenCalled();
        expect(searchKugouLyricsMock).not.toHaveBeenCalled();
    });

    it('does not probe QQ AMLLDB after the automatic NCM AMLLDB probe misses', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]test' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: 'test',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false
        });
        searchQQLyricsMock.mockResolvedValue([
            { id: 201, name: 'Song Title', durationMs: 201000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' }
        ]);
        fetchAmllDbLyricsMock.mockResolvedValue(null);
        fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
            preferredSource: 'amll'
        }) as any;

        expect(result.source).toBe('qq');
        expect(result.id).toBe(201);
        expect(result.qqMid).toBe('mid123');
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledTimes(1);
        expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['101']);
        expect(fetchAmllDbLyricsMock).not.toHaveBeenCalledWith('qq', expect.arrayContaining(['201']));
        expect(fetchQQLyricsMock).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    });

    it('preserves AMLLDB TTML chorus markers instead of fetching NetEase chorus ranges', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        getLyricMock.mockResolvedValue({ lyric: '[00:00.00]test' });
        processNeteaseLyricsMock.mockResolvedValue({
            lyrics: createLyrics(false),
            mainLrc: 'test',
            yrcLrc: null,
            transLrc: '',
            isPureMusic: false
        });
        fetchAmllDbLyricsMock.mockResolvedValue({
            lines: [
                { fullText: 'Chorus', startTime: 10, endTime: 20, words: [], isChorus: true, chorusEffect: 'bars' }
            ],
            isWordByWord: true
        });

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000) as any;

        expect(result.source).toBe('amll');
        expect(result.lyrics.lines[0].isChorus).toBe(true);
    });

    it('falls back to Kugou when QQ returns an empty word-by-word lyric object', async () => {
        cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
        searchQQLyricsMock.mockResolvedValue([{
            id: 201,
            name: 'Song Title',
            durationMs: 200000,
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 0, name: '' },
            qqMid: 'empty-mid',
        }]);
        fetchQQLyricsMock.mockResolvedValue({ lines: [], isWordByWord: true });
        const kugouProvider = getOnlineMusicProvider('kugou')!;
        vi.spyOn(kugouProvider.search!, 'searchSongs').mockResolvedValue({
            items: [{
                id: 301,
                name: 'Song Title',
                durationMs: 199000,
                artists: [{ id: 1, name: 'Artist Name' }],
                album: { id: 0, name: '' },
                kgHash: 'hash123',
                sourceRef: { kind: 'online', providerId: 'kugou', mediaId: 'hash123' },
            }],
            hasMore: false,
            nextOffset: 1,
        });
        vi.spyOn(kugouProvider.lyrics!, 'getLyrics').mockResolvedValue({
            lyrics: createLyrics(true),
            isPureMusic: false,
        });

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000) as any;
        expect(result).not.toBeNull();
        expect(result.source).toBe('kugou');
        expect(result.id).toBe(301);
        expect(result.kgHash).toBe('hash123');
        expect(fetchAmllDbLyricsMock).not.toHaveBeenCalledWith(expect.anything(), expect.arrayContaining(['301']));
    });

    // With no platform candidate, or none AMLL DB has lyrics under, AMLL DB's own search is asked: once per song,
    // taking only an entry whose title (with its version) and one artist name match, and whose lyrics fit the song's length.
    describe('AMLL DB\'s own search', () => {
        const amllEntry = (overrides: Partial<AmllApiSongItem> = {}): AmllApiSongItem => ({
            id: 1, filename: 'entry.ttml', createdAt: 0,
            musicNames: ['Song Title'], artistNames: ['Artist Name'], albumNames: ['Album'],
            ncmMusicIds: ['555'], qqMusicIds: [], appleMusicIds: [], spotifyIds: [], isrcs: [], authorIds: [], authorUsernames: [],
            ...overrides,
        });
        // No platform has a candidate: every platform search answers nothing.
        const platformsFindNothing = () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchQQLyricsMock.mockResolvedValue([]);
            vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs').mockResolvedValue({ items: [], hasMore: false, nextOffset: 0 });
        };
        // Its last line ends at `endSeconds`: within the 200 s songs below unless a case says otherwise.
        const lyricsEndingAt = (endSeconds: number, isWordByWord = true) => ({
            lines: [{ fullText: 'Test lyric', startTime: 0, endTime: 1, words: [] }, { fullText: 'Last line', startTime: endSeconds - 5, endTime: endSeconds, words: [] }],
            isWordByWord,
        });
        const lyricsUnder = (platform: 'ncm' | 'qq', id: string, { isWordByWord = true, endSeconds = 190 } = {}) => {
            fetchAmllDbLyricsMock.mockImplementation(async (askedPlatform, ids) => (
                askedPlatform === platform && ([] as unknown[]).concat(ids).map(String).includes(id) ? lyricsEndingAt(endSeconds, isWordByWord) : null
            ));
        };

        it('takes a hit whose title and artist match when no platform has a candidate', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555');

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: 'Album' });

            expect(result).toMatchObject({ source: 'amll', id: 555, matchedLyricsProviderPlatform: 'ncm', lyrics: { isWordByWord: true } });
            expect(searchAmllDbSongsMock).toHaveBeenCalledWith({ musicName: 'Song Title', artistName: 'Artist Name' }, expect.any(Number));
        });

        it('takes a hit kept under a QQ id only, naming QQ as the platform', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry({ ncmMusicIds: [], qqMusicIds: ['qq-mid-9'] })]);
            lyricsUnder('qq', 'qq-mid-9');

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000);

            expect(result).toMatchObject({ source: 'amll', id: 'qq-mid-9', qqMid: 'qq-mid-9', matchedLyricsProviderPlatform: 'qq' });
        });

        it('does not take a song of the same title by another artist', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry({ artistNames: ['Someone Else'] })]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: 'Album' })).toBeNull();
            expect(fetchAmllDbLyricsMock).not.toHaveBeenCalled();
        });

        it('takes a hit on another release of the song: the album only ranks the hits', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([
                amllEntry({ albumNames: ['Some Single'], ncmMusicIds: ['556'] }),
                amllEntry({ albumNames: ['THE BOOK'], ncmMusicIds: ['557'] }),
            ]);
            fetchAmllDbLyricsMock.mockResolvedValue(lyricsEndingAt(190));

            // The local album is neither: the hits pass all the same.
            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: '÷ (Deluxe)' })).toMatchObject({ source: 'amll', id: 556 });
            // Where one hit's album is the song's, that hit is taken over the first.
            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { album: 'THE BOOK' })).toMatchObject({ source: 'amll', id: 557 });
        });

        it('takes a hit whose third artist name is the song\'s artist', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry({ musicNames: ['夜に駆ける'], artistNames: ['Ayase', '幾田りら', 'YOASOBI'] })]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric('夜に駆ける', 'YOASOBI', 200000, { album: 'THE BOOK' })).toMatchObject({ source: 'amll', id: 555 });
        });

        it.each([
            ['a TV size of the song', 'アイドル', 'アイドル (TV Size)'],
            ['the song for its TV size', 'アイドル (TV Size)', 'アイドル'],
            ['an acoustic take', 'Song Title', 'Song Title (Acoustic)'],
            ['a piano version', 'Song Title', 'Song Title (Piano Ver.)'],
            ['a backing track', 'Song Title', 'Song Title (Off Vocal)'],
            ['a live take', 'Song Title', 'Song Title - Live'],
            ['a remix', 'Song Title', 'Song Title (Remix)'],
            ['a short version', 'Song Title', 'Song Title (Short Ver.)'],
            ['another language\'s version', 'Song Title (English Ver.)', 'Song Title (Japanese Ver.)'],
        ])('does not take %s', async (_case, title, entryTitle) => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry({ musicNames: [entryTitle] })]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric(title, 'Artist Name', 200000)).toBeNull();
            expect(fetchAmllDbLyricsMock).not.toHaveBeenCalled();
        });

        it('takes the cover singer\'s own entry for a song marked as a cover', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric('Song Title (Cover)', 'Artist Name', 200000)).toMatchObject({ source: 'amll', id: 555 });
        });

        it('does not take the original singer\'s entry for a song marked as a cover', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry({ artistNames: ['Original Singer'] })]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric('Song Title (Cover)', 'Artist Name', 200000)).toBeNull();
            expect(fetchAmllDbLyricsMock).not.toHaveBeenCalled();
        });

        it('takes a hit naming the same version as the song', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry({ musicNames: ['Song Title (Live)'] })]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric('Song Title (Live)', 'Artist Name', 200000)).toMatchObject({ source: 'amll', id: 555 });
        });

        it.each([
            ['ending well before the song does (another, shorter cut)', 89],
            ['running well past the song\'s end', 215],
        ])('does not take lyrics %s', async (_case, endSeconds) => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555', { endSeconds });

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000)).toBeNull();
        });

        it('takes lyrics of any length when the song\'s duration is not known', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555', { endSeconds: 89 });

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 0)).toMatchObject({ source: 'amll', id: 555 });
        });

        it('asks AMLL DB\'s own search when the search for the NetEase candidate fails', async () => {
            cloudSearchMock.mockRejectedValue(new Error('refused'));
            searchQQLyricsMock.mockResolvedValue([]);
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555');

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000)).toMatchObject({ source: 'amll', id: 555 });
            // Failed once in the run, it is not searched again: AMLL DB's own search was asked in its place.
            expect(cloudSearchMock).toHaveBeenCalledTimes(1);
            expect(searchAmllDbSongsMock).toHaveBeenCalled();
        });

        it('keeps a hit\'s lines as the fallback a later source\'s words still beat', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555', { isWordByWord: false });
            const qqSong = { id: 201, name: 'Song Title', durationMs: 200000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' };
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'amll' })).toMatchObject({ source: 'qq', id: 201 });
        });

        it('takes a hit\'s lines over a later source\'s lines, AMLL DB being asked first', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555', { isWordByWord: false });
            const qqSong = { id: 201, name: 'Song Title', durationMs: 200000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' };
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(false));
            vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs').mockResolvedValue({ items: [], hasMore: false, nextOffset: 0 });

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'amll' }))
                .toMatchObject({ source: 'amll', id: 555, lyrics: { isWordByWord: false } });
        });

        it('goes on to the next source when the search does not answer in time', async () => {
            vi.useFakeTimers();
            try {
                cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
                searchAmllDbSongsMock.mockReturnValue(new Promise(() => {}));
                const qqSong = { id: 201, name: 'Song Title', durationMs: 200000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' };
                searchQQLyricsMock.mockResolvedValue([qqSong]);
                fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

                const pending = autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'amll' });
                await vi.advanceTimersByTimeAsync(3500);

                await expect(pending).resolves.toMatchObject({ source: 'qq', id: 201 });
                expect(searchAmllDbSongsMock).toHaveBeenCalledTimes(1);
            } finally {
                vi.useRealTimers();
            }
        });

        it('does not search with no artist to check a hit against', async () => {
            platformsFindNothing();
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);

            expect(await autoMatchBestLyric('Song Title', '', 200000)).toBeNull();
            expect(searchAmllDbSongsMock).not.toHaveBeenCalled();
        });

        it('does not search when AMLL DB has word-level lyrics under the NetEase candidate', async () => {
            lyricsUnder('ncm', '101');

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'amll',
                neteaseCandidate: { id: 101, lyrics: createLyrics(false), chorusRanges: [] },
            });

            expect(result).toMatchObject({ source: 'amll', id: 101, matchedLyricsProviderPlatform: 'ncm' });
            expect(searchAmllDbSongsMock).not.toHaveBeenCalled();
        });

        it('does not search when AMLL DB has line-level lyrics under the NetEase candidate', async () => {
            platformsFindNothing();
            lyricsUnder('ncm', '101', { isWordByWord: false });

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, {
                preferredSource: 'amll',
                neteaseCandidate: { id: 101, lyrics: null, chorusRanges: [] },
            });

            expect(result).toMatchObject({ source: 'amll', id: 101, lyrics: { isWordByWord: false } });
            expect(searchAmllDbSongsMock).not.toHaveBeenCalled();
        });

        it('searches when AMLL DB has nothing under the NetEase candidate', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [{ id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }] } });
            searchAmllDbSongsMock.mockResolvedValue([amllEntry()]);
            lyricsUnder('ncm', '555');

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'amll' });

            expect(result).toMatchObject({ source: 'amll', id: 555, matchedLyricsProviderPlatform: 'ncm' });
            expect(fetchAmllDbLyricsMock).toHaveBeenCalledWith('ncm', ['101']);
            expect(cloudSearchMock).toHaveBeenCalledTimes(1);
        });

        it('goes on to the next source when the search fails (rate limited), sending no second query', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchAmllDbSongsMock.mockResolvedValue(null);
            searchQQLyricsMock.mockResolvedValue([{
                id: 201, name: 'Song Title', durationMs: 200000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123',
            }]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'amll' });

            expect(result).toMatchObject({ source: 'qq', id: 201 });
            expect(searchAmllDbSongsMock).toHaveBeenCalledTimes(1);
        });

        it('searches once per song, not again under another artist name', async () => {
            platformsFindNothing();
            const alternateArtist = vi.fn(async () => 'Other Name');

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { alternateArtist })).toBeNull();

            expect(alternateArtist).toHaveBeenCalledOnce();
            // One round: the queries buildAmllDbSearchQueries gives for the first name, none for the other.
            expect(searchAmllDbSongsMock.mock.calls.map(call => call[0])).toEqual([
                { musicName: 'Song Title', artistName: 'Artist Name' },
                { musicName: 'Song Title' },
            ]);
        });
    });

    it('returns null if no sources match the duration filter', async () => {
        cloudSearchMock.mockResolvedValue({
            result: {
                songs: [
                    { id: 101, name: 'Song Title', dt: 205000, ar: [{ name: 'Artist Name' }] }
                ]
            }
        });
        searchQQLyricsMock.mockResolvedValue([]);
        searchKugouLyricsMock.mockResolvedValue([]);

        const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000);
        expect(result).toBeNull();
    });

    describe('with Spotify as a source', () => {
        const spotifySong = {
            id: 'track1', name: 'Song Title', durationMs: 200000,
            artists: [{ id: 'artist1', name: 'Artist Name' }], album: { id: 'album1', name: '' },
            sourceRef: { kind: 'online' as const, providerId: 'spotify', mediaId: 'track1' },
        };
        const qqSong = { id: 201, name: 'Song Title', durationMs: 200000, artists: [{ id: 1, name: 'Artist Name' }], album: { id: 0, name: '' }, qqMid: 'mid123' };
        const spotify = () => getOnlineMusicProvider('spotify')!;
        const spySpotify = () => ({
            search: vi.spyOn(spotify().search!, 'searchSongs').mockResolvedValue({ items: [spotifySong], hasMore: false, nextOffset: 1 }),
            lyrics: vi.spyOn(spotify().lyrics!, 'getLyrics').mockResolvedValue({ lyrics: createLyrics(false), isPureMusic: false }),
        });
        const signIn = () => useOnlineProviderAccountStore.getState().updateAccount('spotify', { user: { id: 'me', nickname: 'me' } });

        beforeEach(() => {
            useOnlineProviderAccountStore.setState({ accounts: {} });
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchQQLyricsMock.mockResolvedValue([]);
            searchKugouLyricsMock.mockResolvedValue([]);
        });

        it('is not asked while no Spotify account is signed in', async () => {
            const spies = spySpotify();

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000)).toBeNull();
            expect(spies.search).not.toHaveBeenCalled();
        });

        it('gives its lines when no other source has any', async () => {
            const spies = spySpotify();
            signIn();

            const result = await autoMatchBestLyric('Song Title', 'Artist Name', 200000);

            expect(result).toMatchObject({ source: 'spotify', id: 'track1' });
            expect(spies.search).toHaveBeenCalledTimes(1);
            expect(spies.lyrics).toHaveBeenCalledTimes(1);
        });

        it('is not asked once another source has given lines', async () => {
            const spies = spySpotify();
            signIn();
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(false));

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000)).toMatchObject({ source: 'qq' });
            expect(spies.search).not.toHaveBeenCalled();
        });

        it('counts as no preference while no Spotify account is signed in', async () => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [{ id: 101, name: 'Song Title', dt: 200000, ar: [{ name: 'Artist Name' }] }] } });
            getLyricMock.mockResolvedValue({ lyric: '[00:00.00]line lyric' });
            processNeteaseLyricsMock.mockResolvedValue({ lyrics: createLyrics(false), mainLrc: 'line lyric', yrcLrc: null, transLrc: '', isPureMusic: false, chorusRanges: [] });
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(false));

            // The default first choice is QQ; with Spotify merely skipped NetEase would come first.
            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { preferredSource: 'spotify' })).toMatchObject({ source: 'qq' });
        });

        // The lyrics of a Spotify song are in hand already: no request.
        it('keeps a Spotify song\'s own lines over another source\'s lines when Spotify is preferred', async () => {
            const spies = spySpotify();
            signIn();
            const own = createLyrics(false);
            searchQQLyricsMock.mockResolvedValue([qqSong]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(false));
            const options = {
                preferredSource: 'spotify' as const,
                providerCandidate: { providerId: 'spotify' as PlatformLyricSource, song: spotifySong, lyricsResult: { lyrics: own, isPureMusic: false } },
            };

            const kept = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, options);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const upgraded = await autoMatchBestLyric('Song Title', 'Artist Name', 200000, options);

            expect(kept).toMatchObject({ source: 'spotify', id: 'track1' });
            expect(upgraded).toMatchObject({ source: 'qq' });
            expect(spies.search).not.toHaveBeenCalled();
            expect(spies.lyrics).not.toHaveBeenCalled();
        });
    });

    describe('with another name for the artist', () => {
        const qqSong = (name: string, artist: string, durationMs: number) => (
            { id: 201, name, durationMs, artists: [{ id: 1, name: artist }], album: { id: 0, name: '' }, qqMid: 'mid123' }
        );
        beforeEach(() => {
            cloudSearchMock.mockResolvedValue({ result: { songs: [] } });
            searchQQLyricsMock.mockResolvedValue([]);
            searchKugouLyricsMock.mockResolvedValue([]);
        });

        it('prefers original-name word timing over the first search line fallback', async () => {
            const song = { id: '1588262504', name: 'Yoi no Yo,Yoi!', durationMs: 200000,
                artists: [{ id: '', name: 'Nakiri Ayame' }], album: { id: '', name: '' },
                sourceRef: { kind: 'online' as const, providerId: 'appleMusic', mediaId: '1588262504' } };
            const alias = vi.fn().mockResolvedValueOnce({ song, title: '宵の余、良い!', artist: '百鬼あやめ' });
            searchQQLyricsMock.mockImplementation(async query => query.includes('百鬼あやめ') ? [qqSong('宵の余、良い!', '百鬼あやめ', 200000)] : [qqSong(song.name, 'Nakiri Ayame', 200000)]);
            fetchQQLyricsMock.mockResolvedValueOnce(createLyrics(false)).mockResolvedValueOnce(createLyrics(true));
            const result = await autoMatchBestLyric(song.name, 'Nakiri Ayame', 200000, {
                providerCandidate: { providerId: 'appleMusic' as PlatformLyricSource, song, lyricsResult: { lyrics: null, isPureMusic: false } },
                searchAlias: alias,
            });
            expect(result).toMatchObject({ source: 'qq', lyrics: { isWordByWord: true } });
            expect(alias).toHaveBeenCalledOnce();
        });

        it('retries with the paired original title and artist after the first search misses', async () => {
            const song = { id: '1588262504', name: 'Yoi no Yo,Yoi!', durationMs: 200000,
                artists: [{ id: '', name: 'Nakiri Ayame' }], album: { id: '', name: '' },
                sourceRef: { kind: 'online' as const, providerId: 'appleMusic', mediaId: '1588262504' } };
            const alias = vi.fn().mockResolvedValueOnce({ song, title: '宵の余、良い!', artist: '百鬼あやめ' });
            searchQQLyricsMock.mockImplementation(async query => query.includes('百鬼あやめ') ? [qqSong('宵の余、良い!', '百鬼あやめ', 200000)] : []);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const result = await autoMatchBestLyric(song.name, 'Nakiri Ayame', 200000, {
                providerCandidate: { providerId: 'appleMusic' as PlatformLyricSource, song, lyricsResult: { lyrics: null, isPureMusic: false } },
                searchAlias: alias,
            });
            expect(result).toMatchObject({ source: 'qq', id: 201 });
            expect(alias).toHaveBeenCalledOnce();
            expect(searchQQLyricsMock.mock.calls.some(call => call[0].includes('宵の余、良い!') && call[0].includes('百鬼あやめ'))).toBe(true);
        });

        it('asks for the alias of a song whose platform is not a lyric source', async () => {
            // A Bodian song has no providerCandidate: the alias still comes from the caller.
            const song = { id: '228908', name: '夜に駆ける (Live)', durationMs: 200000,
                artists: [{ id: '', name: 'YOASOBI' }], album: { id: '', name: '' },
                sourceRef: { kind: 'online' as const, providerId: 'bodian', mediaId: '228908' } };
            const alias = vi.fn().mockResolvedValueOnce({ song, title: '夜に駆ける', artist: 'YOASOBI' });
            searchQQLyricsMock.mockImplementation(async query => query.includes('(Live)') ? [] : [qqSong('夜に駆ける', 'YOASOBI', 200000)]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const result = await autoMatchBestLyric(song.name, 'YOASOBI', 200000, { searchAlias: alias });
            expect(result).toMatchObject({ source: 'qq', id: 201 });
            expect(alias).toHaveBeenCalledOnce();
        });

        it('does not trade a backing-track title for its original name', async () => {
            // 「X (伴奏)」 under its original name would match the sung version, of nearly the same length.
            const alias = vi.fn().mockResolvedValueOnce({ song: {} as any, title: '夜に駆ける', artist: 'YOASOBI' });
            searchQQLyricsMock.mockImplementation(async query => query.includes('伴奏') ? [] : [qqSong('夜に駆ける', 'YOASOBI', 200000)]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const result = await autoMatchBestLyric('夜に駆ける (伴奏)', 'YOASOBI', 200000, { searchAlias: alias });
            expect(result).toBeNull();
            expect(alias).toHaveBeenCalledOnce();
            expect(searchQQLyricsMock.mock.calls.every(call => call[0].includes('伴奏'))).toBe(true);
        });

        it('does not ask for an alias once a word-level lyric is found', async () => {
            const alias = vi.fn().mockResolvedValue(null);
            searchQQLyricsMock.mockResolvedValue([qqSong('夜に駆ける', 'YOASOBI', 200000)]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const result = await autoMatchBestLyric('夜に駆ける', 'YOASOBI', 200000, { searchAlias: alias });
            expect(result).toMatchObject({ source: 'qq', lyrics: { isWordByWord: true } });
            expect(alias).not.toHaveBeenCalled();
        });

        it('searches once more under the other name when the given one finds nothing', async () => {
            // The source lists the act under its own name, not the one the song came with.
            searchQQLyricsMock.mockResolvedValue([qqSong('Wonderwall', 'Oasis', 259000)]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const alternateArtist = vi.fn(async () => 'Oasis');

            const result = await autoMatchBestLyric('Wonderwall', '绿洲合唱团', 259000, { alternateArtist });
            expect(result).toMatchObject({ source: 'qq', id: 201 });
            expect(alternateArtist).toHaveBeenCalledTimes(1);
            expect(searchQQLyricsMock.mock.calls.map(call => call[0])).toEqual(['Wonderwall - 绿洲合唱团', 'Wonderwall - Oasis']);
        });

        it('does not ask for the other name when the given one finds the lyrics', async () => {
            searchQQLyricsMock.mockResolvedValue([qqSong('Song Title', 'Artist Name', 200000)]);
            fetchQQLyricsMock.mockResolvedValue(createLyrics(true));
            const alternateArtist = vi.fn(async () => 'Other Name');

            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { alternateArtist })).toMatchObject({ source: 'qq' });
            expect(alternateArtist).not.toHaveBeenCalled();
            expect(searchQQLyricsMock).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['there is none', async () => null],
            ['it is the same name', async () => 'Artist Name'],
            ['it cannot be read', async () => { throw new Error('offline'); }],
        ])('searches only once when %s', async (_case, alternateArtist) => {
            expect(await autoMatchBestLyric('Song Title', 'Artist Name', 200000, { alternateArtist })).toBeNull();
            expect(searchQQLyricsMock).toHaveBeenCalledTimes(1);
        });
    });
});
