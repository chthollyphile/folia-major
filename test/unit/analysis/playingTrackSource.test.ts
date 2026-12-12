import { beforeEach, describe, expect, it } from 'vitest';
import type { SongResult } from '@/types';
import { playingSourceOf, resetPlayingSourceForTests } from '@/services/analysis/playingTrackSource';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

// test/unit/analysis/playingTrackSource.test.ts
// The player's address is handed to a song only when it was set while that song was current, and
// never once the song changed under it: cancelling an automix blend sets the outgoing song's address
// back before showing the outgoing song, and the incoming one must not be handed it in between.

const makeSong = (id: string, extra: Partial<SongResult> = {}) => ({ id, sourceRef: { kind: 'online', providerId: 'kugou', mediaId: id }, ...extra }) as unknown as SongResult;
const a = makeSong('a');
const b = makeSong('b');
const { setCurrentSong, setAudioSrc } = usePlaybackStore.getState();

describe('playingSourceOf', () => {
    beforeEach(() => {
        setCurrentSong(null);
        setAudioSrc(null);
        resetPlayingSourceForTests();
    });

    it('pairs an address set while its song is current', () => {
        setCurrentSong(a);
        setAudioSrc(null);
        setAudioSrc('https://cdn.example/a.mp3');
        expect(playingSourceOf(a)).toBe('https://cdn.example/a.mp3');
        expect(playingSourceOf(b)).toBeNull();
    });

    it('keeps the pair when the same song is shown again with more filled in', () => {
        setCurrentSong(a);
        setAudioSrc('https://cdn.example/a.mp3');
        setCurrentSong(makeSong('a', { replayGain: { trackGain: -3 } } as Partial<SongResult>));
        expect(playingSourceOf(a)).toBe('https://cdn.example/a.mp3');
    });

    it('drops the pair when another song is shown and the address stays', () => {
        setCurrentSong(a);
        setAudioSrc('https://cdn.example/a.mp3');
        setCurrentSong(b);
        expect(playingSourceOf(a)).toBeNull();
        expect(playingSourceOf(b)).toBeNull();
    });

    it('hands neither song the address set back before the song it belongs to is shown', () => {
        // The blend's incoming song is current; the outgoing song's address comes back first.
        setCurrentSong(b);
        setAudioSrc('https://cdn.example/b.mp3');
        setAudioSrc('https://cdn.example/a.mp3');
        setCurrentSong(a);
        expect(playingSourceOf(a)).toBeNull();
        expect(playingSourceOf(b)).toBeNull();
    });

    it('follows a fresh address for the same song (a recovered or refreshed URL)', () => {
        setCurrentSong(a);
        setAudioSrc('https://cdn.example/a-old.mp3');
        setAudioSrc('https://cdn.example/a-new.mp3');
        expect(playingSourceOf(a)).toBe('https://cdn.example/a-new.mp3');
    });

    it('trusts nothing it did not see set', () => {
        setCurrentSong(a);
        setAudioSrc('https://cdn.example/a.mp3');
        resetPlayingSourceForTests();
        expect(playingSourceOf(a)).toBeNull();
    });

    it('has nothing once the address is cleared', () => {
        setCurrentSong(a);
        setAudioSrc('https://cdn.example/a.mp3');
        setAudioSrc(null);
        expect(playingSourceOf(a)).toBeNull();
    });
});
