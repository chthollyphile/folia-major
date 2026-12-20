import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { clearPrefetchRuntime, prefetchNearbySongs } from '@/services/prefetchService';
import { lyricPrematchView, setNavidromeLyricPrematcher, startLyricPrematch } from '@/services/lyricPrematch';
import {
    mayLocalMetadataFillChangeLyricMatch,
    prioritizeLocalMetadataFill,
    unprioritizeLocalMetadataFill,
} from '@/services/localMetadataFill';
import { prematchLocalSongLyrics } from '@/services/localLyricsMatch';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '@/stores/useAutomixSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type * as ProfileService from '@/services/automix/profileService';

// test/unit/prefetchLibraryPrepare.test.ts
// What the prefetch of the songs around does for library songs: the next two local songs go to the front of the
// metadata fill (never the one playing) and the song now playing leaves its front; the next song's lyrics are matched
// ahead of time (local or Navidrome; never the one playing; a local one not while the fill may still change its title,
// artists or album), and a match made for a song no longer next is let go.

vi.mock('@/services/automix/profileService', async importOriginal => ({
    ...(await importOriginal<typeof ProfileService>()),
    ensureTrackProfile: vi.fn(async () => { }),
    setAnalysisScope: vi.fn(),
}));
/** Songs whose title, artists or album the fill may still change. */
const fill = vi.hoisted(() => ({ due: new Set<string>() }));
vi.mock('@/services/localMetadataFill', () => ({
    prioritizeLocalMetadataFill: vi.fn(async () => 0),
    unprioritizeLocalMetadataFill: vi.fn(),
    mayLocalMetadataFillChangeLyricMatch: vi.fn(async (songId: string) => fill.due.has(songId)),
}));
vi.mock('@/services/localLyricsMatch', () => ({ prematchLocalSongLyrics: vi.fn(async () => { }) }));

const local = (id: string): SongResult => ({
    id,
    name: id,
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 1000,
    isLocal: true,
    localRef: { songId: id },
    sourceRef: { kind: 'local', mediaId: id },
} as unknown as SongResult);

const navidrome = (id: string): SongResult => ({
    id,
    name: id,
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 1000,
    isNavidrome: true,
    navidromeData: { id },
    sourceRef: { kind: 'navidrome', mediaId: id },
} as unknown as SongResult);

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const prioritized = () => vi.mocked(prioritizeLocalMetadataFill).mock.calls.map(([songIds]) => [...songIds]);
const prematched = () => vi.mocked(prematchLocalSongLyrics).mock.calls.map(([songId]) => songId);

describe('prefetching around library songs', () => {
    const navidromePrematch = vi.fn();
    let unregister: () => void = () => { };

    beforeEach(() => {
        vi.clearAllMocks();
        fill.due.clear();
        vi.spyOn(console, 'log').mockImplementation(() => { });
        vi.stubGlobal('window', globalThis);
        vi.stubGlobal('requestIdleCallback', (run: () => void) => { run(); return 0; });
        useAudioSettingsStore.setState({ loopMode: 'off' });
        usePlaybackStore.setState({ isFmMode: false, currentSong: null });
        useAutomixSettingsStore.setState({ automixEnabled: false });
        unregister = setNavidromeLyricPrematcher(navidromePrematch);
    });

    afterEach(() => {
        unregister();
        clearPrefetchRuntime();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const prefetch = async (current: SongResult, queue: SongResult[]) => {
        usePlaybackStore.setState({ currentSong: current });
        await prefetchNearbySongs(current, queue, 'high');
        await flush();
    };

    it('puts the next two local songs at the front of the metadata fill, the next first, and not the one before', async () => {
        const queue = [local('prev'), local('a'), local('b'), local('c'), local('d')];
        await prefetch(queue[1], queue);

        expect(prioritized()).toEqual([['b', 'c']]);
        const { isPlaying } = vi.mocked(prioritizeLocalMetadataFill).mock.calls[0][1]!;
        expect(isPlaying!('a')).toBe(true);
        expect(isPlaying!('b')).toBe(false);
    });

    it('leaves Navidrome songs and the song playing out of the metadata fill', async () => {
        // In repeat-all on a one-song queue the next song is the one playing.
        useAudioSettingsStore.setState({ loopMode: 'all' });
        await prefetch(local('only'), [local('only')]);
        const queue = [local('a'), navidrome('n1'), navidrome('n2')];
        await prefetch(queue[0], queue);

        expect(prioritized().flat()).toEqual([]);
    });

    it('matches the next song\'s lyrics ahead of time, local or Navidrome, and no other song\'s', async () => {
        const queue = [local('a'), local('b'), local('c')];
        await prefetch(queue[0], queue);
        expect(prematched()).toEqual(['b']);

        const mixed = [local('a'), navidrome('n1'), local('c')];
        await prefetch(mixed[0], mixed);
        expect(navidromePrematch.mock.calls.map(([song]) => song.id)).toEqual(['n1']);
        expect(prematched()).toEqual(['b']);
    });

    it('never matches the song playing ahead of time', async () => {
        useAudioSettingsStore.setState({ loopMode: 'all' });
        await prefetch(local('only'), [local('only')]);
        expect(prematched()).toEqual([]);
    });

    it('lets go of a match made for a song that is no longer next, and keeps the one for the song now playing', async () => {
        startLyricPrematch('local:b', 'fp', async () => 'b');
        startLyricPrematch('local:skipped', 'fp', async () => 'skipped');
        await flush();

        // The listener skipped to b: its match stays for its play to take; the one for the song skipped over goes.
        const queue = [local('a'), local('b'), local('c')];
        await prefetch(queue[1], queue);

        expect(lyricPrematchView().map(entry => entry.songKey)).toEqual(['local:b']);
    });

    it('does not match the next song ahead of time when the listener already moved on to it', async () => {
        const queue = [local('a'), local('b'), local('c')];
        // The pass for a runs after the player already shows b.
        usePlaybackStore.setState({ currentSong: queue[1] });
        await prefetchNearbySongs(queue[0], queue, 'high');
        await flush();
        expect(prematched()).toEqual([]);

        const mixed = [local('a'), navidrome('n1')];
        usePlaybackStore.setState({ currentSong: mixed[1] });
        await prefetchNearbySongs(mixed[0], mixed, 'high');
        await flush();
        expect(navidromePrematch).not.toHaveBeenCalled();
    });

    it('takes the song now playing out of the front of the metadata fill', async () => {
        const queue = [local('a'), local('b'), local('c')];
        await prefetch(queue[1], queue);
        expect(vi.mocked(unprioritizeLocalMetadataFill).mock.calls).toEqual([[['b']]]);
    });

    it('leaves the next local song\'s lyrics to its play while the metadata fill may still change its tags, asked once it is placed', async () => {
        let placed!: () => void;
        vi.mocked(prioritizeLocalMetadataFill).mockImplementationOnce(() => new Promise((resolve) => {
            placed = () => { fill.due.add('b'); resolve(1); };
        }));
        const queue = [local('a'), local('b'), local('c')];
        await prefetch(queue[0], queue);
        // Not asked before the fill said whether it takes the song.
        expect(mayLocalMetadataFillChangeLyricMatch).not.toHaveBeenCalled();
        placed();
        await flush();

        expect(mayLocalMetadataFillChangeLyricMatch).toHaveBeenCalledWith('b');
        expect(prematched()).toEqual([]);

        // Once filled, the next pass matches it.
        fill.due.clear();
        await prefetch(queue[0], queue);
        expect(prematched()).toEqual(['b']);
    });

    it('matches the next local song ahead of time when the fill has only its cover to do', async () => {
        // mayLocalMetadataFillChangeLyricMatch says no for a song missing only its cover (localMetadataFillPriority.test.ts).
        const queue = [local('a'), local('b')];
        await prefetch(queue[0], queue);
        expect(mayLocalMetadataFillChangeLyricMatch).toHaveBeenCalledWith('b');
        expect(prematched()).toEqual(['b']);
    });

    it('asks again whether the next song is playing once the fill has placed the songs', async () => {
        let placed!: () => void;
        vi.mocked(prioritizeLocalMetadataFill).mockImplementationOnce(() => new Promise((resolve) => { placed = () => resolve(1); }));
        const queue = [local('a'), local('b'), local('c')];
        await prefetch(queue[0], queue);
        // The listener moves on to b while the fill reads the records.
        usePlaybackStore.setState({ currentSong: queue[1] });
        placed();
        await flush();
        expect(prematched()).toEqual([]);
    });

    it('takes the local song playing out of the front of the fill even when no next song is local', async () => {
        const queue = [local('a'), navidrome('n1'), navidrome('n2')];
        await prefetch(queue[0], queue);
        expect(vi.mocked(unprioritizeLocalMetadataFill).mock.calls).toEqual([[['a']]]);
        // The front is emptied of songs no longer next.
        expect(prioritized()).toEqual([[]]);
    });

    it('tells the fill when the pass that asked it was superseded, so an older list read last is dropped', async () => {
        const first = [local('a'), local('b')];
        await prefetch(first[0], first);
        const { signal } = vi.mocked(prioritizeLocalMetadataFill).mock.calls[0][1]!;
        expect(signal?.aborted).toBe(false);

        const second = [local('b'), local('c')];
        await prefetch(second[0], second);

        expect(signal?.aborted).toBe(true);
        expect(vi.mocked(prioritizeLocalMetadataFill).mock.calls[1][1]!.signal?.aborted).toBe(false);
    });
});
