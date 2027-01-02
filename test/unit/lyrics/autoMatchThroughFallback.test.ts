import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoMatchBestLyric } from '@/utils/lyrics/autoMatchBestLyric';
import { fetchAmllDbLyrics, searchAmllDbSongs } from '@/utils/lyrics/providers/amllDbProvider';
import { toProviderResult } from '@/services/lyricFallback/toProviderResult';
import {
    registerLyricSourceFallback,
    setLyricSourceFallbackPolicy,
    type LyricSourceEntry,
    type LyricSourceFallbackAccess,
} from '@/utils/lyrics/lyricSources';
import type { SongResult } from '@/types';

// test/unit/lyrics/autoMatchThroughFallback.test.ts
// The automatic lyric pick end to end with no source mod at all and two fake fallbacks standing in (crossSource.ts
// routes both there): it searches and fetches through them, lends the chorus ranges of one that shares them to the
// fetch of the one asked after it, and fetches a song picked in the metadata dialog by its id (knownById) with no
// search; an AMLL DB lyric kept under a NetEase id takes the ranges NetEase lent only for that very song, else NetEase's
// chorus for that id over ranges another platform lent, and keeps the lyric without a chorus where none is had.
// Nothing is reached: the fallbacks are fakes and AMLL DB answers what a test gives it.

vi.mock('@/utils/lyrics/providers/amllDbProvider', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    fetchAmllDbLyrics: vi.fn(async () => null),
    searchAmllDbSongs: vi.fn(async () => []),
}));

vi.mock('@/utils/lyrics/workerClient', async () => {
    const { parseLyricsByFormat } = await import('@/utils/lyrics/parserCore');
    return {
        parseLyricsAsync: vi.fn(async (
            format: Parameters<typeof parseLyricsByFormat>[0],
            content: string,
            translation: string,
            options: Parameters<typeof parseLyricsByFormat>[3],
            romanization: string,
        ) => parseLyricsByFormat(format, content, translation, options, romanization)),
    };
});

const entry = (id: string): LyricSourceEntry => ({ id, labelKey: `lyricProvider.${id}`, platform: true, metadataMatch: true, localMetadataIdentity: true });
const song = (providerId: string, id: number | string): SongResult => ({
    id, name: 'Song Title', artists: [{ id: 1, name: 'Singer' }], album: { id: 2, name: 'Album' }, durationMs: 180_000,
    sourceRef: { kind: 'online', providerId, mediaId: String(id) },
} as SongResult);
const lines = (isWordByWord: boolean) => ({
    lines: [
        { fullText: 'Verse', startTime: 0, endTime: 10, words: [] },
        { fullText: 'Chorus', startTime: 84, endTime: 90, words: [] },
    ],
    isWordByWord,
});
const CHORUS = [{ startTime: 84, endTime: 142 }];

const neteaseFallback = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => [song('netease', 101)]),
    // Lines only, with its chorus ranges: kept as the fallback, its ranges lent on.
    fetch: vi.fn(async () => ({ lyrics: lines(false) as never, isPureMusic: false, chorusRanges: CHORUS })),
    songKey: candidate => String(candidate.id),
    knownById: songId => (/^\d+$/.test(String(songId)) ? Number(songId) : null),
    sharesChorusRanges: true,
    getChorusRanges: vi.fn(async () => CHORUS),
    getSongDetail: vi.fn(async () => null),
});
const qqFallback = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => [{ ...song('qq', 7), qqMid: 'mid7' }]),
    fetch: vi.fn(async () => ({ lyrics: lines(true) as never, isPureMusic: false })),
    songKey: candidate => String(candidate.qqMid ?? candidate.id),
    getChorusRanges: vi.fn(async () => []),
    getSongDetail: vi.fn(async () => null),
});

describe('autoMatchBestLyric through the fallbacks', () => {
    const undo: Array<() => void> = [];
    let netease: LyricSourceFallbackAccess;
    let qq: LyricSourceFallbackAccess;

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        netease = neteaseFallback();
        qq = qqFallback();
        // Asked straight through: no gate here.
        undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access }));
        undo.push(registerLyricSourceFallback(entry('netease'), netease));
        undo.push(registerLyricSourceFallback(entry('qq'), qq));
    });

    afterEach(() => {
        undo.splice(0).reverse().forEach(step => step());
        vi.restoreAllMocks();
    });

    it('searches and fetches through them, and lends the chorus ranges of one that shares them', async () => {
        const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'netease' });
        expect(netease.search).toHaveBeenCalled();
        expect(netease.fetch).toHaveBeenCalledWith(expect.objectContaining({ id: 101 }), { chorusRanges: [] });
        // AMLL DB was asked under the NetEase id the fallback found, and had nothing.
        expect(vi.mocked(fetchAmllDbLyrics)).toHaveBeenCalled();
        expect(qq.search).toHaveBeenCalled();
        expect(qq.fetch).toHaveBeenCalledWith(expect.objectContaining({ qqMid: 'mid7' }), { chorusRanges: CHORUS });
        expect(match).toMatchObject({ source: 'qq', id: 7, qqMid: 'mid7' });
        expect(match && 'lyrics' in match && match.lyrics.isWordByWord).toBe(true);
    });

    it('fetches the song picked in the metadata dialog by its id, with no search', async () => {
        const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, {
            metadataCandidate: { source: 'netease', songId: '101' },
            exactMatchOnly: true,
        });
        expect(netease.search).not.toHaveBeenCalled();
        expect(netease.fetch).toHaveBeenCalledWith(expect.objectContaining({ id: 101 }), { chorusRanges: [] });
        expect(qq.fetch).not.toHaveBeenCalled();
        expect(match).toMatchObject({ source: 'netease', id: 101 });
    });

    it('returns a pure-music verdict when a fallback returns only an instrumental notice line', async () => {
        vi.mocked(qq.fetch).mockImplementationOnce(async () => (
            toProviderResult({ main: { format: 'lrc', text: '[00:00.00]此歌曲为没有填词的纯音乐，请您欣赏' } }, 'qq fallback')
        ));

        const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'qq' });

        expect(match).toEqual({ isPureMusic: true, source: 'qq', id: 7 });
    });

    describe('an AMLL DB lyric kept under the NetEase id, which marks no chorus', () => {
        const amllLyrics = () => ({ ...lines(true), lines: lines(true).lines.map(line => ({ ...line })) });
        const chorusLines = (match: Awaited<ReturnType<typeof autoMatchBestLyric>>) => (
            match && 'lyrics' in match ? match.lyrics.lines.map(line => [line.fullText, Boolean(line.isChorus)]) : null
        );

        it('takes the chorus NetEase lent, for its own song, without asking again', async () => {
            vi.mocked(fetchAmllDbLyrics).mockResolvedValueOnce(amllLyrics() as never);
            const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'netease' });
            expect(match).toMatchObject({ source: 'amll', id: 101 });
            expect(chorusLines(match)).toEqual([['Verse', false], ['Chorus', true]]);
            expect(netease.getChorusRanges).not.toHaveBeenCalled();
        });

        it('takes NetEase\'s chorus for that id over the ranges another platform lent, theirs only where NetEase has none', async () => {
            // KuGou lends ranges of its own song, which mark another line.
            const kugou: LyricSourceFallbackAccess = {
                search: vi.fn(async () => [{ ...song('kugou', 'HASH'), kgHash: 'HASH' }]),
                fetch: vi.fn(async () => ({ lyrics: lines(false) as never, isPureMusic: false, chorusRanges: [{ startTime: 0, endTime: 10 }] })),
                songKey: candidate => String(candidate.kgHash ?? candidate.id),
                sharesChorusRanges: true,
                getChorusRanges: vi.fn(async () => []),
                getSongDetail: vi.fn(async () => null),
            };
            undo.push(registerLyricSourceFallback(entry('kugou'), kugou));
            // NetEase has no lyric of its own here: nothing of its chorus came with one.
            vi.mocked(netease.fetch).mockResolvedValue(null);
            vi.mocked(fetchAmllDbLyrics).mockResolvedValueOnce(amllLyrics() as never);
            const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'kugou' });
            expect(match).toMatchObject({ source: 'amll', id: 101 });
            expect(netease.getChorusRanges).toHaveBeenCalledWith(101);
            expect(chorusLines(match)).toEqual([['Verse', false], ['Chorus', true]]);

            vi.mocked(netease.getChorusRanges).mockResolvedValue([]);
            vi.mocked(fetchAmllDbLyrics).mockResolvedValueOnce(amllLyrics() as never);
            const lentOnly = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'kugou' });
            expect(chorusLines(lentOnly)).toEqual([['Verse', true], ['Chorus', false]]);
        });

        it('keeps the lyric, with no chorus, where NetEase\'s chorus fails and nothing was lent', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            // NetEase has no lyric of its own (so lends nothing), and asking its chorus fails (a time limit, a refusal).
            vi.mocked(netease.fetch).mockResolvedValue(null);
            vi.mocked(netease.getChorusRanges).mockRejectedValue(new Error('rate limited'));
            vi.mocked(fetchAmllDbLyrics).mockResolvedValueOnce(amllLyrics() as never);
            const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'netease' });
            expect(netease.getChorusRanges).toHaveBeenCalledWith(101);
            expect(match).toMatchObject({ source: 'amll', id: 101 });
            expect(match && 'lyrics' in match && match.lyrics.isWordByWord).toBe(true);
            expect(chorusLines(match)).toEqual([['Verse', false], ['Chorus', false]]);
        });

        it('asks NetEase\'s chorus for the id AMLL DB\'s own search found, not taking the ranges lent for another NetEase song', async () => {
            // The lyric AMLL DB's search lands on, under NetEase id 202, ends near the song's end (its search checks that).
            const searchedLyrics = () => ({
                lines: [...amllLyrics().lines, { fullText: 'Outro', startTime: 160, endTime: 175, words: [] }],
                isWordByWord: true,
            });
            vi.mocked(fetchAmllDbLyrics).mockImplementation(async (_platform, ids) => (
                [ids].flat().map(String).includes('202') ? searchedLyrics() as never : null
            ));
            vi.mocked(searchAmllDbSongs).mockResolvedValue([{
                id: 1, filename: '', createdAt: 0, musicNames: ['Song Title'], artistNames: ['Singer'], albumNames: ['Album'],
                ncmMusicIds: ['202'], qqMusicIds: [], appleMusicIds: [], spotifyIds: [], isrcs: [], authorIds: [], authorUsernames: [],
            }] as never);
            // NetEase's song 101 lent CHORUS; its ranges for 202 mark the verse.
            vi.mocked(netease.getChorusRanges).mockResolvedValue([{ startTime: 0, endTime: 10 }]);
            const match = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'netease' });
            expect(match).toMatchObject({ source: 'amll', id: 202 });
            expect(netease.getChorusRanges).toHaveBeenCalledWith(202);
            expect(chorusLines(match)).toEqual([['Verse', true], ['Chorus', false], ['Outro', false]]);

            // With none for 202, the lent ranges only stand in.
            vi.mocked(netease.getChorusRanges).mockResolvedValue([]);
            const lent = await autoMatchBestLyric('Song Title', 'Singer', 180_000, { preferredSource: 'netease' });
            expect(chorusLines(lent)).toEqual([['Verse', false], ['Chorus', true], ['Outro', false]]);
        });
    });
});
