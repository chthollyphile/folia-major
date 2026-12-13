import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, LyricData } from '@/types';
import { appDatabase } from '@/services/appDatabase';
import { getLocalSong, saveLocalSong } from '@/services/db';
import { isLocalSongLyricSearchStopped, matchLocalSongLyrics, prematchLocalSongLyrics } from '@/services/localLyricsMatch';
import {
    applyStoredLyricSearchMisses,
    forgetLocalSongLyricSearchMisses,
    isLyricSearchStoppedFor,
    LOCAL_LYRIC_SEARCH_MISS_GAP_MS,
    LOCAL_LYRIC_SEARCH_MISS_LIMIT,
    lyricSearchMissesFor,
    type LocalLyricSearchAsk,
} from '@/services/localLyricSearchStop';
import { clearLyricPrematches, lyricPrematchView } from '@/services/lyricPrematch';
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
// changed title or file, a source that joins and "best lyric" turned on all let it go again. One search counts once,
// however many plays took it; a search begun before the user let it go counts nothing after; a miss less than 30
// minutes after the one counted before counts nothing.

// The sources taking part in lyric matching now.
const sources = vi.hoisted(() => ({ ready: ['qq'] as string[] }));
const lyricSettings = vi.hoisted(() => ({
    autoUseBestLyric: true,
    preferredAlternativeLyricSource: 'amll',
    localLyricsPriority: 'local' as 'local' | 'online',
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({ autoMatchBestLyric: vi.fn() }));
vi.mock('@/stores/useLyricSettingsStore', () => ({ useLyricSettingsStore: { getState: () => lyricSettings } }));
vi.mock('@/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: [...sources.ready], skipped: [] }),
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
    return {
        settle: (outcome: AutoMatchOutcome) => settle(outcome),
        /** Waits until the match has begun (its caller read the record and asked). */
        begun: () => vi.waitFor(() => expect(settle).toBeTypeOf('function')),
    };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
/** The time read (Date.now). */
const clock = { now: 1_000_000_000 };
/** A gap after the last miss: the next counts. */
const later = () => { clock.now += LOCAL_LYRIC_SEARCH_MISS_GAP_MS + 1; };
const stored = async () => (await appDatabase.local_music.get(SONG_ID))!;
/** A play right now. */
const playNow = async () => matchLocalSongLyrics((await getLocalSong(SONG_ID))!);
/** A play a while after the one before: far enough apart that each miss counts. */
const play = async () => {
    later();
    return playNow();
};

describe('the stop on a local song\'s automatic lyric search', () => {
    beforeEach(async () => {
        vi.resetAllMocks();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
        sources.ready = ['qq'];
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
        await held.begun();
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
        await playNow();
        expect(autoMatchBestLyric).toHaveBeenCalledOnce();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });

        // The play while the prematch is under way, and a second play joining: one request, one miss.
        await appDatabase.local_music.put(record());
        const held = heldAnswer();
        await prematchLocalSongLyrics(SONG_ID);
        const first = playNow();
        const second = playNow();
        // Both plays wait on the prematch before it ends (each reads the record first).
        await vi.waitFor(() => expect(lyricPrematchView().find(view => view.songKey === `local:${SONG_ID}`)?.taken).toBe(true));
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
        await playNow();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
    });

    it('counts a miss only 30 minutes after the one counted before, and clears nothing within them', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();
        const first = (await stored()).lyricSearchMisses;
        expect(first).toMatchObject({ count: 1, at: clock.now });

        // Within the gap: a fallback's cache may answer what it answered then. It is asked, and counts nothing.
        clock.now += LOCAL_LYRIC_SEARCH_MISS_GAP_MS - 1;
        await playNow();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect((await stored()).lyricSearchMisses).toEqual(first);
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(false);

        // A gap after the first: it counts, and the song stops.
        clock.now += 1;
        await playNow();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 2, at: clock.now });
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
    });

    it('searches again when it would ask more: a source that joins, or "best lyric" turned on, not one that leaves', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        sources.ready = ['qq', 'kugou'];
        await play();
        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 2, sources: ['kugou', 'qq'], bestLyric: true });

        // One leaves: it asks less than it did, and stays stopped.
        sources.ready = ['qq'];
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);

        // Another joins: it asks a source it did not, and counts from one again.
        sources.ready = ['qq', 'netease'];
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(false);
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(3);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1, sources: ['netease', 'qq'] });

        // Without "best lyric" only the first source is asked; a stop then...
        lyricSettings.autoUseBestLyric = false;
        await play();
        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 2, sources: ['qq'], bestLyric: false });
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
        // ...ends when it is turned on, though no source joined.
        lyricSettings.autoUseBestLyric = true;
        sources.ready = ['qq'];
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(false);
        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1, bestLyric: true });
    });

    it('stays stopped when "best lyric" is turned off: that asks less, not more', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();
        await play();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 2, sources: ['qq'], bestLyric: true });

        lyricSettings.autoUseBestLyric = false;
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
        await play();
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 2, bestLyric: true });
    });

    it('counts a miss as usual when the last one is stamped later than now (the clock turned back), and stamps it now', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();
        const first = (await stored()).lyricSearchMisses!;
        // The clock is turned back an hour: the stored miss is from "the future".
        clock.now = first.at! - 60 * 60 * 1000;
        await playNow();
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 2, at: clock.now });
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(true);
    });

    it('counts no miss of a search begun before a choice in the match window', async () => {
        await appDatabase.local_music.put(record({ lyricSearchMisses: undefined }));
        const held = heldAnswer();
        const played = play();
        await held.begun();
        // A choice that writes no lyrics (the cover only): only the clear's epoch keeps the miss from counting.
        await applyLocalSongMatchSelection({ songId: SONG_ID, metadata: 'keep', cover: 'keep', lyrics: 'keep' });
        held.settle('none');
        await played;
        expect((await stored()).lyricSearchMisses).toBeUndefined();
    });

    it('has the play ask again when the prematch it takes found nothing before the user let the song go', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        const held = heldAnswer();
        await prematchLocalSongLyrics(SONG_ID);
        await held.begun();
        await forgetLocalSongLyricSearchMisses([SONG_ID]);
        held.settle('none');
        await vi.waitFor(() => expect(lyricPrematchView().find(view => view.songKey === `local:${SONG_ID}`)?.state).toBe('fulfilled'));
        await playNow();
        // Its own search, not the prematch's from before: that one counts nothing, its own counts one.
        expect(autoMatchBestLyric).toHaveBeenCalledTimes(2);
        expect((await stored()).lyricSearchMisses).toMatchObject({ count: 1 });
    });

    it('keeps a record held in memory from bringing let-go misses back when it is written back whole', async () => {
        vi.mocked(autoMatchBestLyric).mockImplementation(answer('none'));
        await play();
        await play();
        // The library list holds its own copy of the record, misses and all.
        const inMemory = await stored();
        expect(inMemory.lyricSearchMisses).toMatchObject({ count: 2 });

        await forgetLocalSongLyricSearchMisses([SONG_ID]);
        // What the library list does when it hears of it (useLibraryPlaybackController): that one field, in place.
        applyStoredLyricSearchMisses([inMemory], [await stored()]);
        // A file handle found again in its folder writes the copy back whole (localMusicService).
        await saveLocalSong({ ...inMemory, fileHandle: undefined });
        expect((await stored()).lyricSearchMisses).toBeUndefined();
        expect(await isLocalSongLyricSearchStopped(await stored())).toBe(false);
    });

    it('counts no miss when an answer was written while the search ran (a pick in the match window)', async () => {
        const held = heldAnswer();
        const played = play();
        await held.begun();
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
        const ask: LocalLyricSearchAsk = { inputs, sources: ['qq'], bestLyric: true };
        const shapes: unknown[] = [
            undefined, null, 3, 'two', {}, { inputs }, { count: 5 }, { inputs, count: '2' }, { inputs, count: 0 },
            { inputs, count: 1.5 }, { inputs: 7, count: 2 },
        ];
        for (const shape of shapes) {
            const song = record({ lyricSearchMisses: shape as LocalSong['lyricSearchMisses'] });
            expect(lyricSearchMissesFor(song, ask)).toBe(0);
            expect(isLyricSearchStoppedFor(song, ask)).toBe(false);
        }
        // A later build's misses with more fields are still read for what this one knows.
        expect(isLyricSearchStoppedFor(record({ lyricSearchMisses: { inputs, count: 2, since: 1 } as never }), ask)).toBe(true);
        // An earlier build's, without the sources asked or the "best lyric" switch, are not compared by them; parts of
        // another shape are read as left out.
        expect(isLyricSearchStoppedFor(record({ lyricSearchMisses: { inputs, count: 2 } }), { ...ask, sources: ['qq', 'kugou'] })).toBe(true);
        expect(isLyricSearchStoppedFor(
            record({ lyricSearchMisses: { inputs, count: 2, sources: 'qq', bestLyric: 'no', at: 'then' } as never }),
            { ...ask, sources: ['qq', 'kugou'] },
        )).toBe(true);
    });

    it('keeps them through the record\'s storage, and a record of a build that wrote none reads as not stopped', async () => {
        const misses = { inputs: 'inputs', count: 2, sources: ['qq'], bestLyric: true, at: 5 };
        await saveLocalSong(record({ lyricSearchMisses: misses }));
        expect((await getLocalSong(SONG_ID))!.lyricSearchMisses).toEqual(misses);

        await saveLocalSong(record());
        const plain = (await getLocalSong(SONG_ID))!;
        expect(plain.lyricSearchMisses).toBeUndefined();
        await expect(isLocalSongLyricSearchStopped(plain)).resolves.toBe(false);
    });
});
