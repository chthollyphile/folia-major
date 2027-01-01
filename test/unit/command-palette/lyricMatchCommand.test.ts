import { describe, expect, it, vi } from 'vitest';
import { ALL_COMMAND_PALETTE_COMMANDS } from '@/components/command-palette/commands';
import type { CommandPaletteContext } from '@/components/command-palette/types';
import { buildPlaybackCommandContext, type PlaybackCommandContextDeps } from '@/components/app/command-palette-context/buildAppOwnedCommandContext';
import { canOpenLyricMatchFor } from '@/components/app/playback/start/lyricMatchAvailability';
import type { SongResult } from '@/types';

// test/unit/command-palette/lyricMatchCommand.test.ts
// "Match lyrics for current song" opens the lyric match window the player panel's "match lyrics" buttons open, and is
// offered on the answer the window is opened on: any song but a stage one, a local song only while its library
// record is there.

const localSong = {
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
const stageSong = {
    id: 'st', name: 'Stage', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'stage', mediaId: 'st' },
} as unknown as SongResult;

const command = () => {
    const found = ALL_COMMAND_PALETTE_COMMANDS.find(item => item.id === 'playback-match-lyrics');
    if (!found) throw new Error('no command playback-match-lyrics');
    return found;
};

const contextWith = (deps: Partial<PlaybackCommandContextDeps>): CommandPaletteContext => (
    { playback: buildPlaybackCommandContext(deps as PlaybackCommandContextDeps) } as CommandPaletteContext
);

describe('which songs have a lyric match window', () => {
    const withRecord = () => true;
    const withoutRecord = () => false;

    it('has one for an online or Navidrome song, record or not', () => {
        expect(canOpenLyricMatchFor(onlineSong, withoutRecord)).toBe(true);
        expect(canOpenLyricMatchFor(navidromeSong, withoutRecord)).toBe(true);
    });

    it('has one for a local song only while its library record is there', () => {
        expect(canOpenLyricMatchFor(localSong, withRecord)).toBe(true);
        expect(canOpenLyricMatchFor(localSong, withoutRecord)).toBe(false);
    });

    it('has none for a stage song or no song', () => {
        expect(canOpenLyricMatchFor(stageSong, withRecord)).toBe(false);
        expect(canOpenLyricMatchFor(null, withRecord)).toBe(false);
    });
});

describe('the lyric match command', () => {
    it('is offered exactly when the window can be opened for the playing song', () => {
        expect(command().isAvailable?.(contextWith({ canOpenLyricMatch: true }))).toBe(true);
        expect(command().isAvailable?.(contextWith({ canOpenLyricMatch: false }))).toBe(false);
    });

    it('opens the window through the controller', async () => {
        const openLyricMatch = vi.fn(() => true);
        await expect(Promise.resolve(command().execute('', contextWith({ canOpenLyricMatch: true, openLyricMatch })))).resolves.toBe(true);
        expect(openLyricMatch).toHaveBeenCalledTimes(1);
    });
});
