// @builtin-sources
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { UnifiedSong } from '@/types';
import type { OnlineMusicProvider } from '@/types/onlineMusic';
import { getOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import {
    acceptsAutomaticMetadataCandidate,
    findAutomaticOnlineMetadataCandidate,
    searchOnlineMetadata,
} from '@/services/onlineMetadataSearchService';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import { matchLocalSongLyrics } from '@/services/localLyricsMatch';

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
});
