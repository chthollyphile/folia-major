import React, { useEffect, useMemo, useState } from 'react';
import { motionValue } from 'framer-motion';
import { usePlayerGestures } from '../../src/components/app/playback/bridges/usePlayerGestures';
import VisualizerBackdrop from '../../src/components/visualizer/VisualizerBackdrop';
import VisualizerShell from '../../src/components/visualizer/VisualizerShell';
import { getVisualizerRegistryEntry } from '../../src/components/visualizer/registry';
import { backgroundsRegistry } from '../../src/mods/folium/registries/backgrounds';
import { DEFAULT_THEME } from '../../src/services/baseThemes';
import type { ProbeDefinition } from './definition';

// dev/probes/modTouchGestures.probe.tsx
// A real registered mod background paints below the real backdrop + VisualizerShell stack. The mod
// that declares gestures.touch must receive the drag through that style layer and keep the built-in
// player gestures out; the undeclared one leaves the stroke to the built-in recognizer.

const PROBE_MOD = 'mod-touch-gesture-probe';
const clock = motionValue(0);
const silence = motionValue(0.3);
const bands = { bass: silence, lowMid: silence, mid: silence, vocal: silence, treble: silence, high: silence };

const ModTouchGesturesProbe: React.FC = () => {
    const [ready, setReady] = useState(false);
    const [mode, setMode] = useState<'owned' | 'open'>('owned');
    const [upperOwnsTouch, setUpperOwnsTouch] = useState(false);
    const [modEvents, setModEvents] = useState<string[]>([]);
    const [upperEvents, setUpperEvents] = useState<string[]>([]);
    const [builtinEvents, setBuiltinEvents] = useState<string[]>([]);
    const [lyricEvents, setLyricEvents] = useState<string[]>([]);
    const record = (target: React.Dispatch<React.SetStateAction<string[]>>, event: string) => (
        target(previous => [...previous, event])
    );
    const gesture = usePlayerGestures({
        active: true,
        onTogglePlay: () => record(setBuiltinEvents, 'toggle'),
        onNext: () => record(setBuiltinEvents, 'next'),
        onPrevious: () => record(setBuiltinEvents, 'previous'),
    });

    useEffect(() => {
        const register = (id: 'owned' | 'open', touch: boolean) => backgroundsRegistry.register(PROBE_MOD, {
            id,
            label: { en: id },
            ...(touch ? { gestures: { touch: true } } : {}),
            mount(container) {
                container.dataset.probeBackground = id;
                const down = (event: PointerEvent) => {
                    record(setModEvents, `${id}-down`);
                    container.setPointerCapture(event.pointerId);
                };
                const up = () => record(setModEvents, `${id}-up`);
                container.addEventListener('pointerdown', down);
                container.addEventListener('pointerup', up);
                return () => {
                    container.removeEventListener('pointerdown', down);
                    container.removeEventListener('pointerup', up);
                };
            },
        });
        const owned = register('owned', true);
        const open = register('open', false);
        setReady(true);
        return () => {
            owned.unregister();
            open.unregister();
        };
    }, []);

    const sharedProps = useMemo(() => ({
        currentTime: clock,
        currentLineIndex: -1,
        lines: [],
        theme: DEFAULT_THEME,
        audioPower: silence,
        audioBands: bands,
        background: { mode: `mod:${PROBE_MOD}:${mode}` },
        paused: false,
        staticMode: false,
        isPreviewMode: false,
    }), [mode]);
    const entry = useMemo(() => ({ ...getVisualizerRegistryEntry('classic'), touchGestures: upperOwnsTouch }), [upperOwnsTouch]);

    return (
        <div
            data-testid="mod-touch-surface"
            data-probe-mode={mode}
            data-upper-owns-touch={upperOwnsTouch}
            data-built-in-events={builtinEvents.join(',')}
            data-mod-events={modEvents.join(',')}
            data-upper-events={upperEvents.join(',')}
            data-lyric-events={lyricEvents.join(',')}
            {...gesture.handlers}
            style={{ ...gesture.style, position: 'fixed', inset: 0 }}
        >
            <button
                data-testid="mod-touch-mode"
                type="button"
                onClick={() => setMode(current => current === 'owned' ? 'open' : 'owned')}
                style={{ position: 'absolute', left: 8, top: 8, zIndex: 30 }}
            >
                Switch background
            </button>
            <button
                data-testid="mod-touch-upper-owner"
                type="button"
                onClick={() => setUpperOwnsTouch(owned => !owned)}
                style={{ position: 'absolute', left: 160, top: 8, zIndex: 30 }}
            >
                Switch upper owner
            </button>
            <div style={{ position: 'absolute', inset: 0 }}>
                {ready && (
                    <VisualizerBackdrop entry={entry} props={sharedProps}>
                        <VisualizerShell
                            theme={DEFAULT_THEME}
                            audioPower={silence}
                            audioBands={bands}
                            renderBackground={false}
                            sharedProps={sharedProps}
                        >
                            <div
                                data-testid="mod-touch-upper-style"
                                data-folium-kind="visualizer"
                                data-folium-touch-gestures={upperOwnsTouch ? '' : undefined}
                                onPointerDown={() => record(setUpperEvents, 'down')}
                                style={{ position: 'absolute', inset: 0, background: 'rgba(25, 45, 80, 0.35)' }}
                            />
                            <button
                                data-testid="mod-touch-lyric-click"
                                type="button"
                                onClick={() => record(setLyricEvents, 'click')}
                                style={{ position: 'absolute', left: 320, top: 16, zIndex: 20, pointerEvents: 'auto' }}
                            >
                                Seek lyric
                            </button>
                        </VisualizerShell>
                    </VisualizerBackdrop>
                )}
            </div>
        </div>
    );
};

const definition: ProbeDefinition = {
    id: 'modTouchGestures',
    title: '模组触摸手势',
    description: '真实注册的背景模组在真实 VisualizerBackdrop + VisualizerShell 下层：声明 gestures.touch 的背景穿过歌词样式收到拖动并屏蔽内置手势，未声明的背景把拖动留给内置手势。',
    Component: ModTouchGesturesProbe,
};

export default definition;
