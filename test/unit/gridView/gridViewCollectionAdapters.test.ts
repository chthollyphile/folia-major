import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createLocalGridViewCollection,
    createNavidromeGridViewCollection,
    refreshLocalGridViewCollection,
    resolveLocalAlbumArtistDisplay,
    resolveLocalGridViewCoverSource,
    resolveLocalGridViewTracks,
} from '../../../src/components/app/home/gridViewCollectionAdapters';
import { resolveNavidromeGridViewTracks } from '../../../src/library/core/collection/resource/navidromeCollectionTracks.service';
import { buildLocalHomeGroups } from '../../../src/library/core/home/localHomeModel';
import { getLocalCoverAssetUrl } from '../../../src/services/localCoverAssetUrl';
import { getProviderCollectionArtistLabel } from '../../../src/library/core/home/homeCards';
import type { LocalLibraryGroup, LocalSong } from '../../../src/types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '../../../src/types/localLibrary';
import { applyLocalLibraryEntityDisplay, applyLocalSongCoverDisplay } from '../../../src/services/playbackAdapters';

// test/unit/gridView/gridViewCollectionAdapters.test.ts
// Verifies that GridView descriptors stay serializable and resolve local queues by id.

const buildLocalSong = (id: string, title: string): LocalSong => ({
    id,
    fileName: `${title}.mp3`,
    filePath: `/music/${title}.mp3`,
    title,
    titleOrigin: 'import',
    importedMetadata: { title, titleSource: 'filename', artistNames: ['Artist'], albumName: 'Album' },
    duration: 180000,
    fileSize: 1024,
    mimeType: 'audio/mpeg',
    addedAt: 1,
});

describe('gridViewCollectionAdapters', () => {
    it('uses provider-normalized artists for collection card descriptions', () => {
        expect(getProviderCollectionArtistLabel({
            artists: [
                { id: 1, name: 'Artist A' },
                { id: 2, name: 'Artist B' },
            ],
            creator: { id: 3, nickname: 'Playlist Owner' },
        })).toBe('Artist A, Artist B');
        expect(getProviderCollectionArtistLabel({
            artists: [],
            creator: { id: 3, nickname: 'Playlist Owner' },
        })).toBe('Playlist Owner');
    });

    it('creates a local descriptor without embedding song objects', () => {
        const songs = [
            buildLocalSong('song-a', 'A'),
            buildLocalSong('song-b', 'B'),
        ];
        const group: LocalLibraryGroup = {
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            songs,
            coverUrl: 'blob:cover',
            trackCount: songs.length,
            description: 'Folder',
        };

        const descriptor = createLocalGridViewCollection(group);

        expect(descriptor).toEqual({
            source: 'local',
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            coverUrl: 'blob:cover',
            description: 'Folder',
            trackCount: 2,
            songIds: ['song-a', 'song-b'],
            playlistId: undefined,
            isVirtual: undefined,
        });
        expect('songs' in descriptor).toBe(false);
    });

    it('resolves local tracks from descriptor ids in descriptor order', () => {
        const songs = [
            buildLocalSong('song-a', 'A'),
            buildLocalSong('song-b', 'B'),
            buildLocalSong('song-c', 'C'),
        ];
        const descriptor = createLocalGridViewCollection({
            id: 'playlist-1',
            name: 'Ordered',
            type: 'playlist',
            songs: [songs[2], songs[0]],
        });

        const tracks = resolveLocalGridViewTracks(descriptor, songs);

        expect(tracks.map(track => (track as any).localRef?.songId)).toEqual(['song-c', 'song-a']);
        expect(tracks.every(track => (track as any).isLocal)).toBe(true);
    });

    // 第二轮中-4：歌手和专辑按 assignment（采纳在线匹配时写进去的 manual-match 实体）显示；没有目录时退到文件值，
    // 不按 titleOrigin 整首拿存着的在线匹配兜底。
    it('uses the picked online title, the assigned artist and album, and the online cover even when imported album metadata is missing', () => {
        const song = {
            ...buildLocalSong('song-online', 'Imported Title'),
            title: 'Online Title',
            titleOrigin: 'manual-match' as const,
            importedMetadata: { title: 'Imported Title', titleSource: 'filename' as const, artistNames: ['Artist'] },
            onlineMetadata: {
                source: 'netease' as const,
                title: 'Online Title',
                artists: [{ name: 'Online Artist' }],
                album: { name: 'Online Album' },
                coverUrl: 'https://example.com/online.jpg',
                matchMode: 'manual' as const,
                matchedAt: 1,
            },
            useOnlineCover: true,
        };
        const descriptor = createLocalGridViewCollection({
            id: 'folder-online',
            name: 'Online',
            type: 'folder',
            songs: [song],
        });

        const entities: LocalLibraryEntity[] = [
            { id: 'artist-online', kind: 'artist', displayName: 'Online Artist', aliases: ['Online Artist'], normalizedAliases: ['online artist'], createdAt: 1, updatedAt: 1 },
            { id: 'album-online', kind: 'album', displayName: 'Online Album', aliases: ['Online Album'], normalizedAliases: ['online album'], createdAt: 1, updatedAt: 1 },
        ];
        const assignments: LocalLibraryAssignment[] = [{
            songId: song.id,
            artistEntityIds: ['artist-online'],
            artistOrigin: 'manual-match',
            albumEntityId: 'album-online',
            albumOrigin: 'manual-match',
            updatedAt: 1,
        }];

        const [track] = resolveLocalGridViewTracks(descriptor, [song], { entities, assignments });
        expect(track.name).toBe('Online Title');
        expect(track.artists[0]?.name).toBe('Online Artist');
        expect(track.album).toMatchObject({ name: 'Online Album', coverUrl: 'https://example.com/online.jpg' });

        const [withoutCatalog] = resolveLocalGridViewTracks(descriptor, [song]);
        expect(withoutCatalog.artists[0]?.name).toBe('Artist');
        expect(withoutCatalog.album?.name).toBe('');
    });

    it('exposes assigned local artists as separate entity links', () => {
        const song = {
            ...buildLocalSong('song-a', 'A'),
            importedMetadata: { title: 'A', titleSource: 'filename' as const, artistNames: ['小山百代', '三森すずこ'], albumName: 'Album' },
        };
        const descriptor = createLocalGridViewCollection({
            id: 'artist-a',
            entityId: 'artist-a',
            name: '小山百代',
            type: 'artist',
            songs: [song],
        });
        const entities: LocalLibraryEntity[] = [
            {
                id: 'artist-a',
                kind: 'artist',
                displayName: '小山百代',
                aliases: ['小山百代'],
                normalizedAliases: ['小山百代'],
                createdAt: 1,
                updatedAt: 1,
            },
            {
                id: 'artist-b',
                kind: 'artist',
                displayName: '三森すずこ',
                aliases: ['三森すずこ'],
                normalizedAliases: ['三森すずこ'],
                createdAt: 1,
                updatedAt: 1,
            },
        ];
        const assignments: LocalLibraryAssignment[] = [{
            songId: song.id,
            artistEntityIds: ['artist-a', 'artist-b'],
            artistOrigin: 'split',
            albumOrigin: 'import',
            updatedAt: 1,
        }];

        const [track] = resolveLocalGridViewTracks(descriptor, [song], { entities, assignments });

        expect(track.artists).toEqual([
            { id: 0, entityId: 'artist-a', name: '小山百代' },
            { id: 0, entityId: 'artist-b', name: '三森すずこ' },
        ]);
    });

    it('exposes the assigned local album UUID as the card navigation target', () => {
        const song = buildLocalSong('song-a', 'A');
        const descriptor = createLocalGridViewCollection({
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            songs: [song],
        });
        const entities: LocalLibraryEntity[] = [{
            id: 'album-entity',
            kind: 'album',
            displayName: 'Renamed Album',
            aliases: ['Album'],
            normalizedAliases: ['album'],
            createdAt: 1,
            updatedAt: 1,
        }];
        const assignments: LocalLibraryAssignment[] = [{
            songId: song.id,
            artistEntityIds: [],
            artistOrigin: 'import',
            albumEntityId: 'album-entity',
            albumOrigin: 'import',
            updatedAt: 1,
        }];

        const [track] = resolveLocalGridViewTracks(descriptor, [song], { entities, assignments });
        const [rawPlayerTrack] = resolveLocalGridViewTracks(descriptor, [song]);
        const playerTrack = applyLocalLibraryEntityDisplay(rawPlayerTrack, { entities, assignments });

        expect(track.album).toMatchObject({ entityId: 'album-entity', name: 'Renamed Album' });
        expect(playerTrack.album).toMatchObject({ entityId: 'album-entity', name: 'Renamed Album' });
    });

    it('applies a resolved local cover even when the track has no album metadata', () => {
        const song = { ...buildLocalSong('song-a', 'A'), importedMetadata: { title: 'A', titleSource: 'filename' as const, artistNames: ['Artist'] } };
        const descriptor = createLocalGridViewCollection({
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            songs: [song],
        });
        const [track] = resolveLocalGridViewTracks(descriptor, [song]);

        const coveredTrack = applyLocalSongCoverDisplay(track, 'blob:local-cover');

        expect(coveredTrack.album.coverUrl).toBe('blob:local-cover');
    });

    it('refreshes virtual all songs descriptors from the current local song list', () => {
        const originalSongs = [
            buildLocalSong('song-a', 'A'),
        ];
        const descriptor = createLocalGridViewCollection({
            id: 'folder-__all-songs__',
            name: 'All Songs',
            type: 'folder',
            songs: originalSongs,
            isVirtual: true,
        });
        const refreshed = refreshLocalGridViewCollection(descriptor, [
            ...originalSongs,
            buildLocalSong('song-b', 'B'),
        ]);

        expect(refreshed.songIds).toEqual(['song-a', 'song-b']);
        expect(refreshed.trackCount).toBe(2);
    });

    it('keeps folder tracks in natural file-name order when GridView is opened or refreshed', () => {
        const folderName = 'Soundtrack';
        const songs = [
            { ...buildLocalSong('track-04', '1-04 School Days'), fileName: '1-04 School Days.wav', folderName },
            { ...buildLocalSong('track-10', '1-10 Fua'), fileName: '1-10 Fua.wav', folderName },
            { ...buildLocalSong('track-02', '1-02 Title'), fileName: '1-02 Title.wav', folderName },
            { ...buildLocalSong('track-01', '1-01 Game'), fileName: '1-01 Game.wav', folderName },
        ];
        const groups = buildLocalHomeGroups(songs, ((key: string) => key) as any, undefined, getLocalCoverAssetUrl);
        const folder = groups.folders.find(group => group.name === folderName)!;
        const descriptor = createLocalGridViewCollection(folder);

        expect(descriptor.songIds).toEqual(['track-01', 'track-02', 'track-04', 'track-10']);

        const refreshed = refreshLocalGridViewCollection(descriptor, songs);
        expect(refreshed.songIds).toEqual(['track-01', 'track-02', 'track-04', 'track-10']);
    });

    it('uses the materialized runtime Blob in the original local Grid3D model', () => {
        const assetId = `sha256:${'9'.repeat(64)}`;
        const embeddedCover = new Blob(['cover'], { type: 'image/png' });
        const songs = [{
            ...buildLocalSong('asset-song', 'Asset Song'),
            folderName: 'Music',
            localCoverAssetId: assetId,
            localCoverSource: 'embedded' as const,
            embeddedCover,
        }];
        const createObjectUrl = vi.spyOn(URL, 'createObjectURL');

        const groups = buildLocalHomeGroups(songs, ((key: string) => key) as any, undefined, getLocalCoverAssetUrl);

        expect(groups.folders.find(group => group.name === 'Music')).toMatchObject({
            coverUrl: embeddedCover,
        });
        expect(createObjectUrl).not.toHaveBeenCalled();
        createObjectUrl.mockRestore();
    });

    it('refreshes folder descriptors without pulling nested folders into the open folder view', () => {
        const descriptor = createLocalGridViewCollection({
            id: 'folder-Music/Disc 1',
            name: 'Music/Disc 1',
            type: 'folder',
            songs: [buildLocalSong('song-a', 'A')],
        });
        const directSong = {
            ...buildLocalSong('song-b', 'B'),
            folderName: 'Music/Disc 1',
        };
        const nestedSong = {
            ...buildLocalSong('song-c', 'C'),
            folderName: 'Music/Disc 1/Sub',
        };

        const refreshed = refreshLocalGridViewCollection(descriptor, [directSong, nestedSong]);

        expect(refreshed.songIds).toEqual(['song-b']);
        expect(refreshed.trackCount).toBe(1);
    });

    it('refreshes entity descriptors from live UUID assignments and follows redirects', () => {
        const songs = [buildLocalSong('song-a', 'A'), buildLocalSong('song-b', 'B')];
        const entities: LocalLibraryEntity[] = [
            {
                id: 'old-album',
                kind: 'album',
                displayName: 'Old',
                aliases: ['Old'],
                normalizedAliases: ['old'],
                mergedInto: 'album-1',
                createdAt: 1,
                updatedAt: 2,
            },
            {
                id: 'album-1',
                kind: 'album',
                displayName: 'Current Album',
                aliases: ['Current Album'],
                normalizedAliases: ['current album'],
                createdAt: 1,
                updatedAt: 2,
            },
        ];
        const assignments: LocalLibraryAssignment[] = [{
            songId: 'song-b',
            artistEntityIds: [],
            artistOrigin: 'import',
            albumEntityId: 'album-1',
            albumOrigin: 'import',
            updatedAt: 1,
        }];
        const descriptor = createLocalGridViewCollection({
            id: 'old-album',
            entityId: 'old-album',
            name: 'Old',
            type: 'album',
            songs: [songs[0]],
        });

        expect(refreshLocalGridViewCollection(descriptor, songs, { entities, assignments })).toMatchObject({
            id: 'album-1',
            entityId: 'album-1',
            name: 'Current Album',
            songIds: ['song-b'],
            trackCount: 1,
        });
    });

    it('orders a multi-disc album entity by disc then track instead of file name', () => {
        const songs: LocalSong[] = [
            { ...buildLocalSong('d3-01', 'Intro -HAJIMALI-'), fileName: '01 Intro -HAJIMALI-.flac', discNumber: 3, trackNumber: 1 },
            { ...buildLocalSong('d1-01', 'Intro Are You Ready'), fileName: '01 Intro Are You Ready.flac', discNumber: 1, trackNumber: 1 },
            { ...buildLocalSong('d2-01', 'Intro Blue Sky'), fileName: '01 Intro Blue Sky.flac', discNumber: 2, trackNumber: 1 },
            { ...buildLocalSong('d1-02', 'SEVENTH HAVEN'), fileName: '02 SEVENTH HAVEN.flac', discNumber: 1, trackNumber: 2 },
            { ...buildLocalSong('d2-02', 'Bokura'), fileName: '02 Bokura.flac', discNumber: 2, trackNumber: 2 },
        ];
        const entities: LocalLibraryEntity[] = [{
            id: 'album-1',
            kind: 'album',
            displayName: 'Album',
            aliases: ['Album'],
            normalizedAliases: ['album'],
            createdAt: 1,
            updatedAt: 1,
        }];
        const assignments: LocalLibraryAssignment[] = songs.map(song => ({
            songId: song.id,
            artistEntityIds: [],
            artistOrigin: 'import',
            albumEntityId: 'album-1',
            albumOrigin: 'import',
            updatedAt: 1,
        }));
        // Opened from search: the descriptor carries only the one song that was clicked.
        const descriptor = createLocalGridViewCollection({
            id: 'album-1',
            entityId: 'album-1',
            name: 'Album',
            type: 'album',
            songs: [songs[0]],
        });

        expect(refreshLocalGridViewCollection(descriptor, songs, { entities, assignments }).songIds)
            .toEqual(['d1-01', 'd1-02', 'd2-01', 'd2-02', 'd3-01']);
    });

    it('keeps local album artist information when rebuilding an album descriptor', () => {
        const songs = [buildLocalSong('song-a', 'A'), buildLocalSong('song-b', 'B')];
        const entities: LocalLibraryEntity[] = [
            {
                id: 'album-1',
                kind: 'album',
                displayName: 'Album',
                aliases: ['Album'],
                normalizedAliases: ['album'],
                createdAt: 1,
                updatedAt: 1,
            },
            {
                id: 'artist-a',
                kind: 'artist',
                displayName: 'Artist A',
                aliases: ['Artist A'],
                normalizedAliases: ['artist a'],
                createdAt: 1,
                updatedAt: 1,
            },
            {
                id: 'artist-b',
                kind: 'artist',
                displayName: 'Artist B',
                aliases: ['Artist B'],
                normalizedAliases: ['artist b'],
                createdAt: 1,
                updatedAt: 1,
            },
        ];
        const assignments: LocalLibraryAssignment[] = songs.map((song, index) => ({
            songId: song.id,
            artistEntityIds: index === 0 ? ['artist-a', 'artist-b'] : ['artist-a'],
            artistOrigin: 'import',
            albumEntityId: 'album-1',
            albumOrigin: 'import',
            updatedAt: 1,
        }));
        const descriptor = createLocalGridViewCollection({
            id: 'album-1',
            entityId: 'album-1',
            name: 'Album',
            type: 'album',
            songs,
        });
        const catalog = { entities, assignments };

        expect(resolveLocalAlbumArtistDisplay(songs.map(song => song.id), catalog)).toBe('Artist A, Artist B');
        expect(refreshLocalGridViewCollection(descriptor, songs, catalog)).toMatchObject({
            albumArtist: 'Artist A, Artist B',
            description: 'Artist A, Artist B',
            // 带实体 id，专辑页头的歌手名可以点开歌手页（#1058）。
            artists: [
                { id: 'artist-a', entityId: 'artist-a', name: 'Artist A' },
                { id: 'artist-b', entityId: 'artist-b', name: 'Artist B' },
            ],
        });
    });

    it('ignores non-Blob embedded covers when resolving local collection covers', () => {
        const songs = [
            {
                ...buildLocalSong('song-a', 'A'),
                addedAt: 2,
                embeddedCover: { size: 20, type: 'image/png' } as unknown as Blob,
                useOnlineCover: true,
                onlineMetadata: { source: 'qq' as const, artists: [], coverUrl: 'https://example.com/a.jpg', matchMode: 'manual' as const, matchedAt: 1 },
            },
            {
                ...buildLocalSong('song-b', 'B'),
                addedAt: 1,
            },
        ];
        const descriptor = createLocalGridViewCollection({
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            songs,
        });

        expect(resolveLocalGridViewCoverSource(descriptor, songs)).toBe('https://example.com/a.jpg');
    });

    it('prefers matched covers when online covers are enabled', () => {
        const embeddedCover = new Blob(['cover'], { type: 'image/png' });
        const songs = [
            {
                ...buildLocalSong('song-a', 'A'),
                embeddedCover,
                onlineMetadata: { source: 'qq' as const, artists: [], coverUrl: 'https://example.com/online.jpg', matchMode: 'manual' as const, matchedAt: 1 },
                useOnlineCover: true,
            },
        ];
        const descriptor = createLocalGridViewCollection({
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            songs,
        });

        expect(resolveLocalGridViewCoverSource(descriptor, songs)).toBe('https://example.com/online.jpg');
    });

    it('returns no local cover source when only invalid embedded covers are available', () => {
        const songs = [
            {
                ...buildLocalSong('song-a', 'A'),
                embeddedCover: { size: 20, type: 'image/png' } as unknown as Blob,
            },
        ];
        const descriptor = createLocalGridViewCollection({
            id: 'folder-music',
            name: 'Music',
            type: 'folder',
            songs,
        });

        expect(resolveLocalGridViewCoverSource(descriptor, songs)).toBeUndefined();
    });

    it('creates Navidrome descriptors for every GridView collection type', () => {
        const baseItem = {
            id: 'navi-1',
            name: 'Navi Item',
            coverUrl: 'cover.jpg',
            description: 'Remote collection',
            trackCount: 12,
        };

        expect(createNavidromeGridViewCollection(baseItem, 'album')).toMatchObject({
            source: 'navidrome',
            id: 'navi-1',
            name: 'Navi Item',
            type: 'album',
        });
        const playlistItem = { ...baseItem, editable: true };
        expect(createNavidromeGridViewCollection(playlistItem, 'playlist')).toMatchObject({
            type: 'playlist',
            editable: true,
        });
        expect(createNavidromeGridViewCollection(baseItem, 'artist').type).toBe('artist');
        expect(createNavidromeGridViewCollection(baseItem, 'random').type).toBe('random');
        expect(createNavidromeGridViewCollection(baseItem, 'favorites').type).toBe('favorites');
    });
});

// A Navidrome page is given its tracks by this read. The page has to know when the read failed:
// an empty list, or a short one, is then not the whole collection.
describe('resolveNavidromeGridViewTracks', () => {
    const config = { serverUrl: 'https://navidrome.test', username: 'folio', passwordHash: 'secret' };
    const song = (id: string) => ({ id, title: `Song ${id}`, artist: 'Artist', album: 'Album', duration: 180 });
    const ok = (payload: Record<string, unknown>) => ({ ok: true, json: async () => ({ 'subsonic-response': { status: 'ok', ...payload } }) });
    const refused = { ok: false, status: 500, json: async () => ({}) };
    // What the server answers: by endpoint, or by endpoint and the id asked for; anything else is refused.
    const serve = (answers: Record<string, unknown>, stored: string | null = JSON.stringify(config)) => {
        vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'navidrome_config' ? stored : null), setItem: () => {}, removeItem: () => {} });
        vi.stubGlobal('fetch', vi.fn(async (rawUrl: string) => {
            const url = new URL(rawUrl);
            const endpoint = url.pathname.replace('/rest/', '');
            return answers[`${endpoint}:${url.searchParams.get('id')}`] ?? answers[endpoint] ?? refused;
        }));
        vi.spyOn(console, 'error').mockImplementation(() => {});
    };
    const read = (type: Parameters<typeof createNavidromeGridViewCollection>[1]) => (
        resolveNavidromeGridViewTracks(createNavidromeGridViewCollection({ id: 'one', name: 'Navi' }, type))
    );

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('gives the tracks of a collection that was read, and says that nothing failed', async () => {
        serve({ getPlaylist: ok({ playlist: { id: 'one', name: 'Playlist', entry: [song('a'), song('b')] } }) });
        const playlist = await read('playlist');
        expect(playlist.failed).toBe(false);
        expect(playlist.tracks).toHaveLength(2);
    });

    it('takes a list the server says is empty for a whole one', async () => {
        serve({
            getStarred2: ok({ starred2: {} }),
            getRandomSongs: ok({ randomSongs: { song: [] } }),
            getPlaylist: ok({ playlist: { id: 'one', name: 'Playlist' } }),
        });
        for (const type of ['favorites', 'random', 'playlist'] as const) {
            expect(await read(type), type).toEqual({ tracks: [], failed: false });
        }
    });

    it('says the read failed for every kind of collection whose read the server refuses', async () => {
        serve({});
        for (const type of ['album', 'playlist', 'artist', 'random', 'favorites'] as const) {
            expect(await read(type), type).toEqual({ tracks: [], failed: true });
        }
    });

    it('says the read failed when the server answers that it did', async () => {
        const failed = { ok: true, json: async () => ({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'not found' } } }) };
        serve({ getAlbum: failed, getPlaylist: failed, getArtist: failed, getRandomSongs: failed, getStarred2: failed });
        for (const type of ['album', 'playlist', 'artist', 'random', 'favorites'] as const) {
            expect(await read(type), type).toEqual({ tracks: [], failed: true });
        }
    });

    it('keeps the albums of an artist that were read, and says the list is not whole when one was not', async () => {
        const artist = ok({ artist: { id: 'one', name: 'Artist', album: [{ id: 'first' }, { id: 'second' }] } });
        serve({ getArtist: artist, 'getAlbum:first': ok({ album: { id: 'first', song: [song('a')] } }) });
        const short = await read('artist');
        expect(short.failed).toBe(true);
        expect(short.tracks).toHaveLength(1);

        vi.restoreAllMocks();
        serve({
            getArtist: artist,
            'getAlbum:first': ok({ album: { id: 'first', song: [song('a')] } }),
            'getAlbum:second': ok({ album: { id: 'second', song: [song('b')] } }),
        });
        const whole = await read('artist');
        expect(whole.failed).toBe(false);
        expect(whole.tracks).toHaveLength(2);
    });

    // #1039: opened from a song, the album descriptor has only an id and a name; the page header takes the rest from here.
    it('gives the information of an album that was read', async () => {
        serve({
            getAlbum: ok({
                album: {
                    id: 'one', name: 'Rebirth', artist: 'Hisa Knowledge', coverArt: 'al-one', songCount: 6,
                    duration: 1500, year: 2015, genre: 'Touhou', song: [song('a')],
                },
            }),
        });
        const { detail } = await read('album');
        expect(detail).toMatchObject({
            id: 'one', name: 'Rebirth', type: 'album', description: 'Hisa Knowledge', trackCount: 6,
            albumArtist: 'Hisa Knowledge', albumYear: 2015, albumGenre: 'Touhou', albumDuration: 1500,
            publishedAt: new Date(2015, 0, 1).getTime(),
        });
        expect(detail?.coverUrl).toContain('getCoverArt');
        expect(detail?.coverUrl).toContain('id=al-one');
    });

    // #1058：专辑歌手带 id，页头的歌手名可以点开歌手页；OpenSubsonic 的 artists 优先，老服务器用 artistId。
    it('gives the album artists with their ids', async () => {
        serve({ getAlbum: ok({ album: { id: 'one', name: 'Rebirth', artist: 'Hisa Knowledge', artistId: 'ar-1', song: [song('a')] } }) });
        expect((await read('album')).detail?.artists).toEqual([{ id: 'ar-1', name: 'Hisa Knowledge' }]);
        serve({
            getAlbum: ok({ album: {
                id: 'one', name: 'Split', artist: 'A • B', artistId: 'ar-a',
                artists: [{ id: 'ar-a', name: 'A' }, { id: 'ar-b', name: 'B' }], song: [song('a')],
            } }),
        });
        expect((await read('album')).detail?.artists).toEqual([{ id: 'ar-a', name: 'A' }, { id: 'ar-b', name: 'B' }]);
        serve({ getAlbum: ok({ album: { id: 'one', name: 'Nobody', song: [song('a')] } }) });
        expect((await read('album')).detail?.artists).toBeUndefined();
    });

    it('says the read failed when no server is set up', async () => {
        serve({ getAlbum: ok({ album: { id: 'one', song: [song('a')] } }) }, null);
        expect(await read('album')).toEqual({ tracks: [], failed: true });
    });
});
