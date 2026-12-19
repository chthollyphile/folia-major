// @builtin-sources
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { LocalSong, UnifiedSong } from '@/types';
import type { OnlineMusicProvider } from '@/types/onlineMusic';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import {
    acceptsAutomaticMetadataCandidate,
    findAutomaticOnlineMetadataCandidate,
    isNearAutomaticMetadataCandidate,
    searchOnlineMetadata,
} from '@/services/onlineMetadataSearchService';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import { matchLocalSongLyrics } from '@/services/localLyricsMatch';
import { fillLocalSongMetadataOnline } from '@/services/localSongMetadataMatchService';
import { searchLyricMatchResults } from '@/utils/lyrics/lyricMatchSources';
import { resetArtistAliasCache } from '@/utils/lyrics/matchAliases';

// test/unit/localLibrary/onlineMetadataSearchService.test.ts
// Verifies metadata-only provider selection and exact manual query forwarding.

const song = {
    id: 'local-song',
    fileName: 'Target Song.flac',
    filePath: 'Library/Target Song.flac',
    title: 'Target Song',
    titleOrigin: 'import' as const,
    importedMetadata: { title: 'Target Song', titleSource: 'filename' as const, artistNames: ['Target Artist'], albumName: 'Target Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
};

describe('onlineMetadataSearchService', () => {
    // QQ and KuGou are source mods (registered here by @builtin-sources): the metadata search asks their providers'
    // search.searchSongs, QQ first.
    type SearchSongs = NonNullable<NonNullable<OnlineMusicProvider['search']>['searchSongs']>;
    let searchQq: MockInstance<SearchSongs>;
    let searchKugou: MockInstance<SearchSongs>;
    const results = (items: UnifiedSong[]) => ({ items, hasMore: false, nextOffset: items.length });
    const qqSong: UnifiedSong = {
        id: 'qq-mid',
        qqMid: 'qq-mid',
        name: 'Target Song',
        durationMs: 200000,
        artists: [{ id: 7, name: 'Target Artist' }],
        album: { id: 8, name: 'Target Album', coverUrl: 'https://example.test/qq-cover.jpg' },
        sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'qq-mid', providerData: { songId: 9 } },
    };

    beforeEach(() => {
        vi.resetAllMocks();
        useLocalLibrarySettingsStore.setState({
            autoMatchLyrics: true, autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true,
        });
        searchQq = vi.spyOn(getOnlineMusicProvider('qq')!.search!, 'searchSongs').mockResolvedValue(results([]));
        searchKugou = vi.spyOn(getOnlineMusicProvider('kugou')!.search!, 'searchSongs').mockResolvedValue(results([]));
    });

    it('keeps a title-compatible QQ candidate without querying KuGou', async () => {
        searchQq.mockResolvedValue(results([qqSong]));
        const candidate = await findAutomaticOnlineMetadataCandidate(song);
        expect(candidate).toMatchObject({
            source: 'qq',
            songId: 'qq-mid',
            titleMatched: true,
            durationMatched: true,
            coverUrl: 'https://example.test/qq-cover.jpg',
        });
        expect(searchKugou).not.toHaveBeenCalled();
    });

    it('falls back to provider-backed KuGou when QQ has no title-compatible candidate', async () => {
        searchQq.mockResolvedValue(results([{ ...qqSong, name: 'Completely Unrelated Melody', artists: [{ id: 1, name: 'Someone Else' }] }]));
        searchKugou.mockResolvedValue(results([{
            id: 'HASH',
            kgHash: 'HASH',
            name: 'Target Song',
            durationMs: 200000,
            artists: [{ id: 7, name: 'Target Artist' }],
            album: { id: 8, name: 'Target Album', coverUrl: 'https://example.test/kugou-cover.jpg' },
            sourceRef: { kind: 'online', providerId: 'kugou', mediaId: 'HASH' },
        }]));

        const candidate = await findAutomaticOnlineMetadataCandidate(song);

        expect(candidate).toMatchObject({
            source: 'kugou',
            songId: 'HASH',
            titleMatched: true,
            coverUrl: 'https://example.test/kugou-cover.jpg',
        });
    });

    it('passes a manual query only to the selected source', async () => {
        await searchOnlineMetadata('qq', 'custom user text', {
            title: 'Target Song', artist: '', durationMs: 0,
        });
        expect(searchQq).toHaveBeenCalledWith('custom user text', 10, 0);
        expect(searchKugou).not.toHaveBeenCalled();
    });

    // #1391：本地标题和歌手都有，在线只有同名不同歌手的结果 → 不采纳。
    it('takes no same-title song by another artist', async () => {
        searchQq.mockResolvedValue(results([{ ...qqSong, artists: [{ id: 1, name: 'Someone Else' }], album: { id: 2, name: 'Other Album' } }]));
        await expect(findAutomaticOnlineMetadataCandidate(song)).resolves.toBeNull();
    });

    // #1395：歌手不同但专辑名相近的同名歌，专辑相似不能顶替歌手。
    it('takes no same-title song by another artist even from a similar album', async () => {
        searchQq.mockResolvedValue(results([{ ...qqSong, artists: [{ id: 1, name: 'Someone Else' }], album: { id: 2, name: 'Target Album' } }]));
        await expect(findAutomaticOnlineMetadataCandidate(song)).resolves.toBeNull();
    });

    // #1505：标签里写的是品牌（minori），音源写的是作曲（天門）。严格采纳不收，但交给文件夹批量请用户确认。
    describe('a near candidate, kept out by its artist alone', () => {
        const ost: LocalSong = {
            ...song,
            title: 'Clam night of summer.',
            importedMetadata: {
                title: 'Clam night of summer.', titleSource: 'embedded', artistNames: ['minori'], artistSource: 'embedded',
                albumName: 'ef - a fairy tale of the two. Original Soundtrack',
            },
            duration: 150000,
        };
        const byComposer: UnifiedSong = {
            ...qqSong, id: 'ef', qqMid: 'ef', name: 'Clam night of summer.', durationMs: 150000,
            artists: [{ id: 1, name: '天門' }], album: { id: 2, name: 'Alato "ef -a fairy tale of the two." ORIGINAL SOUNDTRACK' },
        };

        it('is not taken, and is handed to onNear', async () => {
            searchQq.mockResolvedValue(results([byComposer]));
            const onNear = vi.fn();
            await expect(findAutomaticOnlineMetadataCandidate(ost, undefined, undefined, { onNear })).resolves.toBeNull();
            expect(onNear).toHaveBeenCalledOnce();
            expect(onNear.mock.calls[0][0]).toMatchObject({ source: 'qq', songId: 'ef', artistMatched: false, albumMatched: true, durationMatched: true });
        });

        it('is not offered when the album or the length does not match too', async () => {
            const onNear = vi.fn();
            searchQq.mockResolvedValue(results([{ ...byComposer, album: { id: 2, name: 'Completely Different Record' } }]));
            await expect(findAutomaticOnlineMetadataCandidate(ost, undefined, undefined, { onNear })).resolves.toBeNull();
            searchQq.mockResolvedValue(results([{ ...byComposer, durationMs: 160000 }]));
            await expect(findAutomaticOnlineMetadataCandidate(ost, undefined, undefined, { onNear })).resolves.toBeNull();
            expect(onNear).not.toHaveBeenCalled();
        });

        it('is not offered when a later source has a candidate taken', async () => {
            searchQq.mockResolvedValue(results([byComposer]));
            searchKugou.mockResolvedValue(results([{
                id: 'HASH', kgHash: 'HASH', name: 'Clam night of summer.', durationMs: 150000,
                artists: [{ id: 7, name: 'minori' }], album: { id: 8, name: 'ef - a fairy tale of the two. Original Soundtrack' },
                sourceRef: { kind: 'online', providerId: 'kugou', mediaId: 'HASH' },
            }]));
            const onNear = vi.fn();
            await expect(findAutomaticOnlineMetadataCandidate(ost, undefined, undefined, { onNear })).resolves.toMatchObject({ source: 'kugou' });
            expect(onNear).not.toHaveBeenCalled();
        });

        it('asks the file to name an artist, and the title, both lengths and the album to match', () => {
            const target = { title: 'T', artist: 'minori', album: 'A', durationMs: 1 };
            const near = { titleMatched: true, artistMatched: false, albumMatched: true, durationMatched: true };
            expect(isNearAutomaticMetadataCandidate(target, near)).toBe(true);
            expect(isNearAutomaticMetadataCandidate({ ...target, artist: '' }, near)).toBe(false);
            expect(isNearAutomaticMetadataCandidate(target, { ...near, artistMatched: true })).toBe(false);
            expect(isNearAutomaticMetadataCandidate(target, { ...near, titleMatched: false })).toBe(false);
            expect(isNearAutomaticMetadataCandidate(target, { ...near, durationMatched: null })).toBe(false);
            expect(isNearAutomaticMetadataCandidate(target, { ...near, albumMatched: null })).toBe(false);
        });
    });

    // 文件标题把演唱者和翻唱标记写进去了（「Henceforth / 結城さくな(Cover)」），歌手是频道式写法：采纳翻唱者自己的那一版，不采纳原唱。
    describe('a cover whose title names the singer', () => {
        const cover: typeof song = {
            ...song,
            title: 'Henceforth / 結城さくな(Cover)',
            importedMetadata: { title: 'Henceforth / 結城さくな(Cover)', titleSource: 'filename', artistNames: ['Sakuna Ch. 結城さくな'], albumName: '' },
            duration: 240000,
        };
        const qqResult = (mid: string, artists: string[], album = '') => ({
            ...qqSong,
            id: mid,
            qqMid: mid,
            name: 'Henceforth',
            durationMs: 240500,
            artists: artists.map((name, index) => ({ id: index + 1, name })),
            album: { id: 8, name: album },
        });

        it('takes the singer\'s own recording, searched by the cleaned title', async () => {
            searchQq.mockResolvedValue(results([
                qqResult('kizuna', ['Kizuna AI']),
                qqResult('sakuna', ['結城さくな']),
                qqResult('orangestar', ['Orangestar', 'IA'], 'Henceforth'),
            ]));
            await expect(findAutomaticOnlineMetadataCandidate(cover)).resolves.toMatchObject({ source: 'qq', songId: 'sakuna' });
            expect(searchQq).toHaveBeenCalledWith('Henceforth (Cover) - Sakuna Ch. 結城さくな', 10, 0);
        });

        // #1391、#1395 的同类：标题带演唱者后缀，在线只有同名、同专辑名但歌手不同的歌 → 不采纳。
        it('takes no same-title song by another singer from an album of the same name', async () => {
            const named: typeof song = {
                ...song,
                title: 'Target Song / Target Artist',
                importedMetadata: { ...song.importedMetadata, title: 'Target Song / Target Artist' },
            };
            searchQq.mockResolvedValue(results([{ ...qqSong, artists: [{ id: 1, name: 'Someone Else' }], album: { id: 2, name: 'Target Album' } }]));
            await expect(findAutomaticOnlineMetadataCandidate(named)).resolves.toBeNull();
        });

        // 元数据只取演唱者本人的录音：标题点名了演唱者时，原唱同名、同专辑名、时长也对上也不采纳（歌词路径另算）。
        it.each([
            ['夜に駆ける / 結城さくな', ['Sakuna Ch. 結城さくな'], '夜に駆ける', 'YOASOBI'],
            ['打上花火 / DAOKO', ['DAOKO'], '打上花火', '米津玄師'],
            ['Lemon / Ado', ['米津玄師', 'Ado'], 'Lemon', '米津玄師'],
        ])('takes no original recording for %s', async (title, artistNames, album, originalSinger) => {
            const named: typeof song = { ...song, title, importedMetadata: { ...song.importedMetadata, title, artistNames, albumName: album }, duration: 240000 };
            searchQq.mockResolvedValue(results([{ ...qqResult('original', [originalSinger], album), name: title.split(' / ')[0] }]));
            await expect(findAutomaticOnlineMetadataCandidate(named)).resolves.toBeNull();
        });

        it('takes no recording by the original singers', async () => {
            searchQq.mockResolvedValue(results([qqResult('kizuna', ['Kizuna AI']), qqResult('orangestar', ['Orangestar', 'IA'], 'Henceforth')]));
            await expect(findAutomaticOnlineMetadataCandidate(cover)).resolves.toBeNull();
        });
    });

    // #1415：本地「I wish」（来栖りん，3:12，标题没有翻唱标记），在线只有别人的翻唱：时长差在三秒内也不采纳。
    it.each([
        ['I wish (Covered by 椎名真昼)', '椎名真昼(CV.石見舞菜香)'],
        ['I wish', '椎名真昼（石見舞菜香）'],
    ])('takes no %s by %s for I wish by 来栖りん', async (name, singer) => {
        const iWish: typeof song = {
            ...song,
            title: 'I wish',
            importedMetadata: { title: 'I wish', titleSource: 'filename', artistNames: ['来栖りん'], albumName: '' },
            duration: 192000,
        };
        for (const durationMs of [192000, 194000]) {
            searchQq.mockResolvedValue(results([{ ...qqSong, name, durationMs, artists: [{ id: 1, name: singer }], album: { id: 2, name: '夏祭り' } }]));
            await expect(findAutomaticOnlineMetadataCandidate(iWish)).resolves.toBeNull();
        }
    });

    // #1395：OST 里的「Main Theme」（TENMON，5 秒的假文件），在线只有别的歌手、专辑名相近的同名歌：时长对不对得上都不采纳。
    it.each([5000, 180000])('takes no Main Theme by another artist from a similar album (%i ms)', async (durationMs) => {
        const mainTheme: typeof song = {
            ...song,
            title: 'Main Theme',
            importedMetadata: { title: 'Main Theme', titleSource: 'filename', artistNames: ['TENMON'], albumName: 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack' },
            duration: 5000,
        };
        searchQq.mockResolvedValue(results([
            { ...qqSong, name: 'Main Theme', durationMs, artists: [{ id: 1, name: 'RADWIMPS' }], album: { id: 2, name: 'Kumo no Mukou Original Soundtrack Complete Edition' } },
            { ...qqSong, name: 'Main Theme', durationMs, artists: [{ id: 1, name: '天門' }], album: { id: 2, name: 'Hoshi wo Ou Kodomo Original Soundtrack' } },
        ]));
        await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toBeNull();
    });

    it('takes no candidate whose length differs by more than three seconds', async () => {
        searchQq.mockResolvedValue(results([{ ...qqSong, durationMs: 204500 }]));
        await expect(findAutomaticOnlineMetadataCandidate(song)).resolves.toBeNull();
    });

    it('asks for the length to match too when the file names neither artist nor album', () => {
        const target = { title: 'Target Song', artist: '', album: '', durationMs: 200000 };
        const passing = { score: 90, titleMatched: true, artistMatched: true, durationMatched: true };
        expect(acceptsAutomaticMetadataCandidate(target, passing)).toBe(true);
        expect(acceptsAutomaticMetadataCandidate(target, { ...passing, durationMatched: null })).toBe(false);
        expect(acceptsAutomaticMetadataCandidate({ ...target, album: 'Album' }, { ...passing, durationMatched: null })).toBe(true);
        expect(acceptsAutomaticMetadataCandidate({ ...target, artist: 'Artist' }, { ...passing, artistMatched: false })).toBe(false);
        expect(acceptsAutomaticMetadataCandidate(target, { ...passing, score: 74 })).toBe(false);
    });

    // 五项全关：本地歌不发任何请求——元数据源和歌词源都是零次。
    it('asks no source at all with every auto-match switch off', async () => {
        useLocalLibrarySettingsStore.setState({
            autoMatchLyrics: false, autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false,
        });
        const qqLyrics = vi.spyOn(getOnlineMusicProvider('qq')!.lyrics!, 'getLyrics');
        const kugouLyrics = vi.spyOn(getOnlineMusicProvider('kugou')!.lyrics!, 'getLyrics');
        searchQq.mockResolvedValue(results([qqSong]));

        await expect(findAutomaticOnlineMetadataCandidate(song)).resolves.toBeNull();
        await expect(matchLocalSongLyrics({ ...song, importedMetadata: { ...song.importedMetadata } })).resolves.toBeNull();

        expect(searchQq).not.toHaveBeenCalled();
        expect(searchKugou).not.toHaveBeenCalled();
        expect(qqLyrics).not.toHaveBeenCalled();
        expect(kugouLyrics).not.toHaveBeenCalled();
    });

    it('stops waiting for a provider request when cancelled', async () => {
        let resolveRequest!: (value: ReturnType<typeof results>) => void;
        searchQq.mockReturnValue(new Promise(resolve => {
            resolveRequest = resolve;
        }));
        const controller = new AbortController();
        const pending = searchOnlineMetadata('qq', 'Target Song', {
            title: 'Target Song', artist: '', durationMs: 0,
        }, { signal: controller.signal });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        resolveRequest(results([]));
    });

    // Other names of a candidate's singer, as QQ lists them for the singer (lyrics@1.getArtistAliases): asked only for
    // the candidates that would be taken but for the singer's name. Each case has artist ids of its own: the host keeps
    // what it was told for a while.
    describe('singers QQ writes another way', () => {
        type ArtistAliases = (songs: UnifiedSong[]) => Promise<Record<string, string[]>>;
        const lyricsOfQq = () => getOnlineMusicProvider('qq')!.lyrics as unknown as Record<string, unknown>;
        let original: unknown;
        let hadMember = false;
        beforeEach(() => {
            hadMember = 'getArtistAliases' in lyricsOfQq();
            original = lyricsOfQq().getArtistAliases;
        });
        afterEach(() => {
            if (hadMember) lyricsOfQq().getArtistAliases = original;
            else delete lyricsOfQq().getArtistAliases;
        });
        const answerAliases = (impl: ArtistAliases) => {
            const mock = vi.fn(impl);
            lyricsOfQq().getArtistAliases = mock;
            return mock;
        };
        const localSong = (title: string, artist: string, album: string, duration: number): typeof song => ({
            ...song,
            title,
            fileName: `${title}.flac`,
            importedMetadata: { title, titleSource: 'filename' as const, artistNames: [artist], albumName: album },
            duration,
        });
        const qqOf = (name: string, artistId: string, artistName: string, album: string, durationMs: number): UnifiedSong => ({
            ...qqSong, id: `qq-${artistId}-${durationMs}`, qqMid: `qq-${artistId}-${durationMs}`, name, durationMs,
            artists: [{ id: artistId, name: artistName }], album: { id: 8, name: album },
        });
        const marigold = localSong('マリーゴールド', 'あいみょん', 'マリーゴールド', 308000);

        it('takes マリーゴールド by 爱缪 for the file by あいみょん', async () => {
            const qq = qqOf('マリーゴールド (金盏花)', 'aimyon-1', '爱缪', 'マリーゴールド', 308000);
            const live = qqOf('マリーゴールド (Live)', 'aimyon-1', '爱缪', 'Live', 147000);
            searchQq.mockResolvedValue(results([live, qq]));
            const aliases = answerAliases(async () => ({ 'aimyon-1': ['あいみょん'] }));

            await expect(findAutomaticOnlineMetadataCandidate(marigold)).resolves.toMatchObject({ source: 'qq', songId: qq.id, artistMatched: true });
            // One request, for the one candidate that needs it: the live take differs in length.
            expect(aliases).toHaveBeenCalledTimes(1);
            expect(aliases.mock.calls[0][0].map(item => item.id)).toEqual([qq.id]);
            expect(searchKugou).not.toHaveBeenCalled();
        });

        // #1395 with the real track's length: the title in the candidate's brackets, the singer as "てんもん".
        it('takes the OST\'s メインテーマ by 天门 for Main Theme by TENMON (#1395)', async () => {
            const mainTheme = localSong('Main Theme', 'TENMON', 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack', 88000);
            const qq = qqOf('メインテーマ (Main Theme)', 'tenmon-1', '天门', '劇場映画「雲のむこう、約束の場所 」SoundTracks', 88000);
            searchQq.mockResolvedValue(results([qqOf('MainTheme', 'tenmon-1', '天门', '「彼女と彼女の猫」-Soundtracks', 83000), qq]));
            answerAliases(async () => ({ 'tenmon-1': ['てんもん'] }));
            await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toMatchObject({ source: 'qq', songId: qq.id });
        });

        // The automatic fill searches a source once more without the album when its search with the album answers with
        // none taken; a source whose search failed is not searched again. The match windows search once.
        describe('searching again without the album', () => {
            const ALBUM = 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack';
            // The album is cut to 48 characters in the query (searchQuery.ts).
            const WITH_ALBUM = 'Main Theme - TENMON - Kumo no Mukou, Yakusoku no Basho Original Soundt';
            const WITHOUT_ALBUM = 'Main Theme - TENMON';
            const mainTheme = localSong('Main Theme', 'TENMON', ALBUM, 88000);
            const ostTheme = qqOf('メインテーマ (Main Theme)', 'tenmon-1', '天门', '劇場映画「雲のむこう、約束の場所 」SoundTracks', 88000);
            const otherTheme = qqOf('MainTheme', 'tenmon-1', '天门', '「彼女と彼女の猫」-Soundtracks', 83000);
            const queries = (search: MockInstance<SearchSongs>) => search.mock.calls.map(call => call[0]);
            beforeEach(() => {
                resetArtistAliasCache();
                answerAliases(async () => ({ 'tenmon-1': ['てんもん'] }));
                // #1395 as QQ answers it: nothing for the query with the album; without it, another OST's theme and this one's.
                searchQq.mockImplementation(async query => results(query.includes('Kumo') ? [] : [otherTheme, ostTheme]));
            });

            it('takes メインテーマ (Main Theme) by 天门 found without the album (#1395)', async () => {
                await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toMatchObject({
                    source: 'qq', songId: ostTheme.id, title: 'メインテーマ (Main Theme)', artistMatched: true,
                });
                expect(queries(searchQq)).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
                expect(searchKugou).not.toHaveBeenCalled();
            });

            // Only the query loses the album: two songs alike but for it are told apart by it.
            it('scores the songs found without the album against the album', async () => {
                const elsewhere = qqOf('Main Theme', 'tenmon-elsewhere', 'TENMON', 'Another Soundtrack', 88000);
                const here = qqOf('Main Theme', 'tenmon-here', 'TENMON', ALBUM, 88000);
                searchQq.mockImplementation(async query => results(query.includes('Kumo') ? [] : [elsewhere, here]));
                await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toMatchObject({ source: 'qq', songId: here.id });
            });

            it('does not search QQ again when its search fails, and still searches KuGou again', async () => {
                const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
                searchQq.mockRejectedValue(new Error('network'));
                await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toBeNull();
                expect(queries(searchQq)).toEqual([WITH_ALBUM]);
                expect(queries(searchKugou)).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
                warn.mockRestore();
            });

            it('fails when the search without the album fails on the last source', async () => {
                searchQq.mockResolvedValue(results([]));
                searchKugou.mockImplementation(async query => {
                    if (query === WITHOUT_ALBUM) throw new Error('network');
                    return results([]);
                });
                await expect(fillLocalSongMetadataOnline(mainTheme)).resolves.toMatchObject({ status: 'failed' });
                expect(queries(searchKugou)).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
            });

            it('is no match when both searches of every source answer with none taken', async () => {
                searchQq.mockResolvedValue(results([otherTheme]));
                await expect(fillLocalSongMetadataOnline(mainTheme)).resolves.toMatchObject({ status: 'no-match' });
                expect(queries(searchQq)).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
                expect(queries(searchKugou)).toEqual([WITH_ALBUM, WITHOUT_ALBUM]);
            });

            it('says in one line which sources were searched again, once the song\'s search has ended', async () => {
                const log = vi.spyOn(console, 'log').mockImplementation(() => {});
                searchQq.mockResolvedValue(results([otherTheme]));
                await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toBeNull();
                const lines = log.mock.calls.map(call => String(call[0])).filter(line => line.includes('without the album'));
                expect(lines).toEqual([`[LocalMusic] Metadata searched again without the album as "${WITHOUT_ALBUM}": qq, kugou`]);
                log.mockRestore();
            });

            it('writes no line about searching again when the search with the album takes one', async () => {
                const log = vi.spyOn(console, 'log').mockImplementation(() => {});
                searchQq.mockResolvedValue(results([ostTheme]));
                await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toMatchObject({ source: 'qq', songId: ostTheme.id });
                expect(queries(searchQq)).toEqual([WITH_ALBUM]);
                expect(log.mock.calls.map(call => String(call[0])).filter(line => line.includes('without the album'))).toEqual([]);
                log.mockRestore();
            });

            it('searches once in the match windows', async () => {
                const target = { title: 'Main Theme', artist: 'TENMON', album: ALBUM, durationMs: 88000 };
                await searchOnlineMetadata('qq', WITH_ALBUM, target);
                await searchLyricMatchResults('qq', WITH_ALBUM, target);
                expect(queries(searchQq)).toEqual([WITH_ALBUM, WITH_ALBUM]);
            });
        });

        it('asks nothing when no candidate is near: the 5 s file of #1395', async () => {
            const mainTheme = localSong('Main Theme', 'TENMON', 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack', 5000);
            searchQq.mockResolvedValue(results([qqOf('メインテーマ (Main Theme)', 'tenmon-2', '天门', '劇場映画', 88000)]));
            const aliases = answerAliases(async () => ({ 'tenmon-2': ['てんもん'] }));
            await expect(findAutomaticOnlineMetadataCandidate(mainTheme)).resolves.toBeNull();
            expect(aliases).not.toHaveBeenCalled();
        });

        it('asks nothing when the candidate matches as written', async () => {
            searchQq.mockResolvedValue(results([qqSong]));
            const aliases = answerAliases(async () => ({}));
            await expect(findAutomaticOnlineMetadataCandidate(song)).resolves.toMatchObject({ source: 'qq' });
            expect(aliases).not.toHaveBeenCalled();
        });

        it('re-ranks the candidates of the match dialog', async () => {
            const near = qqOf('マリーゴールド (金盏花)', 'aimyon-2', '爱缪', 'マリーゴールド', 308000);
            const other = qqOf('マリーゴールド', 'other-2', 'Someone', 'Other', 300000);
            searchQq.mockResolvedValue(results([other, near]));
            answerAliases(async () => ({ 'aimyon-2': ['あいみょん'] }));
            const candidates = await searchOnlineMetadata('qq', 'マリーゴールド あいみょん', {
                title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド', durationMs: 308000,
            });
            expect(candidates[0]).toMatchObject({ songId: near.id, score: 100, artistMatched: true });
        });

        // A source that gives no aliases (a mod made before the member): scores and requests as before.
        it('scores and asks as before for a source without the member', async () => {
            delete lyricsOfQq().getArtistAliases;
            const qq = qqOf('マリーゴールド (金盏花)', 'aimyon-3', '爱缪', 'マリーゴールド', 308000);
            searchQq.mockResolvedValue(results([qq]));
            await expect(findAutomaticOnlineMetadataCandidate(marigold)).resolves.toBeNull();
            // Each source twice: with the album, and without it once none was taken.
            expect(searchQq).toHaveBeenCalledTimes(2);
            expect(searchKugou).toHaveBeenCalledTimes(2);
            const [candidate] = await searchOnlineMetadata('qq', 'q', { title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド', durationMs: 308000 });
            expect(candidate).toMatchObject({ score: 74, artistMatched: false });
        });

        // The automatic fill asks nothing more once a candidate is taken as written; the match window still asks.
        it('asks no aliases for the automatic fill when a candidate is taken as written', async () => {
            const asWritten = qqOf('マリーゴールド', 'aimyon-jp-6', 'あいみょん', 'マリーゴールド', 308000);
            const near = qqOf('マリーゴールド (金盏花)', 'aimyon-6', '爱缪', 'マリーゴールド', 308000);
            searchQq.mockResolvedValue(results([near, asWritten]));
            const aliases = answerAliases(async () => ({ 'aimyon-6': ['あいみょん'] }));
            await expect(findAutomaticOnlineMetadataCandidate(marigold)).resolves.toMatchObject({ songId: asWritten.id });
            expect(aliases).not.toHaveBeenCalled();
            await searchOnlineMetadata('qq', 'q', { title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド', durationMs: 308000 });
            expect(aliases).toHaveBeenCalledTimes(1);
        });

        // A candidate taken as written, but not by the artist alone: the original by 爱缪 scores higher with the alias.
        it('still asks the aliases when the candidate taken as written is not by the artist alone', async () => {
            const collab: UnifiedSong = {
                ...qqOf('マリーゴールド', 'someone', '某人', 'マリーゴールド', 307000),
                artists: [{ id: 'someone', name: '某人' }, { id: 'aimyon-jp-8', name: 'あいみょん' }],
            };
            const original = qqOf('マリーゴールド (金盏花)', 'aimyon-8', '爱缪', 'マリーゴールド', 308000);
            searchQq.mockResolvedValue(results([collab, original]));
            const aliases = answerAliases(async () => ({ 'aimyon-8': ['あいみょん'] }));
            await expect(findAutomaticOnlineMetadataCandidate(marigold)).resolves.toMatchObject({ songId: original.id, score: 100 });
            expect(aliases).toHaveBeenCalledTimes(1);
        });

        it('stops at once when cancelled while the aliases are asked, without waiting for them', async () => {
            const qq = qqOf('マリーゴールド (金盏花)', 'aimyon-7', '爱缪', 'マリーゴールド', 308000);
            searchQq.mockResolvedValue(results([qq]));
            let asked!: () => void;
            const askedNow = new Promise<void>(resolve => { asked = resolve; });
            answerAliases(() => {
                asked();
                return new Promise(() => {});
            });
            const controller = new AbortController();
            const pending = findAutomaticOnlineMetadataCandidate(marigold, controller.signal).then(() => 'answered', (error: Error) => error.name);
            await askedNow;
            controller.abort();
            const waited = new Promise(resolve => setTimeout(resolve, 200, 'still waiting'));
            await expect(Promise.race([pending, waited])).resolves.toBe('AbortError');
        });

        it('scores as written when the aliases fail, and does not fail the search', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const qq = qqOf('マリーゴールド (金盏花)', 'aimyon-4', '爱缪', 'マリーゴールド', 308000);
            searchQq.mockResolvedValue(results([qq]));
            answerAliases(async () => { throw new Error('offline'); });
            await expect(findAutomaticOnlineMetadataCandidate(marigold)).resolves.toBeNull();
            // With the album, and without it once none was taken.
            expect(searchKugou).toHaveBeenCalledTimes(2);
            warn.mockRestore();
        });

        it('stops waiting for the aliases when cancelled', async () => {
            const qq = qqOf('マリーゴールド (金盏花)', 'aimyon-5', '爱缪', 'マリーゴールド', 308000);
            searchQq.mockResolvedValue(results([qq]));
            const controller = new AbortController();
            answerAliases(() => {
                controller.abort();
                return new Promise(() => {});
            });
            await expect(findAutomaticOnlineMetadataCandidate(marigold, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
            expect(searchKugou).not.toHaveBeenCalled();
        });
    });
});
