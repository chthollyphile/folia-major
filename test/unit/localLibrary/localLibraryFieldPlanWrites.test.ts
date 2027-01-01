import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import {
    applyManualMetadata,
    assignImportedSongs,
    patchLocalSongLyricMatch,
    reconcileLocalSongFieldPlans,
} from '../../../src/services/localLibraryCatalogService';
import { resetLocalMetadataFill, restoreAutoMatchedMetadata } from '../../../src/services/localMetadataFill';
import { applyAutoMatchedOnlineMetadata, recordLocalSongMetadataMatchState } from '../../../src/services/localLibraryFieldPlanWrites';
import {
    applyConfirmedLocalSongMetadataCandidate,
    applyOnlineMetadataCandidate,
    fillLocalSongMetadataOnline,
} from '../../../src/services/localSongMetadataMatchService';
import { autoMatchedCoverLane } from '../../../src/services/localMetadataCoverDownloads';
import { applyLocalSongMatchSelection, resolveLyricMatchMetadataSelection } from '../../../src/services/localSongMatchSelectionService';
import { findAutomaticOnlineMetadataCandidate, type OnlineMetadataCandidate } from '../../../src/services/onlineMetadataSearchService';
import { fetchCoverBlob, removeCachedCover, storeLocalSongOnlineCover } from '../../../src/services/coverCache';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';
import type * as OnlineMetadataSearch from '../../../src/services/onlineMetadataSearchService';

// test/unit/localLibrary/localLibraryFieldPlanWrites.test.ts
// The automatic writes of a local song's shown fields against a real (fake-indexeddb) library: an online match only
// fills gaps, a lyric match touches no metadata, switches and the restore put file values back, manual edits stay.

vi.mock('../../../src/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearch>(),
    findAutomaticOnlineMetadataCandidate: vi.fn(),
}));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({
    cacheLocalSongOnlineCover: vi.fn().mockResolvedValue(true),
    fetchCoverBlob: vi.fn(),
    storeLocalSongOnlineCover: vi.fn(),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: vi.fn(),
}));
const sources = vi.hoisted(() => ({ ready: ['qq'] as string[] }));
vi.mock('../../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: sources.ready, skipped: [] }),
}));

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const tagged = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/Album/${id}.flac`,
    folderName: 'Library',
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded', albumName: 'Tag Album' },
    duration: 200000,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    ...patch,
});

const fromFileName = (id: string, patch: Partial<LocalSong> = {}) => tagged(id, {
    title: 'Name Title',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    ...patch,
});

const candidate = (patch: Partial<OnlineMetadataCandidate> = {}): OnlineMetadataCandidate => ({
    source: 'qq',
    songId: 'mid',
    title: 'Online Title',
    artists: [{ name: 'Online Artist' }],
    album: { id: 'album', name: 'Online Album' },
    coverUrl: 'https://example.test/cover.jpg',
    durationMs: 200000,
    score: 95,
    titleMatched: true,
    artistMatched: true,
    albumMatched: true,
    durationMatched: true,
    raw: { id: 'mid', name: 'Online Title', artists: [], album: { id: 0, name: '' }, durationMs: 200000 },
    ...patch,
});

const shown = async (songId: string) => {
    const [song, assignment] = await Promise.all([
        appDatabase.local_music.get(songId),
        appDatabase.local_library_assignments.get(songId),
    ]);
    const names = async (ids: string[]) => (await appDatabase.local_library_entities.bulkGet(ids)).map(entity => entity?.displayName);
    return {
        title: song?.title,
        titleOrigin: song?.titleOrigin,
        artists: await names(assignment?.artistEntityIds ?? []),
        artistOrigin: assignment?.artistOrigin,
        album: (await names(assignment?.albumEntityId ? [assignment.albumEntityId] : []))[0],
        albumOrigin: assignment?.albumOrigin,
        useOnlineCover: Boolean(song?.useOnlineCover),
    };
};

/** One automatic fill, and the download of the cover it switched to in the cover lane, as the background fill does. */
const fill = async (songId: string, match: OnlineMetadataCandidate | null = candidate(), signal?: AbortSignal) => {
    vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(match);
    const song = (await appDatabase.local_music.get(songId))!;
    const update = await fillLocalSongMetadataOnline(song, { signal });
    const coverUrl = update.coverToCache;
    if (coverUrl) await new Promise<void>((resolve) => { autoMatchedCoverLane.submit(songId, coverUrl, { onEnd: () => resolve() }); });
    return update;
};

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
};

const ONLINE = {
    source: 'qq' as const, songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
    coverUrl: 'https://example.test/cover.jpg',
};

describe('local song field plan writes', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        await resetLocalMetadataFill();
        sources.ready = ['qq'];
        vi.mocked(fetchCoverBlob).mockResolvedValue(new Blob(['cover']));
        vi.mocked(storeLocalSongOnlineCover).mockResolvedValue(true);
        vi.mocked(removeCachedCover).mockResolvedValue(undefined);
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    it('stores an online match without overriding any tagged field', async () => {
        await assignImportedSongs([tagged('tags', { localCoverAssetId: `sha256:${'a'.repeat(64)}` })]);
        const before = await shown('tags');

        await expect(fill('tags')).resolves.toMatchObject({ status: 'matched' });

        expect(await shown('tags')).toEqual(before);
        expect((await appDatabase.local_music.get('tags'))?.onlineMetadata).toMatchObject({
            songId: 'mid', matchMode: 'strict', fileSignature: 'sig-tags',
        });
    });

    it('fills what was only read off the file name, and what was missing', async () => {
        await assignImportedSongs([fromFileName('names')]);

        await fill('names');

        expect(await shown('names')).toEqual({
            title: 'Online Title', titleOrigin: 'auto-match',
            artists: ['Online Artist'], artistOrigin: 'auto-match',
            album: 'Online Album', albumOrigin: 'auto-match',
            useOnlineCover: true,
        });
    });

    // #1505：用户在文件夹批量里确认的近似候选（只差歌手）和严格采纳的一样只补缺：标签里的歌手不换，文件名读出的歌手照字段规划补上。
    it('fills only the gaps from a near candidate the user confirmed', async () => {
        const near = candidate({ artists: [{ name: 'Composer' }], artistMatched: false, score: 72 });
        await assignImportedSongs([tagged('tags'), fromFileName('names')]);

        for (const songId of ['tags', 'names']) {
            await expect(applyConfirmedLocalSongMetadataCandidate((await appDatabase.local_music.get(songId))!, near))
                .resolves.toMatchObject({ status: 'matched', changed: true });
        }

        expect(findAutomaticOnlineMetadataCandidate).not.toHaveBeenCalled();
        expect(await shown('tags')).toEqual({
            title: 'Tag Title', titleOrigin: 'import',
            artists: ['Tag Artist'], artistOrigin: 'import',
            album: 'Tag Album', albumOrigin: 'import',
            useOnlineCover: true,
        });
        expect((await shown('names')).artists).toEqual(['Composer']);
        expect((await appDatabase.local_music.get('tags'))?.onlineMetadata).toMatchObject({
            songId: 'mid', matchMode: 'strict', fileSignature: 'sig-tags',
        });
        expect((await appDatabase.local_music.get('tags'))?.metadataMatchState).toMatchObject({ result: 'matched' });
    });

    // #1415：判断有没有本地封面读库里的最新记录，不读调用方手里的旧对象。
    it('keeps the online cover out when the latest record has a local cover the passed copy lacks', async () => {
        await assignImportedSongs([fromFileName('cover')]);
        const stale = (await appDatabase.local_music.get('cover'))!;
        await appDatabase.local_music.update('cover', { localCoverAssetId: `sha256:${'b'.repeat(64)}`, localCoverSource: 'embedded' });
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate());

        await fillLocalSongMetadataOnline(stale);

        expect((await appDatabase.local_music.get('cover'))?.useOnlineCover).toBeFalsy();
    });

    it('rejects an old search and a pending confirmation after a file is replaced', async () => {
        const original = tagged('stale', { localCoverAssetId: 'sha256:old' });
        await assignImportedSongs([{ ...original, fileSignature: 'new', localCoverAssetId: 'sha256:new' }]);
        const match = candidate({ album: { name: 'Tag Album' } });
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(match);
        const options = { replaceLocalCover: true };
        expect((await fillLocalSongMetadataOnline(original, options)).status).toBe('skipped');
        expect((await applyConfirmedLocalSongMetadataCandidate(original, match, options)).status).toBe('skipped');
        expect((await appDatabase.local_music.get('stale'))?.onlineMetadata).toBeUndefined();
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(null);
        await fillLocalSongMetadataOnline(original, options);
        expect((await appDatabase.local_music.get('stale'))?.metadataMatchState).toBeUndefined();
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockRejectedValueOnce(new Error('offline'));
        await fillLocalSongMetadataOnline(original, options);
        expect((await appDatabase.local_music.get('stale'))?.metadataMatchState).toBeUndefined();
    });

    it('only changes the artwork when a previous match filled all other gaps', async () => {
        await assignImportedSongs([fromFileName('filled', { localCoverAssetId: 'sha256:own' })]);
        await fill('filled');
        const run = async (album: string) => {
            vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({
                album: { name: album }, artists: [{ name: 'Another Artist' }], coverUrl: 'https://example.test/new.jpg',
            }));
            return fillLocalSongMetadataOnline((await appDatabase.local_music.get('filled'))!, { replaceLocalCover: true });
        };
        expect((await run('Single')).changed).toBe(false);
        expect(await shown('filled')).toMatchObject({ artists: ['Online Artist'], useOnlineCover: false });
        expect((await run('Online Album')).changed).toBe(true);
        expect(await shown('filled')).toMatchObject({ artists: ['Online Artist'], useOnlineCover: true });
    });

    it('protects existing artwork across releases, including after an explicit exception', async () => {
        const cover = { localCoverAssetId: 'sha256:art', localCoverSource: 'embedded' as const };
        await assignImportedSongs([tagged('own', cover), tagged('empty'), fromFileName('untagged', cover)]);
        const run = async (id: string, options = {}) => fillLocalSongMetadataOnline((await appDatabase.local_music.get(id))!, options);
        const replace = { replaceLocalCover: true };
        for (const album of [undefined, { name: 'Tag Album (Deluxe)' }]) {
            vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({ album }));
            expect((await run('own', replace)).coverToCache).toBeUndefined();
            expect((await shown('own')).useOnlineCover).toBe(false);
            expect((await appDatabase.local_music.get('own'))?.onlineMetadata?.replacesLocalCover).toBeUndefined();
        }
        await run('empty', replace);
        expect((await shown('empty')).useOnlineCover).toBe(true);
        expect((await appDatabase.local_music.get('empty'))?.onlineMetadata?.replacesLocalCover).toBeUndefined();
        await run('untagged', replace);
        expect((await shown('untagged')).useOnlineCover).toBe(true);
        await run('own', { ...replace, allowDifferentAlbum: true });
        expect((await shown('own')).useOnlineCover).toBe(true);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({ coverUrl: 'https://example.test/single.jpg' }));
        expect((await run('own')).coverToCache).toBeUndefined();
        expect((await appDatabase.local_music.get('own'))?.onlineMetadata?.coverUrl).toBe('https://example.test/cover.jpg');
    });

    // 文件夹批量的「用在线封面替换文件自带的封面」：换上在线封面；封面开关关掉换回、再开又换上；后续自动匹配保留这个选择；恢复为文件信息时连选择一起忘掉。
    it('replaces the file\'s cover when asked, and keeps that choice until the switch or a restore takes it back', async () => {
        await assignImportedSongs([tagged('own', { localCoverAssetId: `sha256:${'c'.repeat(64)}`, localCoverSource: 'embedded' })]);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({ album: { name: 'ＴＡＧ   album' } }));

        await expect(fillLocalSongMetadataOnline((await appDatabase.local_music.get('own'))!, { replaceLocalCover: true }))
            .resolves.toMatchObject({ status: 'matched', changed: true, coverToCache: 'https://example.test/cover.jpg' });
        expect(await shown('own')).toMatchObject({ title: 'Tag Title', artists: ['Tag Artist'], useOnlineCover: true });
        expect((await appDatabase.local_music.get('own'))?.onlineMetadata?.replacesLocalCover).toBe(true);

        // A later automatic match (the background fill asks nothing about covers) keeps the choice.
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({ album: { name: 'Tag Album' }, coverUrl: 'https://example.test/other.jpg' }));
        await fillLocalSongMetadataOnline((await appDatabase.local_music.get('own'))!);
        expect((await appDatabase.local_music.get('own'))?.onlineMetadata).toMatchObject({
            replacesLocalCover: true, coverUrl: 'https://example.test/other.jpg',
        });
        expect((await shown('own')).useOnlineCover).toBe(true);

        await reconcileLocalSongFieldPlans('all', { ...ALL_ON, autoMatchCover: false }, ['cover']);
        expect((await shown('own')).useOnlineCover).toBe(false);
        await reconcileLocalSongFieldPlans('all', ALL_ON, ['cover'], { mode: 'fill' });
        expect((await shown('own')).useOnlineCover).toBe(true);

        await restoreAutoMatchedMetadata('all');
        expect((await shown('own')).useOnlineCover).toBe(false);
        expect((await appDatabase.local_music.get('own'))?.onlineMetadata).toBeUndefined();
    });

    // 批量换了在线封面以后，用户在匹配窗口里只把封面改回文件的：之后开关关了再开也不能再换回在线封面。
    it('stops replacing the file\'s cover once the user picks it back in a match window', async () => {
        await assignImportedSongs([tagged('back', { localCoverAssetId: `sha256:${'e'.repeat(64)}`, localCoverSource: 'embedded' })]);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({ album: { name: 'ＴＡＧ   album' } }));
        await fillLocalSongMetadataOnline((await appDatabase.local_music.get('back'))!, { replaceLocalCover: true });
        expect((await shown('back')).useOnlineCover).toBe(true);

        await applyLocalSongMatchSelection({ songId: 'back', metadata: 'keep', cover: 'embedded', lyrics: 'keep' });
        expect((await shown('back')).useOnlineCover).toBe(false);
        expect((await appDatabase.local_music.get('back'))?.onlineMetadata).toMatchObject({ matchMode: 'strict' });
        expect((await appDatabase.local_music.get('back'))?.onlineMetadata?.replacesLocalCover).toBeUndefined();

        await reconcileLocalSongFieldPlans('all', { ...ALL_ON, autoMatchCover: false }, ['cover']);
        await reconcileLocalSongFieldPlans('all', ALL_ON, ['cover'], { mode: 'fill' });
        expect((await shown('back')).useOnlineCover).toBe(false);
    });

    it('replaces the file\'s cover with a near candidate the user confirmed when asked', async () => {
        await assignImportedSongs([tagged('near', { localCoverAssetId: `sha256:${'f'.repeat(64)}`, localCoverSource: 'embedded' })]);
        const near = candidate({ album: { name: 'Tag Album' }, artists: [{ name: 'Composer' }], artistMatched: false, score: 72 });

        await expect(applyConfirmedLocalSongMetadataCandidate((await appDatabase.local_music.get('near'))!, near, { replaceLocalCover: true }))
            .resolves.toMatchObject({ status: 'matched', changed: true });
        expect(await shown('near')).toMatchObject({ artists: ['Tag Artist'], useOnlineCover: true });
    });

    it('leaves the file\'s cover when not asked, or when the match has no cover', async () => {
        const ownCover = { localCoverAssetId: `sha256:${'d'.repeat(64)}`, localCoverSource: 'embedded' as const };
        await assignImportedSongs([tagged('plain', ownCover), tagged('bare', ownCover)]);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate());
        await fillLocalSongMetadataOnline((await appDatabase.local_music.get('plain'))!);
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockResolvedValue(candidate({ coverUrl: undefined }));
        await fillLocalSongMetadataOnline((await appDatabase.local_music.get('bare'))!, { replaceLocalCover: true });

        for (const songId of ['plain', 'bare']) {
            expect((await shown(songId)).useOnlineCover).toBe(false);
            expect((await appDatabase.local_music.get(songId))?.onlineMetadata?.replacesLocalCover).toBeUndefined();
        }
    });

    it('records no-match without touching the fields', async () => {
        await assignImportedSongs([fromFileName('none')]);
        const before = await shown('none');

        await expect(fill('none', null)).resolves.toMatchObject({ status: 'no-match' });

        expect(await shown('none')).toEqual(before);
        expect((await appDatabase.local_music.get('none'))?.metadataMatchState).toMatchObject({ result: 'no-match' });
    });

    // 解耦：歌词匹配只写歌词字段（#1395：歌词流程即使采纳了别的歌，曲库 assignment 也不变）。
    it('leaves title, assignment and cover choice alone when a lyric match is written', async () => {
        await assignImportedSongs([fromFileName('lyrics')]);
        await fill('lyrics');
        const before = await shown('lyrics');

        await patchLocalSongLyricMatch('lyrics', {
            matchedLyrics: { lines: [], isWordByWord: true },
            matchedIsPureMusic: false,
            matchedLyricsSongId: 'other-song',
            matchedLyricsSource: 'kugou',
        }, { skipIfMarkedPureMusic: true });

        expect(await shown('lyrics')).toEqual(before);
        expect((await appDatabase.local_music.get('lyrics'))?.matchedLyricsSongId).toBe('other-song');
    });

    it('puts an auto-matched album back to the file value when the album switch goes off, keeping manual ones', async () => {
        await assignImportedSongs([fromFileName('auto'), fromFileName('hand')]);
        await fill('auto');
        await fill('hand');
        await applyManualMetadata('hand', ['Hand Artist'], 'Hand Album');

        await reconcileLocalSongFieldPlans('all', { ...ALL_ON, autoMatchAlbum: false }, ['album']);

        expect(await shown('auto')).toMatchObject({
            title: 'Online Title', artistOrigin: 'auto-match', album: undefined, albumOrigin: 'import',
        });
        expect(await shown('hand')).toMatchObject({ album: 'Hand Album', albumOrigin: 'manual', artists: ['Hand Artist'] });
    });

    it('restores only what automatic matching set, and forgets the matches it took but not one picked by hand', async () => {
        await assignImportedSongs([fromFileName('auto'), fromFileName('hand'), fromFileName('picked')]);
        await fill('auto');
        await fill('hand');
        await applyManualMetadata('hand', ['Hand Artist'], 'Hand Album');
        await applyOnlineMetadataCandidate((await appDatabase.local_music.get('picked'))!, candidate({ songId: 'picked' }), {
            useOnlineMetadata: true, useOnlineCover: true,
        });
        const picked = await appDatabase.local_music.get('picked');

        await expect(restoreAutoMatchedMetadata('all')).resolves.toEqual(expect.arrayContaining(['auto', 'hand']));

        expect(await shown('auto')).toEqual({
            title: 'Name Title', titleOrigin: 'import',
            artists: ['Name Artist'], artistOrigin: 'import',
            album: undefined, albumOrigin: 'import',
            useOnlineCover: false,
        });
        expect(await shown('hand')).toMatchObject({
            title: 'Name Title', artists: ['Hand Artist'], artistOrigin: 'manual', album: 'Hand Album', albumOrigin: 'manual',
        });
        const restored = await appDatabase.local_music.get('auto');
        expect(restored?.noAutoMatch).toBeUndefined();
        expect(restored?.onlineMetadata).toBeUndefined();
        expect(restored?.metadataMatchState).toMatchObject({ result: 'restored' });
        // A strict match behind manual fields is forgotten as well: the manual fields stand on their own.
        expect((await appDatabase.local_music.get('hand'))?.onlineMetadata).toBeUndefined();
        // A match picked in a dialog: its fields and cover are the user's, they and the match stay.
        expect(await appDatabase.local_music.get('picked')).toEqual(picked);
        expect(removeCachedCover).toHaveBeenCalledWith('cover_local_auto');
    });

    // A loose match of an earlier version goes too; a migrated one only while the song does not show its cover (that
    // cover counts as picked by hand and the match holds its address).
    // A migrated match stays while something shown stands on it: its cover shown, fields the migration took from it
    // ('manual-match'), or a collection cover falling back to its address for a song without a cover of its own.
    it('forgets a loose match, and a migrated one only once nothing shown stands on it', async () => {
        const OWN_COVER = `sha256:${'a'.repeat(64)}`;
        const stored = (id: string, matchMode: 'auto' | 'legacy', patch: Partial<LocalSong> = {}) => tagged(id, {
            localCoverAssetId: OWN_COVER,
            onlineMetadata: { ...ONLINE, matchMode, matchedAt: 1 },
            metadataMatchState: { attemptedAt: 1, result: 'matched' },
            ...patch,
        });
        await assignImportedSongs([
            stored('auto', 'auto', { localCoverAssetId: undefined }),
            stored('legacy-unused', 'legacy'),
            stored('legacy-cover-shown', 'legacy', { useOnlineCover: true }),
            stored('legacy-title', 'legacy', { title: 'Online Title', titleOrigin: 'manual-match' }),
            stored('legacy-artists', 'legacy'),
            stored('legacy-album', 'legacy'),
            stored('legacy-collection-cover', 'legacy', { localCoverAssetId: undefined }),
        ]);
        await appDatabase.local_library_assignments.update('legacy-artists', { artistOrigin: 'manual-match' });
        await appDatabase.local_library_assignments.update('legacy-album', { albumOrigin: 'manual-match' });

        const changed = await restoreAutoMatchedMetadata('all');

        expect(changed.sort()).toEqual(['auto', 'legacy-unused']);
        for (const id of ['auto', 'legacy-unused']) {
            const song = await appDatabase.local_music.get(id);
            expect(song?.onlineMetadata).toBeUndefined();
            expect(song?.metadataMatchState).toMatchObject({ result: 'restored' });
        }
        for (const id of ['legacy-cover-shown', 'legacy-title', 'legacy-artists', 'legacy-album', 'legacy-collection-cover']) {
            expect(await appDatabase.local_music.get(id)).toMatchObject({
                onlineMetadata: { matchMode: 'legacy' },
                metadataMatchState: { result: 'matched' },
            });
        }
        expect(await appDatabase.local_music.get('legacy-title')).toMatchObject({ title: 'Online Title', titleOrigin: 'manual-match' });
    });

    // A switch turned off and on again after a restore must not fill from the match the restore was meant to undo.
    it('puts no online value back when a switch is turned off and on again after a restore', async () => {
        await assignImportedSongs([fromFileName('toggled')]);
        await fill('toggled');
        await restoreAutoMatchedMetadata('all');
        const restored = await shown('toggled');
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockClear();

        useLocalLibrarySettingsStore.getState().setAutoMatchSetting('autoMatchArtists', false);
        useLocalLibrarySettingsStore.getState().setAutoMatchSetting('autoMatchArtists', true);
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchAlbum: false, autoMatchCover: false });
        useLocalLibrarySettingsStore.setState(ALL_ON);
        // Waits for the switch work, the queueing of a switch turned on included.
        await resetLocalMetadataFill();

        expect(await shown('toggled')).toEqual(restored);
        expect(restored).toMatchObject({ title: 'Name Title', artists: ['Name Artist'], artistOrigin: 'import', useOnlineCover: false });
        expect(findAutomaticOnlineMetadataCandidate).not.toHaveBeenCalled();
    });

    it('restores only the fields asked for', async () => {
        await assignImportedSongs([fromFileName('auto')]);
        await fill('auto');

        await restoreAutoMatchedMetadata(['auto'], ['artists']);

        expect(await shown('auto')).toMatchObject({
            title: 'Online Title', artists: ['Name Artist'], artistOrigin: 'import', album: 'Online Album', useOnlineCover: true,
        });
        // The fields not restored still show the match: it is kept.
        expect(await appDatabase.local_music.get('auto')).toMatchObject({
            onlineMetadata: { songId: 'mid', matchMode: 'strict' },
            metadataMatchState: { result: 'matched' },
        });
    });

    it('writes nothing with every metadata switch off', async () => {
        await assignImportedSongs([fromFileName('off')]);
        useLocalLibrarySettingsStore.setState({ autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false });
        const before = await appDatabase.local_music.get('off');

        await expect(fill('off')).resolves.toMatchObject({ status: 'skipped' });

        expect(findAutomaticOnlineMetadataCandidate).not.toHaveBeenCalled();
        expect(await appDatabase.local_music.get('off')).toEqual(before);
    });

    // 中-3：扫描快速阶段的半成品（标签还没读）不参与计划：不补、不还原、不改。
    it('leaves a record whose tags are not read yet as it is', async () => {
        await assignImportedSongs([fromFileName('mid-scan')]);
        await fill('mid-scan');
        await appDatabase.local_music.update('mid-scan', { embeddedMetadataVersion: undefined });
        const before = await shown('mid-scan');

        await restoreAutoMatchedMetadata(['mid-scan']);
        await reconcileLocalSongFieldPlans(['mid-scan'], { ...ALL_ON, autoMatchTitle: false });
        await expect(applyAutoMatchedOnlineMetadata('mid-scan', { ...ONLINE, title: 'Other' }, ALL_ON)).resolves.toEqual({ status: 'skipped' });

        expect(await shown('mid-scan')).toEqual(before);
        expect((await appDatabase.local_music.get('mid-scan'))?.onlineMetadata?.title).toBe('Online Title');
    });

    // 第二轮中-1：上一版（版本 7）扫过、没有 artistSource 的记录升级后照样能补、能被关开关收回、能还原，
    // 包括旧的宽松流程按 auto-match 写进去的专辑。
    it('plans a record the previous release scanned like a current one', async () => {
        const previous = {
            embeddedMetadataVersion: 7,
            importedMetadata: { title: 'Name Title', titleSource: 'filename' as const, artistNames: ['Name Artist'] },
        };
        await assignImportedSongs([fromFileName('filled', previous), fromFileName('loose', previous)]);
        await appDatabase.local_library_entities.put({
            id: 'wrong-album', kind: 'album', displayName: 'Wrong Album', normalizedAliases: ['wrong album'], createdAt: 1, updatedAt: 1,
        } as never);
        await appDatabase.local_library_assignments.update('loose', { albumEntityId: 'wrong-album', albumOrigin: 'auto-match' });

        await expect(fill('filled')).resolves.toMatchObject({ status: 'matched' });
        expect(await shown('filled')).toMatchObject({
            title: 'Online Title', titleOrigin: 'auto-match', artists: ['Name Artist'], artistOrigin: 'import', album: 'Online Album',
        });

        await reconcileLocalSongFieldPlans('all', { ...ALL_ON, autoMatchAlbum: false }, ['album']);
        expect(await shown('filled')).toMatchObject({ title: 'Online Title', album: undefined, albumOrigin: 'import' });
        expect(await shown('loose')).toMatchObject({ album: undefined, albumOrigin: 'import' });

        await restoreAutoMatchedMetadata('all');
        expect(await shown('filled')).toMatchObject({ title: 'Name Title', titleOrigin: 'import', useOnlineCover: false });
    });

    // 第二轮中-1：还没读标签的记录（快速阶段）连"没找到"也不记，免得它读完标签后被当成找过。
    it('records no search outcome for a record whose tags are not read yet', async () => {
        await assignImportedSongs([fromFileName('quick', { embeddedMetadataVersion: undefined })]);
        const before = await appDatabase.local_music.get('quick');

        await recordLocalSongMetadataMatchState('quick', () => ({ attemptedAt: 1, result: 'no-match' }));

        expect(await appDatabase.local_music.get('quick')).toEqual(before);
    });

    // 第三轮低-2：没写就报没写（歌不在、标签没读），补全据此知道这次失败没进库、撤回时不扣。
    it('says whether it wrote the search outcome', async () => {
        await assignImportedSongs([fromFileName('quick', { embeddedMetadataVersion: undefined }), fromFileName('read')]);
        const failed = () => ({ attemptedAt: 1, result: 'failed' as const, failures: 1 });

        await expect(recordLocalSongMetadataMatchState('quick', failed)).resolves.toBe(false);
        await expect(recordLocalSongMetadataMatchState('gone', failed)).resolves.toBe(false);
        await expect(recordLocalSongMetadataMatchState('read', failed)).resolves.toBe(true);
    });

    // 中-5：旧的宽松匹配显示着的字段：打开开关（fill）不收回；新的严格匹配缺的字段也不清掉旧值。
    it('takes back nothing an older loose match shows when a switch is turned on or a strict match lacks the field', async () => {
        await assignImportedSongs([fromFileName('old')]);
        await fill('old');
        await appDatabase.local_music.update('old', { onlineMetadata: { ...ONLINE, matchMode: 'auto', matchedAt: 1 } });
        const shownByOldMatch = await shown('old');

        await reconcileLocalSongFieldPlans('all', ALL_ON, ['title', 'artists', 'album', 'cover'], { mode: 'fill' });
        expect(await shown('old')).toEqual(shownByOldMatch);

        await applyAutoMatchedOnlineMetadata('old', { source: 'qq', songId: 'new', title: 'Strict Title', artists: [{ name: 'Online Artist' }] }, ALL_ON);
        expect(await shown('old')).toEqual({ ...shownByOldMatch, title: 'Strict Title' });
    });

    // 中-4：在跑的那次在写库前发现自己已被放弃（signal 已 abort），就什么都不写。
    it('writes nothing for a run aborted while it searched', async () => {
        await assignImportedSongs([fromFileName('aborted')]);
        const search = deferred<OnlineMetadataCandidate | null>();
        vi.mocked(findAutomaticOnlineMetadataCandidate).mockReturnValue(search.promise);
        const controller = new AbortController();
        const before = await appDatabase.local_music.get('aborted');

        const running = fillLocalSongMetadataOnline(before!, { signal: controller.signal });
        controller.abort();
        search.resolve(candidate());

        await expect(running).rejects.toMatchObject({ name: 'AbortError' });
        expect(await appDatabase.local_music.get('aborted')).toEqual(before);
        await expect(applyAutoMatchedOnlineMetadata('aborted', ONLINE, ALL_ON, 1, { signal: controller.signal })).resolves.toEqual({ status: 'skipped' });
        expect(await appDatabase.local_music.get('aborted')).toEqual(before);
    });

    // 中-4(b)：封面下载带 signal（封面那一路的）；下载完时库里已经不显示这张在线封面（被还原了）就不写缓存。
    it('does not cache a downloaded cover the song no longer shows', async () => {
        await assignImportedSongs([fromFileName('restored')]);
        const download = deferred<Blob>();
        vi.mocked(fetchCoverBlob).mockReturnValue(download.promise);
        const controller = new AbortController();

        const running = fill('restored', candidate(), controller.signal);
        await vi.waitFor(() => expect(fetchCoverBlob).toHaveBeenCalledWith('https://example.test/cover.jpg', expect.any(AbortSignal)));
        await restoreAutoMatchedMetadata(['restored']);
        download.resolve(new Blob(['cover']));
        await running.catch(() => undefined);

        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
        expect((await appDatabase.local_music.get('restored'))?.useOnlineCover).toBeFalsy();
    });

    it('takes the cover back out of the cache when the song stopped showing it while it was written', async () => {
        await assignImportedSongs([fromFileName('late')]);
        vi.mocked(storeLocalSongOnlineCover).mockImplementation(async () => {
            await appDatabase.local_music.update('late', { useOnlineCover: false });
            return true;
        });

        await fill('late');

        // After the write: the fill drops the old picture before handing the cover on, which alone would pass a
        // "last called with" check.
        expect(removeCachedCover).toHaveBeenLastCalledWith('cover_local_late');
        expect(vi.mocked(removeCachedCover).mock.invocationCallOrder.at(-1))
            .toBeGreaterThan(vi.mocked(storeLocalSongOnlineCover).mock.invocationCallOrder[0]);
    });

    // 第二轮中-3：已经显示着在线封面、新的严格匹配换了封面地址：按封面变化处理，清掉旧图的缓存、按新地址重新缓存。
    it('re-caches the cover when a new strict match moves a shown online cover to another picture', async () => {
        await assignImportedSongs([fromFileName('moved', {
            useOnlineCover: true,
            onlineMetadata: { ...ONLINE, coverUrl: 'https://example.test/old-cover.jpg', matchMode: 'auto', matchedAt: 1 },
        })]);

        await expect(fill('moved', candidate({ coverUrl: 'https://example.test/new-cover.jpg' }))).resolves.toMatchObject({ status: 'matched' });

        const after = await appDatabase.local_music.get('moved');
        expect(after).toMatchObject({ useOnlineCover: true, onlineMetadata: { coverUrl: 'https://example.test/new-cover.jpg' } });
        expect(removeCachedCover).toHaveBeenCalledWith('cover_local_moved');
        expect(fetchCoverBlob).toHaveBeenCalledWith('https://example.test/new-cover.jpg', expect.any(AbortSignal));
        expect(storeLocalSongOnlineCover).toHaveBeenCalledWith('moved', expect.any(Blob));
        expect(vi.mocked(removeCachedCover).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(storeLocalSongOnlineCover).mock.invocationCallOrder[0]);
    });

    // 第二轮中-3：已经显示着的在线封面不动：新匹配没有封面、封面是早先选的（v8 迁移来的算手动）、
    // 或封面开关关着（新匹配不许补封面）时，留着原来的封面地址，也不动封面缓存。
    it('keeps a shown online cover when the new strict match has none or may not fill the cover', async () => {
        const showing = (matchMode: 'auto' | 'legacy') => ({
            useOnlineCover: true,
            onlineMetadata: { ...ONLINE, coverUrl: 'https://example.test/old-cover.jpg', matchMode, matchedAt: 1 },
        });
        await assignImportedSongs([
            fromFileName('bare-match', showing('auto')),
            fromFileName('picked', showing('legacy')),
            fromFileName('switch-off', showing('legacy')),
        ]);

        const keptShownCover = async (songId: string) => expect(await appDatabase.local_music.get(songId)).toMatchObject({
            useOnlineCover: true,
            onlineMetadata: { matchMode: 'strict', title: 'Online Title', coverUrl: 'https://example.test/old-cover.jpg' },
        });

        await fill('bare-match', candidate({ coverUrl: undefined }));
        await keptShownCover('bare-match');
        await fill('picked', candidate({ coverUrl: 'https://example.test/new-cover.jpg' }));
        await keptShownCover('picked');
        expect(removeCachedCover).not.toHaveBeenCalled();
        useLocalLibrarySettingsStore.setState({ autoMatchCover: false });
        await fill('switch-off', candidate({ coverUrl: 'https://example.test/new-cover.jpg' }));
        await keptShownCover('switch-off');
        expect(removeCachedCover).not.toHaveBeenCalledWith('cover_local_switch-off');
        expect(storeLocalSongOnlineCover).not.toHaveBeenCalled();
    });

    // 第二轮中-5：歌词窗口里只换歌词、没动元数据和封面开关：补上的专辑和在线封面都不动，不按文件值还原，存着的匹配也不换。
    it('keeps what was filled when only the lyrics are picked in the lyric match window', async () => {
        await assignImportedSongs([tagged('mix', {
            importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded' },
        })]);
        await fill('mix', candidate({ title: 'Tag Title', artists: [{ name: 'Tag Artist' }] }));
        const before = await shown('mix');
        expect(before).toMatchObject({ album: 'Online Album', albumOrigin: 'auto-match', useOnlineCover: true });
        vi.mocked(removeCachedCover).mockClear();

        const lyricResult = candidate({ songId: 'lyric-song', title: 'Tag Title', album: { name: 'Some Album' }, coverUrl: 'https://example.test/other.jpg' });
        await applyLocalSongMatchSelection({
            songId: 'mix',
            ...resolveLyricMatchMetadataSelection('qq', lyricResult, {}),
            lyrics: 'online',
            onlineLyrics: { lyrics: { lines: [], isWordByWord: false }, songId: 'lyric-song', source: 'qq', isPureMusic: false },
        });

        expect(await shown('mix')).toEqual(before);
        const after = await appDatabase.local_music.get('mix');
        expect(after).toMatchObject({ matchedLyricsSongId: 'lyric-song', onlineMetadata: { songId: 'mid', matchMode: 'strict' } });
        expect(removeCachedCover).not.toHaveBeenCalled();
    });

    // 第二轮中-5：只打开元数据开关、封面开关没动：名字换成选的结果，正显示的在线封面地址不跟着换（换了列表和播放器会两张图）。
    it('keeps the shown online cover when only the metadata of a picked result is taken', async () => {
        await assignImportedSongs([fromFileName('names-only')]);
        await fill('names-only');
        vi.mocked(removeCachedCover).mockClear();

        const picked = candidate({ songId: 'picked', title: 'Picked Title', coverUrl: 'https://example.test/picked.jpg' });
        await applyLocalSongMatchSelection({
            songId: 'names-only',
            ...resolveLyricMatchMetadataSelection('qq', picked, { useOnlineMetadata: true }),
            lyrics: 'keep',
        });

        expect(await appDatabase.local_music.get('names-only')).toMatchObject({
            title: 'Picked Title',
            titleOrigin: 'manual-match',
            useOnlineCover: true,
            onlineMetadata: { songId: 'picked', matchMode: 'manual', coverUrl: 'https://example.test/cover.jpg' },
        });
        expect(removeCachedCover).not.toHaveBeenCalled();
    });

    // 第二轮中-5：元数据窗口里只开了封面开关、没碰元数据开关：元数据不动（不按文件值还原，手改的歌手也留着）。
    it('touches no metadata when only the cover is taken in the metadata dialog', async () => {
        await assignImportedSongs([tagged('cover-only')]);
        await applyManualMetadata('cover-only', ['Hand Artist'], 'Tag Album');
        const before = await shown('cover-only');

        await applyOnlineMetadataCandidate((await appDatabase.local_music.get('cover-only'))!, candidate(), { useOnlineCover: true });

        expect(await shown('cover-only')).toEqual({ ...before, useOnlineCover: true });
    });

    // 低-1：没有能用的元数据源不记 no-match，留给下次。
    it('records nothing when no source can match a local song right now', async () => {
        await assignImportedSongs([fromFileName('offline')]);
        sources.ready = [];
        const before = await appDatabase.local_music.get('offline');

        await expect(fill('offline', null)).resolves.toMatchObject({ status: 'skipped' });

        expect(findAutomaticOnlineMetadataCandidate).not.toHaveBeenCalled();
        expect(await appDatabase.local_music.get('offline')).toEqual(before);
    });

    // 低-6：没有 assignment 的歌只重算专辑时，歌手按文件值补上，不被写空。
    it('fills in the artist from the file when only the album of a song without an assignment is planned', async () => {
        await assignImportedSongs([fromFileName('bare')]);
        await appDatabase.local_library_assignments.delete('bare');

        await reconcileLocalSongFieldPlans(['bare'], ALL_ON, ['album']);

        expect(await shown('bare')).toMatchObject({ artists: ['Name Artist'], artistOrigin: 'import' });
    });
});
