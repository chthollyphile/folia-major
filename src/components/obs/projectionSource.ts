import type { ObsBrowserSourceConfig, ObsBrowserSourceAudio, ObsBrowserSourceClock } from '../../types/obsBrowserSource';
import type { ProjectionVideo } from '../visualizer/videoLayer/projectionVideo';

// The local audience surface reuses the playback-only renderer without opening a web server.
type Subscription<T> = (callback: (value: T) => void) => () => void;
export interface ProjectionBridge {
    onConfig: Subscription<ObsBrowserSourceConfig>;
    onClock: Subscription<ObsBrowserSourceClock>;
    onAudio: Subscription<ObsBrowserSourceAudio>;
    onVideo: Subscription<ProjectionVideo>;
}

export function projectionSource(bridge: ProjectionBridge) {
    const stops: (() => void)[] = [];
    const sources = { config: bridge.onConfig, clock: bridge.onClock, audio: bridge.onAudio };
    return {
        onopen: null as (() => void) | null,
        onerror: null as (() => void) | null,
        addEventListener(name: keyof typeof sources, listen: (event: Event) => void) {
            stops.push(sources[name](value => {
                listen(new MessageEvent(name, { data: JSON.stringify(value) }));
            }));
        },
        close() { for (const stop of stops.splice(0)) stop(); },
    };
}
