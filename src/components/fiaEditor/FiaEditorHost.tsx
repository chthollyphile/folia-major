import React, { createContext, lazy, Suspense, useState } from 'react';
import type { ExportableLyric } from '../../services/lyricExport/types';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import type { LyricData } from '../../types';
import { currentTime } from '../../stores/motionSignals';
import { readLiveLyricTime } from '../app/backgroundThrottling/backgroundLyricHoldStore';
import { seekExternalPlayback } from '../../services/onlineMusic/externalPlayback';
import { seekHifiRoute } from '../hifi/hifiRouteTransport';

// Keep the draft outside the song-keyed panel so automatic advance cannot discard work.
const Editor = lazy(() => import('./FiaEditor'));
const FileTool = lazy(() => import('./FiaFileTool'));

type Request = {
    entry: ExportableLyric;
    apply?: (content: string, name: string) => Promise<boolean>;
};

export const FiaEditorContext = createContext<((request: Request | 'file') => void) | null>(null);

type Props = React.PropsWithChildren<{
    audioRef: React.RefObject<HTMLAudioElement | null>;
    listenFrom: (seconds: number) => void;
    toggle: () => void;
    disabled: boolean;
    isDaylight: boolean;
    preview: (lyrics: LyricData) => void;
}>;

export function FiaEditorHost({ children, disabled, audioRef, ...controls }: Props) {
    const [draft, open] = useState<Request | 'file' | null>(null);
    const song = usePlaybackStore(state => state.currentSong);
    const tail = usePlaybackStore(state => Boolean(state.transitionDisplay));
    const active = Boolean(song && !tail && draft !== 'file' && getPlaybackSongKey(song) === draft?.entry.songKey);
    // Keep the same clip and lyric offset as line preview, without the player's resume-on-seek.
    const seek = React.useCallback((seconds: number) => {
        if (disabled || !active || usePlaybackStore.getState().transitionDisplay) return;
        const time = Math.max(0, seconds + currentTime.get() - readLiveLyricTime());
        if (seekExternalPlayback(time) || seekHifiRoute(time)) return;
        if (audioRef.current) audioRef.current.currentTime = time;
    }, [active, audioRef, disabled]);
    return (
        <FiaEditorContext.Provider value={open}>
            {children}
            {draft && (
                <Suspense fallback={null}>
                    {draft === 'file'
                        ? <FileTool isDaylight={controls.isDaylight} close={() => open(null)} />
                        : <Editor {...controls} {...draft} seek={seek} active={active} playable={active && !disabled} close={() => open(null)} />}
                </Suspense>
            )}
        </FiaEditorContext.Provider>
    );
}
