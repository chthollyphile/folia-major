// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RestoreFileMetadataButton } from '@/components/app/local-song-edit/RestoreFileMetadataButton';
import { useLocalSongRestorableStore, watchCurrentLocalSongRestorable } from '@/components/app/local-song-edit/localSongEdit';
import { getLocalSong } from '@/services/db';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '@/services/localMusicEvents';
import { setCurrentSong } from '@/stores/usePlaybackStore';
import type { LocalSong, SongResult } from '@/types';
import { isLocalSongRestorableToFile, type LocalSongPlannedField } from '@/utils/localSongFieldPlan';
import type * as LocalSongFieldPlan from '@/utils/localSongFieldPlan';

// test/unit/localSongEdit/restoreFileMetadataButton.test.ts
// The file tab's restore button reads the answer kept for the playing song: out of reach after a song change until
// that song's own answer is read, and read again when the library or this song's record says it changed.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/services/db', () => ({ getLocalSong: vi.fn() }));
vi.mock('@/services/localLibraryEntityRepository', () => ({ getLocalLibraryAssignment: vi.fn(async () => undefined) }));
vi.mock('@/services/localMetadataFill', () => ({ restoreAutoMatchedMetadata: vi.fn(async () => []) }));
vi.mock('@/utils/localSongFieldPlan', async (importOriginal) => ({
    ...await importOriginal<typeof LocalSongFieldPlan>(),
    isLocalSongRestorableToFile: vi.fn(),
}));

const playing = (songId: string): SongResult => ({
    id: songId, name: songId, artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId }, sourceRef: { kind: 'local', mediaId: songId },
} as SongResult);

/** Restorable fields per song id, as the (mocked) plan answers them. */
const restorable = new Map<string, LocalSongPlannedField[]>();
/** Songs whose record read is held until released. */
const held = new Map<string, () => void>();
const hold = (songId: string) => {
    vi.mocked(getLocalSong).mockImplementationOnce(() => new Promise((resolve) => {
        held.set(songId, () => resolve({ id: songId } as LocalSong));
    }));
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let stopWatching: (() => void) | null = null;

const render = (songId: string) => {
    if (!host) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    }
    act(() => root!.render(React.createElement(RestoreFileMetadataButton, { songId })));
};
const button = () => host!.querySelector('button')!;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

beforeEach(() => {
    restorable.clear();
    held.clear();
    vi.mocked(getLocalSong).mockReset();
    vi.mocked(getLocalSong).mockImplementation(async songId => ({ id: songId } as LocalSong));
    vi.mocked(isLocalSongRestorableToFile).mockImplementation(song => (restorable.get(song.id) ?? []).length > 0);
    useLocalSongRestorableStore.setState({ songId: null, canRestore: null });
    setCurrentSong(null);
});

afterEach(() => {
    stopWatching?.();
    stopWatching = null;
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('restore button', () => {
    it('stays out of reach after a song change until the new song\'s answer is read', async () => {
        restorable.set('a', ['title']);
        restorable.set('b', ['cover']);
        setCurrentSong(playing('a'));
        stopWatching = watchCurrentLocalSongRestorable();
        render('a');
        await settle();
        expect(button().disabled).toBe(false);

        hold('b');
        await act(async () => { setCurrentSong(playing('b')); });
        render('b');
        await settle();
        expect(button().disabled).toBe(true);

        await act(async () => { held.get('b')!(); });
        await settle();
        expect(button().disabled).toBe(false);
    });

    it('reads the answer again when the library or this song changed, not for another song', async () => {
        restorable.set('a', ['title']);
        setCurrentSong(playing('a'));
        stopWatching = watchCurrentLocalSongRestorable();
        render('a');
        await settle();
        expect(button().disabled).toBe(false);

        restorable.set('a', []);
        vi.mocked(getLocalSong).mockClear();
        await act(async () => { notifyLocalSongsPatched(['other']); });
        await settle();
        expect(getLocalSong).not.toHaveBeenCalled();
        expect(button().disabled).toBe(false);

        await act(async () => { notifyLocalSongsPatched(['a']); });
        await settle();
        expect(button().disabled).toBe(true);

        restorable.set('a', ['cover']);
        await act(async () => { notifyLocalMusicUpdated(); });
        await settle();
        expect(button().disabled).toBe(false);
    });

    it('lets only the latest of two overlapping reads for the song answer', async () => {
        setCurrentSong(playing('a'));
        hold('a');
        stopWatching = watchCurrentLocalSongRestorable();
        render('a');
        restorable.set('a', ['title']);
        await act(async () => { notifyLocalMusicUpdated(); });
        await settle();
        expect(button().disabled).toBe(false);

        // The first read comes back last, with what was true before: it is not the answer any more.
        restorable.set('a', []);
        await act(async () => { held.get('a')!(); });
        await settle();
        expect(useLocalSongRestorableStore.getState()).toEqual({ songId: 'a', canRestore: true });
    });
});
