import React, { useState } from 'react';
import { usePlayerGestures } from '../../src/components/app/playback/bridges/usePlayerGestures';
import type { ProbeDefinition } from './definition';

// dev/probes/playerGestures.probe.tsx
// A full-window surface driven by the real player gesture hook. Events are written to a data
// attribute rather than only to the console so the Playwright component test can read them after
// real mouse input has gone through browser hit testing and pointer capture.

const PlayerGesturesProbe: React.FC = () => {
    const [events, setEvents] = useState<string[]>([]);
    const record = (event: string) => setEvents(previous => [...previous, event]);
    const gesture = usePlayerGestures({
        active: true,
        onTogglePlay: () => record('toggle'),
        onNext: () => record('next'),
        onPrevious: () => record('previous'),
    });

    return (
        <div
            data-testid="gesture-surface"
            data-probe-events={events.join(',')}
            {...gesture.handlers}
            style={{ ...gesture.style, position: 'fixed', inset: 0 }}
        >
            <div data-testid="gesture-blank" style={{ position: 'absolute', inset: 0 }} />
            <button
                data-testid="gesture-control"
                type="button"
                onClick={() => record('control')}
                style={{ position: 'absolute', left: 40, top: 40 }}
            >
                Control
            </button>
            <div
                data-testid="gesture-lyric"
                onClick={() => record('lyric')}
                style={{ position: 'absolute', left: 40, top: 100, width: 160, height: 40 }}
            >
                Lyric line
            </div>
            <div
                data-testid="gesture-mod"
                data-folium-kind="visualizer"
                style={{ position: 'absolute', left: 40, top: 160, width: 160, height: 80, background: '#222' }}
            >
                Mod visualizer
            </div>
        </div>
    );
};

const definition: ProbeDefinition = {
    id: 'playerGestures',
    title: '播放页手势',
    description: '真实指针事件下验证左右滑动切歌、双击暂停播放，以及控件、歌词点击和模组视觉层的命中边界。',
    Component: PlayerGesturesProbe,
};

export default definition;
