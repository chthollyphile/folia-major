// @builtin-sources
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import { matchLocalSongLyrics, prematchLocalSongLyrics } from '@/services/localLyricsMatch';
import { clearLyricPrematches, lyricPrematchView } from '@/services/lyricPrematch';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { patchLocalSongLyricMatch } from '@/services/localLibraryFieldPlanWrites';
import { getLocalLibraryCatalogSnapshot } from '@/services/localLibraryEntityRepository';
import { getLocalSong } from '@/services/db';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import type * as CrossSource from '@/services/onlineMusic/crossSource';

// test/unit/services/localLyricsPrematch.test.ts
// The lyric match of the next local song, made ahead of time by the same rules as when it plays, kept in memory only:
// the play takes it and writes it as it writes its own; a failed one, or one that found nothing, leaves the play to
// match as before; a play while it is under way waits for it rather than asking again. The play matches on the song's
// latest record, and a match made for other sources is not taken.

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
vi.mock('@/services/db', () => ({ getLocalSong: vi.fn() }));
const lyricSources = vi.hoisted(() => ({ ready: null as string[] | null }));
vi.mock('@/services/onlineMusic/crossSource', async (importOriginal) => {
    const real = await importOriginal<typeof CrossSource>();
    return {
        ...real,
        participants: ((feature, options) => (
            feature === 'lyrics' && lyricSources.ready ? { ready: lyricSources.ready, skipped: [] } : real.participants(feature, options)
        )) as typeof real.participants,
    };
});
vi.mock('@/stores/useLyricSettingsStore', () => ({
    useLyricSettingsStore: { getState: () => lyricSettings },
}));

const song = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'next-song',
    fileName: 'next.flac',
    filePath: 'Library/next.flac',
    title: 'Next title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Next title', titleSource: 'embedded', artistNames: ['Next artist'], albumName: 'Next album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});

const match = () => ({
    lyrics: { lines: [], isWordByWord: true },
    source: 'qq' as const,
    id: 'mid-1',
    song: { id: 'mid-1', name: 'Next title', artists: [{ id: 1, name: 'Next artist' }], album: { id: 2, name: 'Next album' }, durationMs: 200000 },
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('prematching a local song\'s lyrics', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        clearLyricPrematches();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        lyricSettings.localLyricsPriority = 'local';
        lyricSettings.autoUseBestLyric = true;
        lyricSources.ready = null;
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true });
        vi.mocked(getLocalLibraryCatalogSnapshot).mockResolvedValue({ entities: [], assignments: [] });
        vi.mocked(getLocalSong).mockImplementation(async () => song());
    });

    it('matches at prefetch priority and writes nothing until the song plays, which then takes the match and writes it', async () => {
        const found = match();
        vi.mocked(autoMatchBestLyric).mockResolvedValue(found);

        await prematchLocalSongLyrics('next-song');
        await flush();

        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(vi.mocked(autoMatchBestLyric).mock.calls[0][3]).toMatchObject({ fallbackPriority: 'prefetch' });
        expect(patchLocalSongLyricMatch).not.toHaveBeenCalled();

        await expect(matchLocalSongLyrics(song())).resolves.toBe(found.lyrics);

        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(patchLocalSongLyricMatch).toHaveBeenCalledWith('next-song', expect.objectContaining({
            matchedLyrics: found.lyrics, matchedLyricsSongId: 'mid-1', matchedLyricsSource: 'qq',
        }), { skipIfMarkedPureMusic: true });
    });

    it('sends one request when the song starts playing while its prematch is still under way', async () => {
        const found = match();
        let answer!: (value: ReturnType<typeof match>) => void;
        vi.mocked(autoMatchBestLyric).mockImplementation(() => new Promise(resolve => { answer = resolve; }));

        await prematchLocalSongLyrics('next-song');
        const played = matchLocalSongLyrics(song());
        await flush();
        answer(found);

        await expect(played).resolves.toBe(found.lyrics);
        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(patchLocalSongLyricMatch).toHaveBeenCalledOnce();
    });

    it('leaves the play to match on its own when the prematch failed', async () => {
        const found = match();
        vi.mocked(autoMatchBestLyric).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(found);

        await prematchLocalSongLyrics('next-song');
        await flush();
        await expect(matchLocalSongLyrics(song())).resolves.toBe(found.lyrics);

        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect(vi.mocked(autoMatchBestLyric).mock.calls[1][3]).toMatchObject({ fallbackPriority: 'foreground' });
        expect(patchLocalSongLyricMatch).toHaveBeenCalledOnce();
    });

    it('matches again at play when the song\'s tags changed after the prematch, even when the player holds the old record', async () => {
        vi.mocked(autoMatchBestLyric).mockResolvedValue(match());
        await prematchLocalSongLyrics('next-song');
        await flush();

        // The metadata fill wrote a title since; the player still holds the record from before.
        vi.mocked(getLocalSong).mockResolvedValue(song({ title: 'Title the metadata fill found' }));
        await matchLocalSongLyrics(song());

        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect(vi.mocked(autoMatchBestLyric).mock.calls[1][0]).toBe('Title the metadata fill found');
    });

    it('takes a match made on the latest record when the player holds an older one', async () => {
        const found = match();
        vi.mocked(autoMatchBestLyric).mockResolvedValue(found);
        vi.mocked(getLocalSong).mockResolvedValue(song({ title: 'Title the metadata fill found' }));
        await prematchLocalSongLyrics('next-song');
        await flush();

        await expect(matchLocalSongLyrics(song())).resolves.toBe(found.lyrics);
        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(vi.mocked(autoMatchBestLyric).mock.calls[0][0]).toBe('Title the metadata fill found');
    });

    it('asks again at play when the prematch found nothing: a source may have been out of reach for a moment', async () => {
        const found = match();
        vi.mocked(autoMatchBestLyric).mockResolvedValueOnce(null).mockResolvedValueOnce(found);

        await prematchLocalSongLyrics('next-song');
        await flush();
        expect(lyricPrematchView()).toEqual([]);
        await expect(matchLocalSongLyrics(song())).resolves.toBe(found.lyrics);

        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect(vi.mocked(autoMatchBestLyric).mock.calls[1][3]).toMatchObject({ fallbackPriority: 'foreground' });
    });

    it('hands the play a prematch that found the song instrumental', async () => {
        vi.mocked(autoMatchBestLyric).mockResolvedValue({ isPureMusic: true, source: 'qq', id: 'mid-1' } as never);
        await prematchLocalSongLyrics('next-song');
        await flush();

        await matchLocalSongLyrics(song());
        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect(patchLocalSongLyricMatch).toHaveBeenCalledWith('next-song', expect.objectContaining({ matchedIsPureMusic: true }), { skipIfMarkedPureMusic: true });
    });

    it('matches again at play when the sources taking part in lyric matching changed since the prematch', async () => {
        vi.mocked(autoMatchBestLyric).mockResolvedValue(match());
        lyricSources.ready = ['qq', 'kugou'];
        await prematchLocalSongLyrics('next-song');
        await flush();

        lyricSources.ready = ['kugou'];
        await matchLocalSongLyrics(song());
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
    });

    it('does not prematch what the play would not match: own lyrics, the switch off, a song marked instrumental, lyrics matched before', async () => {
        const cases: Array<[string, () => void]> = [
            ['own lyrics', () => vi.mocked(getLocalSong).mockResolvedValue(song({ hasEmbeddedLyrics: true, embeddedLyricsContent: '[00:00.00]Tag' }))],
            ['switch off', () => useLocalLibrarySettingsStore.setState({ autoMatchLyrics: false })],
            ['instrumental', () => vi.mocked(getLocalSong).mockResolvedValue(song({ markedPureMusic: true }))],
            ['matched before', () => vi.mocked(getLocalSong).mockResolvedValue(song({ matchedLyrics: { lines: [], isWordByWord: false } }))],
            ['gone', () => vi.mocked(getLocalSong).mockResolvedValue(undefined)],
        ];
        for (const [, arrange] of cases) {
            useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true });
            arrange();
            await prematchLocalSongLyrics('next-song');
        }
        await flush();

        expect(autoMatchBestLyric).not.toHaveBeenCalled();
        expect(lyricPrematchView()).toEqual([]);
    });

    it('decides whether to match on the latest record, not the one the player holds', async () => {
        vi.mocked(autoMatchBestLyric).mockResolvedValue(match());
        const onMatching = vi.fn();
        // Marked instrumental since the player read it.
        vi.mocked(getLocalSong).mockResolvedValue(song({ markedPureMusic: true }));
        await expect(matchLocalSongLyrics(song(), { onMatching })).resolves.toBeNull();
        expect(onMatching).not.toHaveBeenCalled();

        // The player's copy says it has lyrics of its own; the latest record no longer does.
        vi.mocked(getLocalSong).mockResolvedValue(song());
        await matchLocalSongLyrics(song({ hasEmbeddedLyrics: true, embeddedLyricsContent: '[00:00.00]Tag' }), { onMatching });
        expect(onMatching).toHaveBeenCalledOnce();
        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
    });

    it('hands the caller the record it judged on, the one given when the latest cannot be read', async () => {
        const onRead = vi.fn();
        const latest = song({ markedPureMusic: true });
        vi.mocked(getLocalSong).mockResolvedValueOnce(latest);
        await matchLocalSongLyrics(song(), { onRead });
        expect(onRead).toHaveBeenLastCalledWith(latest);

        const given = song();
        vi.mocked(getLocalSong).mockRejectedValueOnce(new Error('closed'));
        vi.mocked(autoMatchBestLyric).mockResolvedValue(match());
        await matchLocalSongLyrics(given, { onRead });
        expect(onRead).toHaveBeenLastCalledWith(given);
    });
});
