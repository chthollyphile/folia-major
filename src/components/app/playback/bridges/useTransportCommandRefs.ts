import { useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { PlayerState } from '../../../../types';
import { selectDisplayPlayerState, usePlaybackStore } from '../../../../stores/usePlaybackStore';

// src/components/app/playback/bridges/useTransportCommandRefs.ts
//
// Latest-value handles for the surfaces that live outside React: the OS media session, the Windows
// taskbar thumbbar, the remote control and Discord presence. They are registered once with the main
// process and then fire whenever the user presses something there, so they cannot close over a
// render's values - they read through these.

// Kept as the consumers' exact signatures rather than a widened union: the bridges' ref types are
// what they are, and widening here would only move the mismatch to their call sites.
type TransportCommandRefsParams = {
    resumePlayback: () => Promise<void>;
    pausePlayback: () => void;
    handlePrevTrack: () => void;
    handleNextTrack: (options?: never) => Promise<void>;
};

export const useTransportCommandRefs = ({
    resumePlayback,
    pausePlayback,
    handlePrevTrack,
    handleNextTrack,
}: TransportCommandRefsParams) => {
    const currentSong = usePlaybackStore(state => state.currentSong);
    // The transport the picture belongs to, not the raw one: every consumer of this ref asks "is
    // the listener hearing music right now" - the taskbar buttons, the remote's play/pause toggle,
    // the voice-input auto-pause. During a blend's lead the raw state is IDLE while the outgoing
    // deck plays on, and all three then offered play on a track that was already playing: pressing
    // it started the arriving deck early and took the blend with it.
    const displayPlayerState = usePlaybackStore(selectDisplayPlayerState);

    const mediaSessionPlayRef = useRef(resumePlayback);
    const mediaSessionPauseRef = useRef(pausePlayback);
    const mediaSessionPrevRef = useRef(handlePrevTrack);
    const mediaSessionNextRef = useRef(handleNextTrack);
    const taskbarHasTrackRef = useRef(Boolean(currentSong));
    const taskbarPlayerStateRef = useRef(displayPlayerState);

    useEffect(() => {
        mediaSessionPlayRef.current = resumePlayback;
    }, [resumePlayback]);

    useEffect(() => {
        mediaSessionPauseRef.current = pausePlayback;
    }, [pausePlayback]);

    useEffect(() => {
        mediaSessionPrevRef.current = handlePrevTrack;
    }, [handlePrevTrack]);

    useEffect(() => {
        mediaSessionNextRef.current = handleNextTrack;
    }, [handleNextTrack]);

    useEffect(() => {
        taskbarHasTrackRef.current = Boolean(currentSong);
    }, [currentSong]);

    useEffect(() => {
        taskbarPlayerStateRef.current = displayPlayerState;
    }, [displayPlayerState]);

    // Refs are stable, so the container is built once.
    return useMemo(() => ({
        mediaSessionPlayRef,
        mediaSessionPauseRef,
        mediaSessionPrevRef,
        mediaSessionNextRef,
        taskbarHasTrackRef,
        taskbarPlayerStateRef,
    }), []);
};

// The three buttons the window offers outside the player: the taskbar thumbbar and the media
// buttons beside the click-through lock.
export type TransportButtonAction = 'previous' | 'play-pause' | 'next';

type TransportButtonRefs = {
    mediaSessionPlayRef: RefObject<() => Promise<void>>;
    mediaSessionPauseRef: RefObject<() => void>;
    mediaSessionPrevRef: RefObject<() => void>;
    mediaSessionNextRef: RefObject<() => Promise<void> | void>;
    taskbarHasTrackRef: RefObject<boolean>;
    taskbarPlayerStateRef: RefObject<PlayerState>;
    isNowPlayingControlDisabledRef: RefObject<boolean>;
    audioRef: RefObject<HTMLAudioElement | null>;
};

/**
 * Whether the window's own buttons can drive the transport: there is a track on screen and a deck to
 * play it. Kept apart from the media keys on purpose - a press of a system key is answered on whatever
 * route the song sounds (an external player has no deck of its own here), so the deck it would play is
 * no part of that answer (see `runTransportCommand`).
 */
export const canDriveWindowControls = (refs: TransportButtonRefs): boolean => (
    !refs.isNowPlayingControlDisabledRef.current && refs.audioRef.current !== null && refs.taskbarHasTrackRef.current
);

/**
 * Runs one transport action: previous, play-pause or next, for the song on screen. The one gate the
 * window's buttons and the media keys share is the now-playing controls being switched off (a video
 * export owns the transport then); a press it stops is said in the log, so a key that did nothing is
 * never a mystery. Whether there is a deck to play is the window's own question, asked before this
 * (`canDriveWindowControls`).
 */
export const runTransportCommand = (
    refs: TransportButtonRefs,
    action: TransportButtonAction,
) => {
    if (refs.isNowPlayingControlDisabledRef.current) {
        console.info('[Transport] the now-playing controls are off; the press is not run', { action });
        return;
    }
    if (!refs.taskbarHasTrackRef.current) {
        console.info('[Transport] there is no track to drive; the press is not run', { action });
        return;
    }

    if (action === 'previous') {
        refs.mediaSessionPrevRef.current();
        return;
    }

    if (action === 'next') {
        void refs.mediaSessionNextRef.current();
        return;
    }

    if (refs.taskbarPlayerStateRef.current === PlayerState.PLAYING) {
        refs.mediaSessionPauseRef.current();
    } else {
        void refs.mediaSessionPlayRef.current();
    }
};

// The window's own buttons: they need a deck to play, and the same shared gate as a key.
export const runTransportButtonAction = (
    refs: TransportButtonRefs,
    action: TransportButtonAction,
) => {
    if (!canDriveWindowControls(refs)) return;
    runTransportCommand(refs, action);
};
