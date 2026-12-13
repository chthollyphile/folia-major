import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    cancelLocalMetadataFill,
    enqueueLocalMetadataFill,
    getLocalMetadataFillProgress,
    prioritizeLocalMetadataFill,
    resetLocalMetadataFill,
    restoreAutoMatchedMetadata,
} from '../../../src/services/localMetadataFill';
import { LOCAL_METADATA_FILL_RETRY_BASE_MS } from '../../../src/services/localMetadataFillQueue';
import {
    applyAutoMatchedOnlineMetadata,
    recordLocalSongMetadataMatchState,
    restoreAutoMatchedFieldPlans,
} from '../../../src/services/localLibraryFieldPlanWrites';
import { fillLocalSongMetadataOnline, type LocalSongMetadataMatchUpdate } from '../../../src/services/localSongMetadataMatchService';
import { useLocalLibrarySettingsStore } from '../../../src/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '../../../src/utils/localSongMetadata';
import type { LocalSong } from '../../../src/types';
import type * as FieldPlanWrites from '../../../src/services/localLibraryFieldPlanWrites';

// test/unit/localLibrary/localMetadataFillRestoreRace.test.ts
// A restore against the background fill's asks that straddle it: an ask, forced or not, that read the song before the
// restore and queued it after, a run that started between two batches of "restore all", and an ask by hand that came
// while the song was being searched. And the forced asks' marks: kept for the retry of a failed run, dropped by a
// restore and a cancel. Searches are held until the test lets them answer.

vi.mock('../../../src/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));
vi.mock('../../../src/services/localSongMetadataMatchService', () => ({ fillLocalSongMetadataOnline: vi.fn() }));
vi.mock('../../../src/services/coverCache', () => ({ removeCachedCover: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: vi.fn(), notifyLocalSongsPatched: vi.fn(), notifyLocalSongMatchStored: vi.fn() }));
vi.mock('../../../src/services/localLibraryFieldPlanWrites', async (importOriginal) => {
    const real = await importOriginal<typeof FieldPlanWrites>();
    return { ...real, restoreAutoMatchedFieldPlans: vi.fn(real.restoreAutoMatchedFieldPlans) };
});

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };
// No album: a song matched with it still misses one, so an unforced ask would queue it again.
const META = { source: 'qq' as const, songId: 'mid', title: 'Online Title', artists: [{ name: 'Online Artist' }] };

const fromFileName = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/${id}.flac`,
    folderName: 'Library',
    title: 'Name Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Name Title', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

/** Searches waiting for the test: song → answer it, writing the match or the no-match with the run's signal (as the real one). */
const searches = new Map<string, (found: boolean) => Promise<void>>();

const matched = async (...ids: string[]) => {
    await assignImportedSongs(ids.map(fromFileName));
    for (const id of ids) await applyAutoMatchedOnlineMetadata(id, META, ALL_ON);
};

const idle = () => vi.waitFor(() => expect(getLocalMetadataFillProgress().active).toBe(false));

const stored = (id: string) => appDatabase.local_music.get(id);

const searched = () => vi.mocked(fillLocalSongMetadataOnline).mock.calls.map(([song]) => song.id);

describe('restore against asks of the background fill that straddle it', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
        searches.clear();
        useLocalLibrarySettingsStore.setState({ autoMatchLyrics: true, ...ALL_ON });
        vi.mocked(fillLocalSongMetadataOnline).mockImplementation((song, options) => new Promise((resolve) => {
            searches.set(song.id, async (found) => {
                searches.delete(song.id);
                if (!found) {
                    await recordLocalSongMetadataMatchState(song.id, () => ({ attemptedAt: Date.now(), result: 'no-match' }), { signal: options?.signal });
                    resolve({ songId: song.id, status: 'no-match' } as LocalSongMetadataMatchUpdate);
                    return;
                }
                const applied = await applyAutoMatchedOnlineMetadata(song.id, META, ALL_ON, Date.now(), { signal: options?.signal });
                resolve({ songId: song.id, status: applied.status === 'applied' ? 'matched' : 'skipped', changed: true } as LocalSongMetadataMatchUpdate);
            });
        }));
        await resetLocalMetadataFill();
    });

    afterEach(async () => {
        await resetLocalMetadataFill();
        // Let the searches a case left waiting settle (their runs are aborted): a run holds its song until it does.
        await Promise.all([...searches.values()].map(answer => answer(false)));
        vi.clearAllMocks();
        await appDatabase.delete();
    });

    // The ask read the song while it was still matched, then the restore let go of it: the ask leaves it out (and a run
    // of it would read the restored record and leave it).
    it('does not match a restored song again from an unforced ask that read it before the restore', async () => {
        await matched('x');

        const asked = enqueueLocalMetadataFill(['x']); // unforced, as a switch turned on asks
        const restored = restoreAutoMatchedMetadata(['x']);
        await expect(asked).resolves.toBe(0);
        await restored;
        // Its run either leaves the song or searches it; a search found here writes its match as a run would.
        await vi.waitFor(() => expect(searches.has('x') || !getLocalMetadataFillProgress().active).toBe(true));
        await searches.get('x')?.(true);
        await idle();

        expect(fillLocalSongMetadataOnline).not.toHaveBeenCalled();
        const song = await stored('x');
        expect(song?.metadataMatchState?.result).toBe('restored');
        expect(song?.onlineMetadata).toBeUndefined();
        expect(song?.title).toBe('Name Title');
    });

    // "Restore all" goes in batches; a run started after it began, on a song of a later batch, is stopped right before
    // that batch is written, so its match cannot land on the restored song.
    it('stops a run started between two batches of a restore before writing the later batch', async () => {
        await matched('early', 'late');
        const real = vi.mocked(restoreAutoMatchedFieldPlans).getMockImplementation()!;
        let openGate = () => {};
        const gate = new Promise<void>((resolve) => { openGate = resolve; });
        vi.mocked(restoreAutoMatchedFieldPlans).mockImplementationOnce(async (_songIds, fields, options) => {
            options?.beforeBatch?.(['early']);
            const first = await real(['early'], fields);
            await gate;
            options?.beforeBatch?.(['late']);
            const second = await real(['late'], fields);
            return {
                changedSongIds: [...first.changedSongIds, ...second.changedSongIds],
                coverChanges: [...first.coverChanges, ...second.coverChanges],
            };
        });

        const restoring = restoreAutoMatchedMetadata('all');
        await vi.waitFor(async () => expect((await stored('early'))?.metadataMatchState?.result).toBe('restored'));
        await expect(enqueueLocalMetadataFill(['late'])).resolves.toBe(1);
        await vi.waitFor(() => expect(searches.has('late')).toBe(true));
        const signal = vi.mocked(fillLocalSongMetadataOnline).mock.calls[0][1]?.signal;
        openGate();
        await restoring;

        expect(signal?.aborted).toBe(true);
        await searches.get('late')?.(true);
        await idle();
        const song = await stored('late');
        expect(song?.metadataMatchState?.result).toBe('restored');
        expect(song?.onlineMetadata).toBeUndefined();
    });

    // A second ask by hand while the song was being searched runs it once more after; that run is the user's too, so a
    // 'no-match' the first one stored does not stop it.
    it('searches again for an ask by hand that came while the song was being searched', async () => {
        await assignImportedSongs([fromFileName('x')]);

        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        await vi.waitFor(() => expect(searches.has('x')).toBe(true));
        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        await searches.get('x')!(false);
        await vi.waitFor(() => expect(searches.has('x')).toBe(true));
        expect((await stored('x'))?.metadataMatchState?.result).toBe('no-match');
        await searches.get('x')!(true);
        await idle();

        expect(fillLocalSongMetadataOnline).toHaveBeenCalledTimes(2);
        expect((await stored('x'))?.metadataMatchState?.result).toBe('matched');
    });
    // "Match all missing" (forced) read the song before the restore and queued it after: the restore wins all the same,
    // and the song is left. Asked again after the restore, it is searched as ever.
    it('does not match a restored song again from a forced ask that read it before the restore', async () => {
        await matched('x');

        const asked = enqueueLocalMetadataFill(['x'], { force: true });
        const restored = restoreAutoMatchedMetadata(['x']);
        await expect(asked).resolves.toBe(0);
        await restored;
        await idle();

        expect(fillLocalSongMetadataOnline).not.toHaveBeenCalled();
        expect(await stored('x')).toMatchObject({ metadataMatchState: { result: 'restored' }, title: 'Name Title' });
        expect((await stored('x'))?.onlineMetadata).toBeUndefined();

        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        await vi.waitFor(() => expect(searches.has('x')).toBe(true));
    });

    // A forced run of a song that found nothing before fails without storing it: the queue's retry is the same ask, so
    // the stored 'no-match' does not stop it.
    it('retries a forced run that failed without storing, though the song had found nothing before', async () => {
        await assignImportedSongs([fromFileName('x')]);
        await recordLocalSongMetadataMatchState('x', () => ({ attemptedAt: 1, result: 'no-match' }));
        const realSetTimeout = globalThis.setTimeout;
        const retryAtOnce = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number) => (
            realSetTimeout(callback, delay === LOCAL_METADATA_FILL_RETRY_BASE_MS ? 0 : delay)
        )) as typeof setTimeout);
        vi.mocked(fillLocalSongMetadataOnline).mockImplementationOnce(async song => (
            { songId: song.id, status: 'failed', failureRecorded: false } as LocalSongMetadataMatchUpdate
        ));

        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        await vi.waitFor(() => expect(searches.has('x')).toBe(true));

        retryAtOnce.mockRestore();
        expect(searched()).toEqual(['x', 'x']);
        expect((await stored('x'))?.metadataMatchState?.result).toBe('no-match');
    });

    // A second ask by hand came while the song was being searched; then it was restored. The mark that ask left goes
    // with the restore: a play that read the song before it, and put it first after, does not search it.
    it('drops the mark of an ask by hand with the restore that came after it', async () => {
        await matched('x');
        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        await vi.waitFor(() => expect(searches.has('x')).toBe(true));
        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);

        const prioritized = prioritizeLocalMetadataFill(['x']);
        await restoreAutoMatchedMetadata(['x']);
        await expect(prioritized).resolves.toBe(1);
        await searches.get('x')!(true); // the first run, stopped by the restore: writes nothing
        await idle();

        expect(searched()).toEqual(['x']);
        expect((await stored('x'))?.metadataMatchState?.result).toBe('restored');
    });

    // The same with a cancel: the mark of the ask that waited goes too. Here the song found nothing meanwhile (a folder
    // batch, say), and an ask without force read it just before: the latest record says to leave it.
    it('drops the mark of an ask by hand with a cancel', async () => {
        await assignImportedSongs([fromFileName('x')]);
        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        await vi.waitFor(() => expect(searches.has('x')).toBe(true));
        await expect(enqueueLocalMetadataFill(['x'], { force: true })).resolves.toBe(1);
        cancelLocalMetadataFill();

        const asked = enqueueLocalMetadataFill(['x']);
        const foundNothing = recordLocalSongMetadataMatchState('x', () => ({ attemptedAt: Date.now(), result: 'no-match' }));
        await expect(asked).resolves.toBe(1);
        await foundNothing;
        await searches.get('x')!(true); // the first run, cancelled: writes nothing
        await idle();

        expect(searched()).toEqual(['x']);
        expect((await stored('x'))?.metadataMatchState?.result).toBe('no-match');
    });
});
