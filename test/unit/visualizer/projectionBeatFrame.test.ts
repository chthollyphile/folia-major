import { expect, it } from 'vitest';
import {
    applyProjectionBeatFrame,
    beginBeatFxTrack,
    getBeatFxEvents,
    isBeatFxReady,
    readProjectionBeatFrame,
    setBeatFxEvents,
    setBeatFxIntensities,
    stopBeatFx,
    tickBeatFx,
} from '@/services/beatFx/beatFxLive';

it('mirrors Diorama accents and cumulative counts through a seek without transferring the track', () => {
    const step = (currentTime: number) => {
        tickBeatFx({ currentTime, paused: false, ended: false } as HTMLMediaElement, null);
        return readProjectionBeatFrame();
    };
    try {
        beginBeatFxTrack('projection-test');
        setBeatFxIntensities(1.5, 0.5);
        setBeatFxEvents('projection-test', [
            { t: 1, kind: 'beat', impact: 0.75 },
            { t: 1.2, kind: 'downbeat', impact: 1 },
        ], 'beat_this', undefined, 0.8);
        step(0.9);
        const first = step(1);
        const second = step(1.2);
        expect(second.counts.beats).toBe(first.counts.beats + 1);
        expect(second.downbeatImpact).toBe(0.4);
        expect(step(30).counts).toEqual(second.counts);
        expect(step(0.9).counts).toEqual(second.counts);
        expect(step(1).counts.beats).toBe(second.counts.beats + 1);

        // Start with an empty clock, as the separate audience process does.
        stopBeatFx();
        setBeatFxIntensities(1, 1);
        applyProjectionBeatFrame(JSON.parse(JSON.stringify(second)));
        expect(isBeatFxReady()).toBe(true);
        expect(getBeatFxEvents()).toEqual([]);
        expect(readProjectionBeatFrame()).toEqual(second);
        applyProjectionBeatFrame(undefined);
        expect(isBeatFxReady()).toBe(false);
        expect(readProjectionBeatFrame().downbeatImpact).toBe(0);
    } finally {
        applyProjectionBeatFrame(undefined);
        setBeatFxIntensities(1, 1);
        stopBeatFx();
    }
});
