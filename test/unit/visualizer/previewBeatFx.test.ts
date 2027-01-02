import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMachiBeatFrame, MACHI_BEAT, resolveMachiDrumRipples, resolveMachiScreenFlash } from '@/components/visualizer/machi/engine/beatFx';
import { NebbiaGlassMotion } from '@/components/visualizer/nebbia/nebbiaDrops';
import { NebbiaSnowRide } from '@/components/visualizer/nebbia/nebbiaSnowRide';
import { beatFxFor, bindPreviewBeatFx } from '@/components/visualizer/preview/beatFxFor';
import { PREVIEW_BEAT_COUNT } from '@/components/visualizer/preview/previewAudio';
import { VOCAL_FPS } from '@/services/analysis/vocalEnvelope';
import { BEAT_EFFECT_IDS } from '@/services/beatFx/beatEffects';
import { beginBeatFxTrack, setBeatFxEvents, setBeatFxLiveEffects, stopBeatFx, tickBeatFx } from '@/services/beatFx/beatFxLive';
import { resolveBeatFxAccentGain } from '@/services/beatFx/clock';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';

// Sample clocks must remain independent of the deck and of each other, even with the same effect.
const effect = BEAT_EFFECT_IDS.sonnetLensTear;
const original = useVisualizerSettingsStore.getState().smartBeat;

function preview(duration: number, time = 0) {
    const clock = motionValue(time);
    bindPreviewBeatFx(clock, duration);
    return clock;
}

describe('preview beat effects', () => {
    beforeEach(() => {
        useVisualizerSettingsStore.setState({ smartBeat: { mode: 'on', effects: {} } });
    });

    afterEach(() => {
        useVisualizerSettingsStore.setState({ smartBeat: original });
        tickBeatFx(null, null);
        stopBeatFx();
        setBeatFxLiveEffects({});
    });

    it.each([14.4, 13.6])('keeps the deck and two previews separate while a %f second loop is paused or restarted', duration => {
        beginBeatFxTrack('deck');
        setBeatFxEvents('deck', [{ t: 81, kind: 'beat' }], 'beat_this');
        setBeatFxLiveEffects({ [effect]: 1.75 });
        const deck = motionValue(81);
        const first = preview(duration);
        const second = preview(13.6, 5);
        const read = () => beatFxFor(first, effect);
        const start = { ...read().getBeatFxFiredCounts() };
        first.set(2);
        const paused = { ...read().getBeatFxFiredCounts() };
        const impact = read().beatImpact;
        expect(paused.beats).toBeGreaterThan(start.beats);
        tickBeatFx({ currentTime: 81 } as HTMLMediaElement, null);
        second.set(9);
        expect(read().getBeatFxFiredCounts()).toEqual(paused);
        expect(read().beatImpact).toBe(impact);
        expect(read().getBeatFxHeard().time).toBe(2);
        expect(read().getBeatFxBeatPeriod()).toBeCloseTo(duration / PREVIEW_BEAT_COUNT);
        first.set(0);
        expect(read().getBeatFxFiredCounts()).toEqual(start);
        expect(read().getBeatFxLastBeat()).toBeNull();
        expect(read().getBeatFxLastDownbeat()?.t).toBe(0);
        expect(beatFxFor(second, effect).getBeatFxHeard().time).toBe(9);
        expect(beatFxFor(second, effect).getBeatFxBeatPeriod()).toBeCloseTo(13.6 / PREVIEW_BEAT_COUNT);
        const live = beatFxFor(deck, effect);
        expect(live.preview).toBeNull();
        expect(live.getBeatFxEvents()).toEqual([{ t: 81, kind: 'beat' }]);
        expect(live.getBeatFxHeard()).toEqual({ key: 'deck', time: 81 });
        expect(live.getBeatEffectStrength(effect)).toBe(1.75);
    });

    it('scales both envelopes and distinguishes zero strength from a disabled effect', () => {
        const clock = preview(14.4);
        const read = () => beatFxFor(clock, effect);
        const { handleSetSmartBeat } = useVisualizerSettingsStore.getState();
        handleSetSmartBeat({ mode: 'cached', effects: { [effect]: { strength: 0.5 } } });
        expect(read().isBeatFxReady()).toBe(true);
        const peak = 0.5 * resolveBeatFxAccentGain(read().getBeatFxLastDownbeat(), 1);
        expect(read().beatImpact).toBeCloseTo(peak);
        expect(read().downbeatImpact).toBeCloseTo(peak);
        clock.set(0.1);
        expect(read().beatImpact).toBeLessThan(peak);
        handleSetSmartBeat({ effects: { [effect]: { strength: 0 } } });
        expect(read().isBeatEffectPlaying(effect)).toBe(true);
        expect(read().beatImpact).toBe(0);
        handleSetSmartBeat({ effects: { [effect]: { on: false, strength: 1 } } });
        expect(read().isBeatFxReady()).toBe(false);
        expect(read().getBeatEffectStrength(effect)).toBe(0);
        expect(read().isBeatEffectPlaying(BEAT_EFFECT_IDS.tuneActorBeat)).toBe(true);
        expect(beatFxFor(clock, BEAT_EFFECT_IDS.tuneActorBeat).isBeatFxReady()).toBe(true);
        handleSetSmartBeat({ mode: 'off' });
        expect(read().isBeatEffectPlaying(BEAT_EFFECT_IDS.tuneActorBeat)).toBe(false);
        expect(read().getBeatFxEvents()).toHaveLength(0);
        expect(read().getBeatFxHeard().time).toBe(0.1);
        expect(read().preview).not.toBeNull();
    });

    it.each([13.6, 14.4])('drives Machi kicks and snares and Nebbia vocal dynamics for %f seconds', duration => {
        const clock = preview(duration);
        const fx = beatFxFor(clock, BEAT_EFFECT_IDS.machiNeonPulse);
        const { vocals, drums } = fx.preview!;
        const events = fx.getBeatFxEvents();
        expect(events).toHaveLength(PREVIEW_BEAT_COUNT);
        const rings = new Float32Array(2 * MACHI_BEAT.ripple.max);
        const screen = createMachiBeatFrame();
        for (const [index, event] of events.entries()) {
            expect(event.t).toBeCloseTo(index * duration / PREVIEW_BEAT_COUNT);
            expect(event.kind).toBe(index % 4 === 0 ? 'downbeat' : 'beat');
            if (index % 2 === 0) {
                expect(resolveMachiDrumRipples(drums, event.t + 0.01, 1, rings)).toBeGreaterThan(0);
                expect(rings[0]).toBeCloseTo(0.01);
            } else {
                resolveMachiScreenFlash(drums, event.t + MACHI_BEAT.screen.attack, 1, screen);
                expect(screen.swellAmp[0]).toBeGreaterThan(0);
            }
        }
        const snow = BEAT_EFFECT_IDS.nebbiaSnowRide;
        useVisualizerSettingsStore.getState().handleSetSmartBeat({ effects: { [snow]: { parts: { snow: 1.5 } } } });
        const ride = new NebbiaSnowRide();
        ride.step(new NebbiaGlassMotion(), 0, clock, false, 1);
        expect(ride.snow).toBe(1.5);
        const intensity = vocals.db.map((_, index) => ride.strengthAt(index / VOCAL_FPS));
        expect(intensity).toHaveLength(duration * VOCAL_FPS);
        expect(Math.min(...intensity)).toBeLessThan(ride.snow);
        expect(Math.max(...intensity)).toBeGreaterThan(ride.snow);
        expect(vocals.onsets.length).toBeGreaterThan(1);
    });
});
