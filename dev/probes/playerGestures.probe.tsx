import React, { useEffect, useRef, useState } from 'react';
import { usePlayerGestures } from '../../src/components/app/playback/bridges/usePlayerGestures';
import type { ProbeDefinition } from './definition';

// dev/probes/playerGestures.probe.tsx
// A full-window surface driven by the real player gesture hook. Events are written to a data
// attribute rather than only to the console so the Playwright component test can read them after
// real mouse input has gone through browser hit testing and pointer capture.

/** A mod visualizer that mounts its own button inside an open ShadowRoot and does not declare touch. */
const ShadowControlMod: React.FC<{ onDown: () => void }> = ({ onDown }) => {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const onDownRef = useRef(onDown);
    onDownRef.current = onDown;
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return undefined;
        const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Shadow control';
        button.style.cssText = 'width: 100%; height: 100%; background: #555; color: white;';
        button.addEventListener('pointerdown', () => onDownRef.current());
        shadow.replaceChildren(button);
        return () => shadow.replaceChildren();
    }, []);
    return (
        <div
            ref={hostRef}
            data-testid="gesture-mod-shadow"
            data-folium-kind="visualizer"
            style={{ position: 'absolute', left: 220, top: 260, width: 160, height: 80, background: '#555' }}
        />
    );
};

const PlayerGesturesProbe: React.FC = () => {
    const [events, setEvents] = useState<string[]>([]);
    const [ownedEvents, setOwnedEvents] = useState<string[]>([]);
    const record = (event: string) => setEvents(previous => [...previous, event]);
    const recordOwned = (event: string) => setOwnedEvents(previous => [...previous, event]);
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
            data-owned-events={ownedEvents.join(',')}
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
                data-folium-touch-gestures=""
                style={{ position: 'absolute', left: 40, top: 160, width: 160, height: 80, background: '#222' }}
                onPointerDown={(event) => {
                    recordOwned('mod-down');
                    event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerUp={() => recordOwned('mod-up')}
            >
                Mod visualizer that owns touch
            </div>
            <div
                data-testid="gesture-mod-open"
                data-folium-kind="visualizer"
                style={{ position: 'absolute', left: 220, top: 160, width: 160, height: 80, background: '#333' }}
            >
                Mod visualizer that leaves gestures to the host
            </div>
            <div
                data-testid="gesture-background-owned"
                data-folium-kind="background"
                data-folium-touch-gestures=""
                style={{ position: 'absolute', left: 40, top: 260, width: 160, height: 80, background: '#444', pointerEvents: 'auto' }}
                onPointerDown={(event) => {
                    recordOwned('background-down');
                    event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerUp={() => recordOwned('background-up')}
            >
                Mod background that owns touch
            </div>
            <ShadowControlMod onDown={() => recordOwned('shadow-down')} />
        </div>
    );
};

const definition: ProbeDefinition = {
    id: 'playerGestures',
    title: '播放页手势',
    description: '真实指针事件下验证左右滑动切歌、双击暂停播放，以及控件、歌词点击和声明 / 未声明触摸的模组视觉层、背景层的命中边界。',
    Component: PlayerGesturesProbe,
};

export default definition;
