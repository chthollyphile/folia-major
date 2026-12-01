// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { UnifiedSong } from '@/types';
import { exitLikedRadio, finishEmptyRadioReturn, landLikedRadio, prepareLikedRadioPlay, radioPlaysSequentially, startLikedRadio, useLikedRadio, watchLikedRadio } from '@/components/app/playback/likedRadio';

// Exercise cancellations that can happen between the recommendation request and an actual track landing.
const songs = [1, 2, 3].map((id): UnifiedSong => ({
    id, name: String(id), artists: [], album: { id: 1, name: 'Album' },
    sourceRef: { kind: 'online', providerId: 'music', mediaId: String(id) }, durationMs: 1000,
}));
const getBatch = vi.hoisted(() => vi.fn<() => Promise<UnifiedSong[]>>());
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        getLikedRadioName: () => ({ labelKey: '', labelFallback: 'Liked radio' }),
        getCollectionTracks: () => Promise.resolve({ items: [songs[0]] }),
        getLikedRadioSongs: getBatch,
    },
}));
vi.mock('@/services/onlineMusic/songAvailability', () => ({ isSongUnavailable: () => false }));
vi.mock('@/components/app/playback/persistPlaybackCache', () => ({
    persistPlaybackCache: vi.fn(async () => {}), forgetPlaybackCache: vi.fn(async () => {}),
}));

const playback = usePlaybackStore.getState;
let stop: () => void;
beforeEach(() => {
    useOnlineProviderAccountStore.setState({ activeProviderId: 'music', accounts: {} });
    useOnlineProviderAccountStore.getState().updateAccount('music', {
        status: 'authenticated', user: { id: 'user', nickname: 'Listener' },
        collections: [{ id: 1, type: 'playlist', providerId: 'music', name: 'Likes', isLiked: true }],
    });
    usePlaybackStore.setState({ activePlaybackContext: 'main', playQueue: [songs[2]], currentSong: songs[2] });
    getBatch.mockReset().mockResolvedValue([songs[1]]);
    stop = watchLikedRadio();
});
afterEach(() => stop());

function delayNextBatch() {
    let release!: (songs: UnifiedSong[]) => void;
    getBatch.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    return () => release([songs[1]]);
}

const start = () => startLikedRadio((song, queue) => {
    playback().setCurrentSong(song);
    playback().setPlayQueue(queue);
    landLikedRadio(queue);
});

it('drops a pending start after the listener clears their queue', async () => {
    const release = delayNextBatch();
    const starting = start();
    await vi.waitFor(() => expect(getBatch).toHaveBeenCalled());
    playback().setPlayQueue([]);
    release();
    expect(await starting).toBe(false);
    expect(playback().playQueue).toEqual([]);
});

it.each([0, 2])('resumes the same station without playing again, including when the original cursor was the seed (%i)', async index => {
    usePlaybackStore.setState({ playQueue: [songs[index]], currentSong: songs[index] });
    expect(await start()).toBe(true);
    const queue = playback().playQueue;
    exitLikedRadio();
    const play = vi.fn();
    expect(await startLikedRadio(play)).toBe(true);
    expect(play).not.toHaveBeenCalled();
    expect(getBatch).toHaveBeenCalledTimes(1);
    expect(playback().playQueue).toEqual(queue);
    exitLikedRadio();
    expect(prepareLikedRadioPlay(songs[index], playback().playQueue, false)).toEqual(
        index === 0 ? playback().playQueue : [songs[index]],
    );
    if (index !== 0) {
        playback().setCurrentSong(songs[index]);
        expect(useLikedRadio.getState().session).toBeNull();
    }
});

it('ends once when the seed was already playing outside an empty queue', async () => {
    usePlaybackStore.setState({ playQueue: [], currentSong: songs[0] });
    expect(await start()).toBe(true);
    exitLikedRadio();
    expect(radioPlaysSequentially(useLikedRadio.getState())).toBe(true);
    finishEmptyRadioReturn();
    expect(playback().playQueue).toEqual([]);
    expect(useLikedRadio.getState().session).toBeNull();
});
