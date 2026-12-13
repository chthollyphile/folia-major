import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, LyricData } from '@/types';
import { appDatabase } from '@/services/appDatabase';
import { getLocalSong, saveLocalSong } from '@/services/db';
import { isLocalSongLyricSearchStopped, matchLocalSongLyrics, prematchLocalSongLyrics } from '@/services/localLyricsMatch';
import {
    forgetLocalSongLyricSearchMisses,
    isLyricSearchStoppedFor,
    LOCAL_LYRIC_SEARCH_MISS_LIMIT,
    lyricSearchMissesFor,
} from '@/services/localLyricSearchStop';
import { clearLyricPrematches } from '@/services/lyricPrematch';
import { applyLocalSongMatchSelection } from '@/services/localSongMatchSelectionService';
import { fillAllMissingLocalMetadata } from '@/services/localMetadataFill';
import { notifyLocalLyricSearchStopChanged } from '@/services/localMusicEvents';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import { autoMatchBestLyric, type AutoMatchBestLyricOptions, type AutoMatchOutcome } from '@/utils/lyrics/autoMatchBestLyric';
import { applyUploadedLocalLyrics } from '@/utils/lyrics/localLyricsUpload';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';

// test/unit/services/localLyricSearchStop.test.ts
// The stop on a local song's automatic lyric search, against a real (fake-indexeddb) library: two searches in a row that
// found nothing with every source answering stop the song's play and prematch from searching; a search that did not
// reach the sources counts nothing; a hit, a user's lyric or match choice, a lyric import, "match all missing", a
// changed title or file all let it go again. One search counts once, however many plays took it, and a search begun
// before the user let it go counts nothing after.

const lyricSettings = vi.hoisted(() => ({
    autoUseBestLyric: true,
    preferredAlternativeLyricSource: 'amll',
    localLyricsPriority: 'local' as 'local' | 'online',
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({ autoMatchBestLyric: vi.fn() }));
vi.mock('@/stores/useLyricSettingsStore', () => ({ useLyricSettingsStore: { getState: () => lyricSettings } }));
vi.mock('@/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: ['qq'], skipped: [] }),
    isParticipantReady: () => true,
    participantSkipReason: () => null,
}));
vi.mock('@/services/localMusicEvents', () => ({
    notifyLocalMusicUpdated: vi.fn(),
    notifyLocalSongsPatched: vi.fn(),
    notifyLocalSongMatchStored: vi.fn(),
    notifyLocalLyricSearchStopChanged: vi.fn(),
}));

const SONG_ID = 'quiet-song';

const record = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: SONG_ID,
    fileName: 'x7k2q9.mp3',
    filePath: 'Library/x7k2q9.mp3',
    folderName: 'Library',
    title: 'x7k2q9',
    titleOrigin: 'import',
    importedMetadata: { title: 'x7k2q9', titleSource: 'filename', artistNames: [], albumName: undefined },
    duration: 30000,
    fileSize: 1,
    fileSignature: 'Library/x7k2q9.mp3|1|100',
    mimeType: 'audio/mpeg',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    ...patch,
});

const lyrics: LyricData = { lines: [{ fullText: 'la', startTime: 0, endTime: 1, words: [] }], isWordByWord: true };
const found = () => ({
    lyrics,
    source: 'qq' as const,
    id: 'mid-1',
    song: { id: 'mid-1', name: 'x7k2q9', artists: [], album: { id: 0, name: '' }, durationMs: 30000 },
});

/** The match ends as `outcome`, telling it as autoMatchBestLyric does. */
const answer = (outcome: AutoMatchOutcome) => async (_title: string, _artist: string, _ms: number, options?: AutoMatchBestLyricOptions) => {
    options?.onOutcome?.(outcome);
    return outcome === 'found' ? found() : null;
};

/** A match left open until `settle` ends it as `outcome`. */
const heldAnswer = () => {
    let settle!: (outcome: AutoMatchOutcome) => void;
    vi.mocked(autoMatchBestLyric).mockImplementationOnce((_title, _artist, _ms, options) => new Promise((resolve) => {
        settle = (outcome) => {
            options?.onOutcome?.(outcome);
            resolve(outcome === 'found' ? found() : null);
        };
    }));
    return { settle: (outcome: AutoMatchOutcome) => settle(outcome) };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const stored = async () => (await appDatabase.local_music.get(SONG_ID))!;
const play = async () => matchLocalSongLyrics((await getLocalSong(SONG_ID))!);

describe('the stop on a local song\'s automatic lyric search', () => {
    beforeEach(async () => {
        vi.resetAllMocks();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        clearLyricPrematches();
        lyricSettings.localLyricsPriority = 'local';
        lyricSettings.autoUseBestLyric = true;
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true });
        await appDatabase.local_music.clear();
        await appDatabase.local_music.put(record());
    });

    it('stops after two searches in a row that found nothing, every source answering: the third play asks nothing', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));

        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(false);
        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: LOCAL_LYRIC_SEARCH_MISS_LIMIT });
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
        expect(notifyLocalLyricSearchStopChanged).toHaveBeenCalledWith([SONG_ID]);

        const onMatching = vi.fn();
        await expect(matchLocalSongLyrics((await getLocalSong(SONG_ID))!, { onMatching })).resolves.toBeNull();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        // Nothing is said to be matching: nothing is.
        expect(onMatching).not.toHaveBeenCalled();
        // Nor is the next song's match made ahead of time.
        await prematchLocalSongLyrics(SONG_ID);
        await flush();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
    });

    it('counts nothing, and clears nothing, for a search that did not reach the sources or failed', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();

        vi.mocked(autoMatchBestLyric).mockImplementation(answer('unreached'));
        await play();
        await play();
        vi.mocked(autoMatchBestLyric).mockRejectedValue(new Error('offline'));
        await play();
        // An older matcher that tells nothing counts as not reached.
        vi.mocked(autoMatchBestLyric).mockResolvedValue(null);
        await play();

        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(5);
    });

    it('forgets the misses on a hit', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('found'));
        await play();

        const hit = await stored();
        expect(hit.matchedLyrics?.lines[0].fullText).toBe('la');
        expect(hit.lyricSearchMisses).toBeUndefined();
    });

    it('searches again when what it would search changed: another title, or the file changed', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();
        await play();
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);

        await appDatabase.local_music.put({ ...await stored(), title: 'A title set by hand', titleOrigin: 'manual-match' });
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(false);
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(3);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });

        await play();
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
        await appDatabase.local_music.put({ ...await stored(), fileSignature: 'Library/x7k2q9.mp3|2|200' });
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(5);
    });

    it('is let go by the user: a search in the match window, a choice there, a lyric import, "match all missing"', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        const stop = async () => {
            await appDatabase.local_music.put({ ...await stored(), lyricSearchMisses: undefined });
            await play();
            await play();
            expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
        };

        await stop();
        await expect(forgetLocalSongLyricSearchMisses([SONG_ID])).resolves.toEqual([SONG_ID]);
        expect((await stored()).lyricSearchMisses).toBeUndefined();
        expect(notifyLocalLyricSearchStopChanged).toHaveBeenLastCalledWith([SONG_ID]);

        await stop();
        await applyLocalSongMatchSelection({ songId: SONG_ID, metadata: 'keep', cover: 'keep', lyrics: 'automatic' });
        expect((await stored()).lyricSearchMisses).toBeUndefined();

        await stop();
        expect(applyUploadedLocalLyrics(await stored(), { content: '[00:01.00]la', isTranslation: false }).lyricSearchMisses).toBeUndefined();

        await stop();
        await appDatabase.local_music.put(record({ id: 'other', lyricSearchMisses: { inputs: 'x', count: 2 } }));
        await fillAllMissingLocalMetadata();
        await vi.waitFor(async () => {
            expect((await stored()).lyricSearchMisses).toBeUndefined();
            expect((await appDatabase.local_music.get('other'))!.lyricSearchMisses).toBeUndefined();
        });

        // Let go, it searches again and counts from none.
        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
    });

    it('counts no miss of a search begun before the user let the song go', async () => {
        await appDatabase.local_music.put(record({ lyricSearchMisses: undefined }));
        const held = heldAnswer();
        const played = play();
        await flush();
        await forgetLocalSongLyricSearchMisses([SONG_ID]);
        held.settle('none');
        await played;
        expect((await stored()).lyricSearchMisses).toBeUndefined();
    });

    it('counts one search once, whether the prematch made it and the play took it, or two plays took it', async () => {
        // Made ahead of time and found nothing, every source answering: the play takes it rather than asking again.
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await prematchLocalSongLyrics(SONG_ID);
        await flush();
        // The prematch itself writes nothing.
        expect((await stored()).lyricSearchMisses).toBeUndefined();
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });

        // The play while the prematch is under way, and a second play joining: one request, one miss.
        await appDatabase.local_music.put(record());
        const held = heldAnswer();
        await prematchLocalSongLyrics(SONG_ID);
        const first = play();
        const second = play();
        await flush();
        held.settle('none');
        await Promise.all([first, second]);
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
    });

    it('hands the play no prematch that did not reach the sources: the play asks again', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementationOnce(answer('unreached')).mockImplementation(answer('none'));
        await prematchLocalSongLyrics(SONG_ID);
        await flush();
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
    });

    it('counts no miss when an answer was written while the search ran (a pick in the match window)', async () => {
        const held = heldAnswer();
        const played = play();
        await flush();
        await appDatabase.local_music.put({ ...await stored(), matchedLyrics: lyrics, hasManualLyricSelection: true });
        held.settle('none');
        await played;
        expect((await stored()).lyricSearchMisses).toBeUndefined();
    });
});

describe('reading the stored misses', () => {
    beforeEach(async () => {
        await appDatabase.local_music.clear();
    });

    it('reads a record without them, or with a shape this build does not know, as none, without throwing', () => {
        const inputs = 'inputs';
        const shapes: unknown[] = [
            undefined, null, 3, 'two', {}, { inputs }, { count: 5 }, { inputs, count: '2' }, { inputs, count: 0 },
            { inputs, count: 1.5 }, { inputs: 7, count: 2 },
        ];
        for (const shape of shapes) {
            const song = record({ lyricSearchMisses: shape as LocalSong['lyricSearchMisses'] });
            expect(lyricSearchMissesFor(song, inputs)).toBe(0);
            expect(isLyricSearchStoppedFor(song, inputs)).toBe(false);
        }
        // A later build's misses with more fields are still read for what this one knows.
        expect(isLyricSearchStoppedFor(record({ lyricSearchMisses: { inputs, count: 2, since: 1 } as never }), inputs)).toBe(true);
    });

    it('keeps them through the record\'s storage, and a record of a build that wrote none reads as not stopped', async () => {
        await saveLocalSong(record({ lyricSearchMisses: { inputs: 'inputs', count: 2 } }));
        expect((await getLocalSong(SONG_ID))!.lyricSearchMisses).toEqual({ inputs: 'inputs', count: 2 });

        await saveLocalSong(record());
        const plain = (await getLocalSong(SONG_ID))!;
        expect(plain.lyricSearchMisses).toBeUndefined();
        await expect(isLocalSongLyricSearchStopped(plain)).resolves.toBe(false);
    });
});
