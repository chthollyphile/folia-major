import { describe, expect, it, vi } from 'vitest';
import {
    createMediaSessionPositionState,
    getSupportedMediaSessionArtworkUrl,
    isMediaSessionSourceReady,
    publishMediaSessionTrack,
    resolveMediaSessionDuration,
    toMediaSessionDurationSec,
} from '@/utils/mediaSessionSync';

// test/unit/utils/mediaSessionSync.test.ts

describe('mediaSessionSync', () => {
    it('converts positive finite metadata durations from milliseconds to seconds', () => {
        expect(toMediaSessionDurationSec(235_659)).toBe(235.659);
        expect(toMediaSessionDurationSec(0)).toBeUndefined();
        expect(toMediaSessionDurationSec(-1000)).toBeUndefined();
        expect(toMediaSessionDurationSec(Number.NaN)).toBeUndefined();
        expect(toMediaSessionDurationSec(Number.POSITIVE_INFINITY)).toBeUndefined();
        expect(toMediaSessionDurationSec(undefined)).toBeUndefined();
        expect(toMediaSessionDurationSec(null)).toBeUndefined();
    });

    it('prefers finite positive media duration and falls back to metadata only when invalid', () => {
        // Preview clip whose actual duration (30s) is shorter than full-track metadata (240s).
        expect(resolveMediaSessionDuration(30, 240)).toBe(30);
        expect(resolveMediaSessionDuration(Number.POSITIVE_INFINITY, 240)).toBe(240);
        expect(resolveMediaSessionDuration(Number.NaN, 240)).toBe(240);
        expect(resolveMediaSessionDuration(0, 240)).toBe(240);
        expect(resolveMediaSessionDuration(-5, 240)).toBe(240);
        expect(resolveMediaSessionDuration(Number.POSITIVE_INFINITY)).toBeNull();
        expect(resolveMediaSessionDuration(Number.NaN, 0)).toBeNull();
        expect(resolveMediaSessionDuration(0, Number.POSITIVE_INFINITY)).toBeNull();
    });

    it('ignores metadata events from an old or incomplete audio source', () => {
        expect(isMediaSessionSourceReady({
            currentSrc: 'https://music.example/old.mp3',
            readyState: 4,
            duration: 180,
        }, '/new.mp3', 'https://music.example/')).toBe(false);

        expect(isMediaSessionSourceReady({
            currentSrc: 'https://music.example/new.mp3',
            readyState: 0,
            duration: Number.NaN,
        }, '/new.mp3', 'https://music.example/')).toBe(false);
    });

    it('keeps source and readyState checks strict even when fallback duration is provided', () => {
        expect(isMediaSessionSourceReady({
            currentSrc: 'https://music.example/old.mp3',
            readyState: 4,
            duration: Number.POSITIVE_INFINITY,
        }, '/new.mp3', 'https://music.example/', 210)).toBe(false);

        expect(isMediaSessionSourceReady({
            currentSrc: 'https://music.example/new.mp3',
            readyState: 0,
            duration: Number.POSITIVE_INFINITY,
        }, '/new.mp3', 'https://music.example/', 210)).toBe(false);

        expect(isMediaSessionSourceReady({
            currentSrc: '',
            readyState: 1,
            duration: Number.POSITIVE_INFINITY,
        }, '/new.mp3', 'https://music.example/', 210)).toBe(false);
    });

    it('accepts the target source after its timeline becomes available', () => {
        expect(isMediaSessionSourceReady({
            currentSrc: 'https://music.example/new.mp3',
            readyState: 1,
            duration: 235.659,
        }, '/new.mp3', 'https://music.example/')).toBe(true);
    });

    it('accepts streaming sources with unusable media duration only when metadata fallback is valid', () => {
        for (const duration of [Number.POSITIVE_INFINITY, Number.NaN, 0]) {
            expect(isMediaSessionSourceReady({
                currentSrc: 'https://music.example/stream.mp3',
                readyState: 1,
                duration,
            }, '/stream.mp3', 'https://music.example/', 215.5)).toBe(true);

            expect(isMediaSessionSourceReady({
                currentSrc: 'https://music.example/stream.mp3',
                readyState: 1,
                duration,
            }, '/stream.mp3', 'https://music.example/')).toBe(false);
        }
    });

    it('clamps position into the Media Session timeline', () => {
        expect(createMediaSessionPositionState({
            currentTime: 240,
            duration: 235.659,
            playbackRate: 0,
        })).toEqual({
            duration: 235.659,
            playbackRate: 1,
            position: 235.659,
        });
    });

    it('uses fallback duration when media duration is invalid and clamps out-of-range positions', () => {
        expect(createMediaSessionPositionState({
            currentTime: 42.5,
            duration: Number.POSITIVE_INFINITY,
            playbackRate: 1,
        }, 210)).toEqual({
            duration: 210,
            playbackRate: 1,
            position: 42.5,
        });

        expect(createMediaSessionPositionState({
            currentTime: 250,
            duration: Number.NaN,
            playbackRate: 1.25,
        }, 210)).toEqual({
            duration: 210,
            playbackRate: 1.25,
            position: 210,
        });

        expect(createMediaSessionPositionState({
            currentTime: -3,
            duration: 0,
            playbackRate: 1,
        }, 210)).toEqual({
            duration: 210,
            playbackRate: 1,
            position: 0,
        });

        expect(createMediaSessionPositionState({
            currentTime: 10,
            duration: 30,
            playbackRate: 1,
        }, 210)).toEqual({
            duration: 30,
            playbackRate: 1,
            position: 10,
        });

        expect(createMediaSessionPositionState({
            currentTime: 10,
            duration: Number.POSITIVE_INFINITY,
            playbackRate: 1,
        })).toBeNull();
    });

    it('accepts MediaImage protocols and rejects Electron custom cover URLs', () => {
        expect(getSupportedMediaSessionArtworkUrl('blob:http://localhost/cover-id')).toBe('blob:http://localhost/cover-id');
        expect(getSupportedMediaSessionArtworkUrl('/cover.png', 'https://music.example/player'))
            .toBe('https://music.example/cover.png');
        expect(getSupportedMediaSessionArtworkUrl('folia-cover://asset/sha256%3Aabc')).toBe('');
    });

    it('publishes a valid position before replacing metadata', () => {
        const calls: string[] = [];
        const mediaSession = {
            setPositionState: vi.fn(() => calls.push('position')),
            set metadata(_value: MediaMetadata | null) {
                calls.push('metadata');
            },
        } as unknown as MediaSession;

        const published = publishMediaSessionTrack(
            mediaSession,
            { currentTime: 0.011, duration: 220.187, playbackRate: 1 },
            {
                title: 'new track',
                artist: 'artist',
                album: 'album',
                artworkUrl: 'https://music.example/cover.png',
            },
            init => init as unknown as MediaMetadata
        );

        expect(published).toBe(true);
        expect(calls).toEqual(['position', 'metadata']);
        expect(mediaSession.setPositionState).toHaveBeenCalledWith({
            duration: 220.187,
            playbackRate: 1,
            position: 0.011,
        });
    });

    it('publishes with fallback duration when media duration is Infinity and skips when neither is usable', () => {
        const calls: string[] = [];
        const mediaSession = {
            setPositionState: vi.fn(() => calls.push('position')),
            set metadata(_value: MediaMetadata | null) {
                calls.push('metadata');
            },
        } as unknown as MediaSession;

        const published = publishMediaSessionTrack(
            mediaSession,
            { currentTime: 300, duration: Number.POSITIVE_INFINITY, playbackRate: 1 },
            {
                title: 'stream track',
                artist: 'artist',
                album: 'album',
                artworkUrl: 'https://music.example/cover.png',
                fallbackDurationSec: 210,
            },
            init => init as unknown as MediaMetadata
        );

        expect(published).toBe(true);
        expect(calls).toEqual(['position', 'metadata']);
        expect(mediaSession.setPositionState).toHaveBeenCalledWith({
            duration: 210,
            playbackRate: 1,
            position: 210,
        });

        calls.length = 0;
        const skipped = publishMediaSessionTrack(
            mediaSession,
            { currentTime: 10, duration: Number.POSITIVE_INFINITY, playbackRate: 1 },
            {
                title: 'unknown length',
                artist: 'artist',
                album: 'album',
                artworkUrl: '',
            },
            init => init as unknown as MediaMetadata
        );

        expect(skipped).toBe(false);
        expect(calls).toEqual([]);
    });

    it('omits unsupported artwork protocols when metadata is published', () => {
        let metadata: MediaMetadataInit | undefined;
        const mediaSession = {
            setPositionState: vi.fn(),
            set metadata(_value: MediaMetadata | null) { },
        } as unknown as MediaSession;

        publishMediaSessionTrack(
            mediaSession,
            { currentTime: 10, duration: 200, playbackRate: 1 },
            {
                title: 'local track',
                artist: 'artist',
                album: 'album',
                artworkUrl: 'folia-cover://asset/sha256%3Aabc',
            },
            init => {
                metadata = init;
                return init as unknown as MediaMetadata;
            }
        );

        expect(metadata?.artwork).toEqual([]);
    });
});
