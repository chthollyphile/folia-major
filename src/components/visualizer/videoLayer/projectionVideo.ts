import { useEffect } from 'react';
import { currentTime } from '../../../stores/motionSignals';
import { usePlaybackStore } from '../../../stores/usePlaybackStore';
import { ensureVideoLayerFileRestored, useVideoLayerSettingsStore } from '../../../stores/useVideoLayerSettingsStore';
import { resolveObsBrowserSourceClockTime } from '../../../utils/obsBrowserSource';
import { projectionVideoUrl } from './projectionVideoUrl';

// The projector borrows the player's picked file. Only its creator may revoke the object URL.
export type ProjectionVideo = {
    enabled: boolean;
    url: string;
    opacity: number;
    fit: 'cover' | 'contain';
};

export function useProjectionVideoPublisher(projecting: boolean) {
    useEffect(() => {
        if (!projecting || !window.electron?.sendProjectionVideo) return;
        const publish = () => {
            const state = useVideoLayerSettingsStore.getState();
            const url = state.videoLayerEnabled ? projectionVideoUrl(state.localFileUrl ?? state.videoLayerUrl) : '';
            window.electron?.sendProjectionVideo?.({
                enabled: Boolean(url), url, opacity: state.videoLayerOpacity, fit: state.videoLayerFit,
            });
        };
        ensureVideoLayerFileRestored();
        publish();
        return useVideoLayerSettingsStore.subscribe(publish);
    }, [projecting]);
}

export function useProjectionVideoReceiver() {
    useEffect(() => {
        const projection = window.foliaProjection;
        if (!projection) return;
        // Direct store updates are local to this renderer. The normal preference setters persist changes.
        useVideoLayerSettingsStore.setState({ videoLayerEnabled: false, videoLayerUrl: '', localFileUrl: null });
        const stopVideo = projection.onVideo(value => {
            const url = projectionVideoUrl(value.url);
            useVideoLayerSettingsStore.setState({
                videoLayerEnabled: value.enabled && Boolean(url),
                localFileUrl: url.startsWith('blob:') ? url : null,
                videoLayerUrl: url.startsWith('blob:') ? '' : url,
                videoLayerOpacity: Number.isFinite(value.opacity) ? Math.min(1, Math.max(0.1, value.opacity)) : 0.6,
                videoLayerFit: value.fit === 'contain' ? 'contain' : 'cover',
            });
        });
        const stopClock = projection.onClock(clock => {
            // VideoLayer follows the media position, including on seeks, independently of lyric offsets.
            const position = resolveObsBrowserSourceClockTime({ ...clock, lyricOffsetMs: 0 });
            if (Number.isFinite(position)) currentTime.set(Math.max(0, position));
            if (usePlaybackStore.getState().playerState !== clock.playerState) {
                usePlaybackStore.setState({ playerState: clock.playerState });
            }
        });
        return () => {
            stopClock();
            stopVideo();
        };
    }, []);
}
