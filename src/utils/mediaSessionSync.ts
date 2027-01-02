// src/utils/mediaSessionSync.ts

export type MediaSessionTrackMetadata = {
    title: string;
    artist: string;
    album: string;
    artworkUrl: string;
    fallbackDurationSec?: number;
};

type MediaSessionMetadataFactory = (init: MediaMetadataInit) => MediaMetadata;

const MEDIA_SESSION_ARTWORK_PROTOCOLS = new Set(['http:', 'https:', 'data:', 'blob:']);

const normalizeSourceUrl = (source: string, baseUrl?: string) => {
    try {
        return new URL(source, baseUrl).href;
    } catch {
        return source;
    }
};

// Converts track metadata duration in milliseconds to seconds; returns undefined when unusable.
export const toMediaSessionDurationSec = (durationMs?: number | null): number | undefined => {
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
        return undefined;
    }

    return durationMs / 1000;
};

// Prefers the media element's own duration; falls back to metadata only when the element cannot
// report a finite positive length (for example, chunked online streams with Infinity duration).
export const resolveMediaSessionDuration = (
    mediaDuration: number,
    fallbackDurationSec?: number
): number | null => {
    if (Number.isFinite(mediaDuration) && mediaDuration > 0) {
        return mediaDuration;
    }

    if (typeof fallbackDurationSec === 'number' && Number.isFinite(fallbackDurationSec) && fallbackDurationSec > 0) {
        return fallbackDurationSec;
    }

    return null;
};

export const getSupportedMediaSessionArtworkUrl = (source: string, baseUrl?: string): string => {
    const trimmedSource = source.trim();
    if (!trimmedSource) return '';

    try {
        const url = baseUrl ? new URL(trimmedSource, baseUrl) : new URL(trimmedSource);
        return MEDIA_SESSION_ARTWORK_PROTOCOLS.has(url.protocol)
            ? (baseUrl ? url.href : trimmedSource)
            : '';
    } catch {
        // Relative URLs are valid MediaImage sources; callers can provide baseUrl for strict resolution.
        return baseUrl ? '' : trimmedSource;
    }
};

// Rejects late events from the previous source and sources whose timeline is not usable yet.
export const isMediaSessionSourceReady = (
    audio: Pick<HTMLAudioElement, 'currentSrc' | 'readyState' | 'duration'>,
    expectedSource: string,
    baseUrl?: string,
    fallbackDurationSec?: number
) => {
    if (audio.readyState < 1 || resolveMediaSessionDuration(audio.duration, fallbackDurationSec) === null) {
        return false;
    }

    if (!audio.currentSrc) {
        return false;
    }

    return normalizeSourceUrl(audio.currentSrc, baseUrl) === normalizeSourceUrl(expectedSource, baseUrl);
};

export const createMediaSessionPositionState = (
    audio: Pick<HTMLAudioElement, 'currentTime' | 'duration' | 'playbackRate'>,
    fallbackDurationSec?: number
): MediaPositionState | null => {
    const duration = resolveMediaSessionDuration(audio.duration, fallbackDurationSec);
    if (duration === null) {
        return null;
    }

    const position = Number.isFinite(audio.currentTime)
        ? Math.min(Math.max(audio.currentTime, 0), duration)
        : 0;
    const playbackRate = Number.isFinite(audio.playbackRate) && audio.playbackRate > 0
        ? audio.playbackRate
        : 1;

    return {
        duration,
        playbackRate,
        position,
    };
};

// Position must be valid before metadata is replaced; Chromium otherwise clears the platform session.
export const publishMediaSessionTrack = (
    mediaSession: MediaSession,
    audio: Pick<HTMLAudioElement, 'currentTime' | 'duration' | 'playbackRate'>,
    track: MediaSessionTrackMetadata,
    createMetadata: MediaSessionMetadataFactory = init => new MediaMetadata(init)
) => {
    const positionState = createMediaSessionPositionState(audio, track.fallbackDurationSec);
    if (!positionState) {
        return false;
    }

    mediaSession.setPositionState(positionState);
    const artworkUrl = getSupportedMediaSessionArtworkUrl(track.artworkUrl);
    mediaSession.metadata = createMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: artworkUrl ? [{ src: artworkUrl }] : [],
    });
    return true;
};
