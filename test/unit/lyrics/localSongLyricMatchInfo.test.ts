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
// assignment), never the stored online match as a whole. After 「不使用在线数据」 the match is still stored while the
// song shows the file's values again; a strict match leaves a tagged artist shown; a manual match shows its own values.
// The window searches once what the song shows is read, or once reading it failed (the file's values then).

const env = vi.hoisted(() => ({
    asked: [] as Array<{ text: string; artist: string }>,
    resolveShown: null as ((value: unknown) => void) | null,
    rejectShown: null as ((error: unknown) => void) | null,
    query: null as string | null,
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/components/modal/lyric-match/LyricMatchWindow', () => ({
    LyricMatchWindow: ({ search }: { search: { query: string } }) => {
        env.query = search.query;
        return null;
    },
}));
vi.mock('@/hooks/useLyricMatchSources', () => ({ useLyricMatchSources: () => ({ sources: ['qq'], routes: { qq: 'source' } }) }));
vi.mock('@/utils/lyrics/lyricMatchSources', async (importOriginal) => ({
    ...await importOriginal<typeof LyricMatchSources>(),
    searchLyricMatchResults: async (_source: string, text: string, target: { artist: string }) => {
        env.asked.push({ text, artist: target.artist });
        return { songs: [] };
    },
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
    it('is the file\'s values after 「不使用在线数据」, the online match still stored', () => {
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

    beforeAll(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    });
    beforeEach(() => {
        env.asked.length = 0;
        env.query = null;
        root = createRoot(document.createElement('div'));
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
    });

    const draw = () => act(async () => {
        root.render(React.createElement(LocalSongLyricMatch, {
            song: song(), onClose: () => {}, onMatch: () => {}, onPureMusicMarkChanged: () => {}, isDaylight: false,
        }));
    });
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    it('searches what the song shows once it is read, not the stored online match', async () => {
        await draw();
        expect(env.asked).toEqual([]);
        await act(async () => { env.resolveShown!(shownAsFile); });
        await settle();
        expect(env.query).toBe('File Title - File Artist - File Album');
        expect(env.asked).toEqual([{ text: 'File Title - File Artist - File Album', artist: 'File Artist' }]);
    });

    it('still searches, with the file\'s values, when what the song shows cannot be read', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await draw();
        await act(async () => { env.rejectShown!(new Error('broken')); });
        await settle();
        expect(env.query).toBe('File Title - File Artist - File Album');
        expect(env.asked).toEqual([{ text: 'File Title - File Artist - File Album', artist: 'File Artist' }]);
    });
});
