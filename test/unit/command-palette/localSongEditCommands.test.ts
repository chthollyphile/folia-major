import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_COMMAND_PALETTE_COMMANDS } from '@/components/command-palette/commands';
import type { CommandPaletteContext } from '@/components/command-palette/types';
import { buildPlaybackCommandContext, type PlaybackCommandContextDeps } from '@/components/app/command-palette-context/buildAppOwnedCommandContext';
import {
    closeLocalSongEditor,
    getEditableLocalSongId,
    useLocalSongEditStore,
    useLocalSongRestorableStore,
} from '@/components/app/local-song-edit/localSongEdit';
import { setCurrentSong } from '@/stores/usePlaybackStore';
import type { SongResult } from '@/types';

// test/unit/command-palette/localSongEditCommands.test.ts
// "Match metadata for current song" is there exactly when the playing song is a local one: the same question
// (getEditableLocalSongId) the player panel's pencils ask. "Restore current song to file metadata" also needs the
// answer the file tab's button reads: that the playing song has something to restore.

const localSong: SongResult = {
    id: 'a', name: 'Local', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId: 'a' }, sourceRef: { kind: 'local', mediaId: 'a' },
} as SongResult;
const onlineSong: SongResult = {
    id: 'o', name: 'Online', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'o' },
};
const navidromeSong = {
    id: 'n', name: 'Navidrome', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isNavidrome: true, navidromeData: { id: 'n', isNavidrome: true },
} as unknown as SongResult;

const command = (id: string) => {
    const found = ALL_COMMAND_PALETTE_COMMANDS.find(item => item.id === id);
    if (!found) throw new Error(`no command ${id}`);
    return found;
};

const contextFor = (song: SongResult | null): CommandPaletteContext => {
    setCurrentSong(song);
    const playback = buildPlaybackCommandContext({} as PlaybackCommandContextDeps);
    return { playback } as CommandPaletteContext;
};

beforeEach(() => {
    closeLocalSongEditor();
    useLocalSongRestorableStore.setState({ songId: null, canRestore: null });
    setCurrentSong(null);
});

describe('local song edit commands', () => {
    it('asks one question for every entry: a local song has its id, any other song none', () => {
        expect(getEditableLocalSongId(localSong)).toBe('a');
        expect(getEditableLocalSongId(onlineSong)).toBeNull();
        expect(getEditableLocalSongId(navidromeSong)).toBeNull();
        expect(getEditableLocalSongId(null)).toBeNull();
    });

    it('offers editing only for a local song', () => {
        const edit = command('playback-edit-local-song-info');
        expect(edit.isAvailable?.(contextFor(localSong))).toBe(true);
        expect(edit.isAvailable?.(contextFor(onlineSong))).toBe(false);
        expect(edit.isAvailable?.(contextFor(navidromeSong))).toBe(false);
        expect(edit.isAvailable?.(contextFor(null))).toBe(false);
    });

    it('offers the restore only while the playing local song has something to restore, as the file tab\'s button', () => {
        const restore = command('playback-restore-file-metadata');
        const context = contextFor(localSong);
        // Not known yet (the song just started): not offered until the answer is in.
        expect(restore.isAvailable?.(context)).toBe(false);

        // Read when asked, not when the context was built: the answer comes after the song changed.
        useLocalSongRestorableStore.setState({ songId: 'a', canRestore: true });
        expect(restore.isAvailable?.(context)).toBe(true);
        useLocalSongRestorableStore.setState({ songId: 'a', canRestore: false });
        expect(restore.isAvailable?.(context)).toBe(false);
        // The answer for another song is not this one's.
        useLocalSongRestorableStore.setState({ songId: 'b', canRestore: true });
        expect(restore.isAvailable?.(context)).toBe(false);

        useLocalSongRestorableStore.setState({ songId: 'o', canRestore: true });
        expect(restore.isAvailable?.(contextFor(onlineSong))).toBe(false);
        expect(restore.isAvailable?.(contextFor(null))).toBe(false);
    });

    it('opens the match window for the playing local song', async () => {
        const context = contextFor(localSong);
        await expect(Promise.resolve(command('playback-edit-local-song-info').execute('', context))).resolves.toBe(true);
        expect(useLocalSongEditStore.getState().songId).toBe('a');
    });

    it('runs the restore of the context', async () => {
        const restore = vi.fn(async () => true);
        const context = { playback: { restoreCurrentLocalSongToFileMetadata: restore } } as unknown as CommandPaletteContext;
        await command('playback-restore-file-metadata').execute('', context);
        expect(restore).toHaveBeenCalledTimes(1);
    });

    it('has no execute shortcut for the restore: it changes the library', () => {
        expect(command('playback-restore-file-metadata').executeShortcut).toBeUndefined();
    });
});
