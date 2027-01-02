// @vitest-environment jsdom
import { motionValue, type MotionValue } from 'framer-motion';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePendoloBeatFx, type PendoloBeatFxHandles } from '@/components/visualizer/pendolo/usePendoloBeatFx';
import { bindPreviewBeatFx } from '@/components/visualizer/preview/beatFxFor';
import { BEAT_EFFECT_IDS } from '@/services/beatFx/beatEffects';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';

// The drumhead follows its own sample clock, including the first kick after a loop.
it('respects drum strength, pause and a switch back to playback without reviving gear beats', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const original = useVisualizerSettingsStore.getState().smartBeat;
    const strength = (value: number) => useVisualizerSettingsStore.setState({
        smartBeat: { mode: 'cached', effects: { [BEAT_EFFECT_IDS.pendoloDrumhead]: { on: true, strength: value } } },
    });
    const sample = motionValue(14.38);
    bindPreviewBeatFx(sample, 14.4);
    let fx!: PendoloBeatFxHandles;
    function Probe({ clock, enabled }: { clock: MotionValue<number>; enabled: boolean }) {
        fx = usePendoloBeatFx(clock, enabled, {
            centerX: 400, centerY: 300, baseRadius: 120, lyricRingRadius: 160, viewportWidth: 800, viewportHeight: 600,
        }, '#123456');
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const show = (clock: MotionValue<number>, enabled = true) =>
        act(() => root.render(createElement(Probe, { clock, enabled })));
    const frame = (seconds: number) => {
        sample.set(seconds);
        vi.advanceTimersToNextFrame();
        return fx;
    };
    try {
        strength(1);
        show(sample);
        expect(frame(14.38).haloOpacity.get()).toBe(0);
        const full = frame(0.01).haloOpacity.get();
        expect(full).toBeGreaterThan(0);
        expect(fx.breath.get()).toBeGreaterThan(1);
        expect(fx.shared.current.gearBeats).toBe(false);
        expect(fx.shared.current.wave).toBeNull();

        show(sample, false);
        expect(frame(14.38).haloOpacity.get()).toBe(0);
        strength(0.5);
        show(sample);
        frame(14.38);
        expect(frame(0.01).haloOpacity.get()).toBeCloseTo(full / 2);
        strength(0);
        expect(frame(0.03).haloOpacity.get()).toBe(0);
        expect(fx.breath.get()).toBe(1);

        strength(1);
        frame(14.38);
        expect(frame(0.01).haloOpacity.get()).toBeGreaterThan(0);
        show(motionValue(0));
        expect(frame(0.45).shared.current.active).toBe(false);
        expect(fx.haloOpacity.get()).toBe(0);
    } finally {
        act(() => root.unmount());
        useVisualizerSettingsStore.setState({ smartBeat: original });
        vi.useRealTimers();
        vi.unstubAllGlobals();
    }
});
