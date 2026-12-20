// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import type { LocalLibraryAssignment } from '@/types/localLibrary';
import type { LocalSongShownMetadata } from '@/services/localSongShownMetadata';
import type * as ShownMetadata from '@/services/localSongShownMetadata';
import type * as LyricMatchSources from '@/utils/lyrics/lyricMatchSources';

// test/unit/lyrics/localSongLyricMatchInfo.test.ts
// What the lyric match window of a local file searches for and scores against: the song as it is shown (its
// assignment), never the stored online match as a whole. 「不使用在线数据」 forgets the match and the song shows the
// file's values again (a record from before it forgot the match may still hold one); a strict match leaves a tagged
// artist shown; a manual match shows its own values.
// The window searches once what the song shows is read, or once reading it failed (the file's values then). Another
// song in the open window drops the one before's results, and its answer still to come, before the new song is read:
// a save then would store the earlier song's result on the new one.

type WindowSearch = {
    query: string;
    results: Array<{ id: string }>;
    selectedResult: { id: string } | null;
    isSearching: boolean;
    setSelectedResult: (result: { id: string } | null) => void;
};

const env = vi.hoisted(() => ({
    asked: [] as Array<{ text: string; artist: string; answer: (ids: string[]) => void }>,
    resolveShown: null as ((value: unknown) => void) | null,
    rejectShown: null as ((error: unknown) => void) | null,
    search: null as WindowSearch | null,
    preview: null as { artist: string; album: string } | null,
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/components/modal/lyric-match/LyricMatchWindow', () => ({
    LyricMatchWindow: ({ search, preview }: { search: WindowSearch; preview: { artist: string; album: string } }) => {
        env.search = search;
        env.preview = preview;
        return null;
    },
}));
vi.mock('@/hooks/useLyricMatchSources', () => ({ useLyricMatchSources: () => ({ sources: ['qq'], routes: { qq: 'source' } }) }));
vi.mock('@/utils/lyrics/lyricMatchSources', async (importOriginal) => ({
    ...await importOriginal<typeof LyricMatchSources>(),
    // Answered by hand (`answer`), so an answer can come after the window has moved on.
    searchLyricMatchResults: (_source: string, text: string, target: { artist: string }) => new Promise((resolve) => {
        env.asked.push({ text, artist: target.artist, answer: ids => resolve({ songs: ids.map(id => ({ id })) }) });
    }),
}));
vi.mock('@/components/shared/useConfirmDialog', () => ({ useConfirmDialog: () => ({ ask: async () => true, dialog: null }) }));
vi.mock('@/services/localCoverAssetUrl', () => ({ getLocalCoverAssetUrl: () => null }));
vi.mock('@/services/localSongShownMetadata', async (importOriginal) => ({
    ...await importOriginal<typeof ShownMetadata>(),
    loadLocalSongShownMetadata: () => new Promise((resolve, reject) => {
        env.resolveShown = resolve;
        env.rejectShown = reject;
    }),
}));

const { localSongLyricMatchInfo } = await import('@/components/modal/lyric-match/localSongMatch');
const { describeLocalSongShownMetadata } = await import('@/services/localSongShownMetadata');
const { default: LocalSongLyricMatch } = await import('@/components/modal/lyric-match/LocalSongLyricMatch');

const ONLINE = {
    source: 'qq' as const, songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }], album: { name: 'Online Album' },
    matchMode: 'strict' as const, matchedAt: 1,
};

const song = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'song',
    fileName: 'File Title.flac',
    filePath: 'Library/File Title.flac',
    title: 'File Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'File Title', titleSource: 'embedded', artistNames: ['File Artist'], artistSource: 'embedded', albumName: 'File Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    onlineMetadata: ONLINE,
    ...patch,
} as LocalSong);

const assignment = (artistOrigin: LocalLibraryAssignment['artistOrigin'], albumOrigin: LocalLibraryAssignment['albumOrigin']): LocalLibraryAssignment => ({
    songId: 'song', artistEntityIds: ['artist'], artistOrigin, albumEntityId: 'album', albumOrigin, updatedAt: 1,
});

describe('what the lyric match window of a local file searches for', () => {
    it('is the file\'s values after 「不使用在线数据」, its match forgotten', () => {
        const restored = song({ onlineMetadata: undefined, noAutoMatch: true, metadataMatchState: { attemptedAt: 1, result: 'restored' } });
        const shown = describeLocalSongShownMetadata(restored, assignment('import', 'import'), { artists: ['File Artist'], album: 'File Album' });
        expect(localSongLyricMatchInfo(restored, shown)).toEqual({ title: 'File Title', artist: 'File Artist', album: 'File Album', durationMs: 200000 });
    });

    it('is the file\'s values for a record from before 「不使用在线数据」 forgot the match, the match still stored', () => {
        const restored = song();
        const shown = describeLocalSongShownMetadata(restored, assignment('import', 'import'), { artists: ['File Artist'], album: 'File Album' });
        expect(localSongLyricMatchInfo(restored, shown)).toEqual({ title: 'File Title', artist: 'File Artist', album: 'File Album', durationMs: 200000 });
    });

    it('is the tagged artist a strict match left shown, with the album it filled', () => {
        const tagged = song();
        const shown = describeLocalSongShownMetadata(tagged, assignment('import', 'auto-match'), { artists: ['File Artist'], album: 'Online Album' });
        expect(localSongLyricMatchInfo(tagged, shown)).toMatchObject({ artist: 'File Artist', album: 'Online Album' });
    });

    it('is the values of a manual match as shown', () => {
        const matched = song({ title: 'Manual Title', titleOrigin: 'manual-match', onlineMetadata: { ...ONLINE, matchMode: 'manual' } });
        const shown = describeLocalSongShownMetadata(matched, assignment('manual-match', 'manual-match'), { artists: ['Manual Artist'], album: 'Manual Album' });
        expect(localSongLyricMatchInfo(matched, shown)).toEqual({ title: 'Manual Title', artist: 'Manual Artist', album: 'Manual Album', durationMs: 200000 });
    });

    it('is the file\'s artists and album while what the song shows is not known, not the online match', () => {
        expect(localSongLyricMatchInfo(song())).toMatchObject({ artist: 'File Artist', album: 'File Album' });
    });
});

describe('the lyric match window of a local file', () => {
    let root: Root;
    const shownAsFile: LocalSongShownMetadata = { title: 'File Title', artists: ['File Artist'], album: 'File Album', usesOnlineMetadata: false, usesOnlineCover: false };
    const FILE_QUERY = 'File Title - File Artist - File Album';

    beforeAll(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    });
    beforeEach(() => {
        env.asked.length = 0;
        env.search = null;
        env.preview = null;
        root = createRoot(document.createElement('div'));
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
    });

    const draw = (of: LocalSong = song()) => act(async () => {
        root.render(React.createElement(LocalSongLyricMatch, {
            song: of, onClose: () => {}, onMatch: () => {}, onPureMusicMarkChanged: () => {}, isDaylight: false,
        }));
    });
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const readShown = async (shown: LocalSongShownMetadata) => {
        await act(async () => { env.resolveShown!(shown); });
        await settle();
    };
    const asked = () => env.asked.map(({ text, artist }) => ({ text, artist }));
    const shownNow = () => ({
        results: env.search!.results.map(result => result.id),
        chosen: env.search!.selectedResult?.id ?? null,
        searching: env.search!.isSearching,
    });

    it('searches what the song shows once it is read, not the stored online match', async () => {
        await draw();
        expect(env.asked).toEqual([]);
        await readShown(shownAsFile);
        expect(env.search!.query).toBe(FILE_QUERY);
        expect(asked()).toEqual([{ text: FILE_QUERY, artist: 'File Artist' }]);
    });

    it('still searches, with the file\'s values, when what the song shows cannot be read', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await draw();
        await act(async () => { env.rejectShown!(new Error('broken')); });
        await settle();
        expect(env.search!.query).toBe(FILE_QUERY);
        expect(asked()).toEqual([{ text: FILE_QUERY, artist: 'File Artist' }]);
    });

    // Song A to song B while the window is open: until B is read, nothing of A's is left to save on B, and nothing is
    // searched for B with A's names.
    const songA = song({ id: 'a', title: 'Song A', importedMetadata: { title: 'Song A', titleSource: 'embedded', artistNames: ['Artist A'], artistSource: 'embedded', albumName: 'Album A' } });
    const songB = song({ id: 'b', title: 'Song B', importedMetadata: { title: 'Song B', titleSource: 'embedded', artistNames: ['Artist B'], artistSource: 'embedded', albumName: 'Album B' } });
    const shownA: LocalSongShownMetadata = { title: 'Song A', artists: ['Shown A'], album: 'Album A', usesOnlineMetadata: true, usesOnlineCover: false };
    const shownB: LocalSongShownMetadata = { title: 'Song B', artists: ['Shown B'], album: 'Album B', usesOnlineMetadata: true, usesOnlineCover: false };
    const waitingForB = async () => {
        expect(shownNow()).toEqual({ results: [], chosen: null, searching: true });
        expect(env.search!.query).toBe('Song B - Artist B - Album B');
        expect(asked().every(({ artist }) => artist === 'Shown A')).toBe(true);
        await readShown(shownB);
        expect(asked().at(-1)).toEqual({ text: 'Song B - Shown B - Album B', artist: 'Shown B' });
        expect(env.search!.query).toBe('Song B - Shown B - Album B');
    };

    it('drops the song before\'s results and chosen result while another song is read', async () => {
        await draw(songA);
        await readShown(shownA);
        await act(async () => { env.asked[0].answer(['a-1']); });
        await act(async () => { env.search!.setSelectedResult(env.search!.results[0]); });
        expect(shownNow()).toEqual({ results: ['a-1'], chosen: 'a-1', searching: false });

        await draw(songB);
        await settle();
        await waitingForB();
    });

    it('drops the song before\'s answer that comes while another song is read', async () => {
        await draw(songA);
        await readShown(shownA);
        const lateForA = env.asked[0];

        await draw(songB);
        await settle();
        await act(async () => { lateForA.answer(['a-late']); });
        await waitingForB();
    });

    // The same song's record replaced (a refresh): what it shows stays until it is read again, not the file's values.
    it('keeps showing what the song shows while the same song\'s new record is read', async () => {
        const shownOnline: LocalSongShownMetadata = { title: 'File Title', artists: ['Shown Artist'], album: 'Shown Album', usesOnlineMetadata: true, usesOnlineCover: false };
        await draw();
        await readShown(shownOnline);
        expect(env.preview).toMatchObject({ artist: 'Shown Artist', album: 'Shown Album' });
        await draw(song());
        expect(env.preview).toMatchObject({ artist: 'Shown Artist', album: 'Shown Album' });
        await readShown(shownOnline);
        expect(env.preview).toMatchObject({ artist: 'Shown Artist', album: 'Shown Album' });
    });
});
