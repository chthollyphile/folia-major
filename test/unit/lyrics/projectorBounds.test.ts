import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

// Audience fullscreen covers display bounds. A single-screen preview stays within the work area.
const { projectionTarget } = createRequire(import.meta.url)('../../../electron/projector/host.cjs');
const operator = {
    id: 3, bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
};
const left = {
    id: 7, bounds: { x: -800, y: -80, width: 800, height: 640 },
    workArea: { x: -800, y: -40, width: 800, height: 600 },
};
const right = { id: 8, bounds: { x: 1920, y: 0, width: 3840, height: 2160 } };

it('centers a 16:9 window on the only screen without taking over its desktop', () => {
    expect(projectionTarget([operator], 3)).toEqual({
        displayId: 3, fullscreen: false, bounds: { x: 480, y: 250, width: 960, height: 540 },
    });
    expect(projectionTarget([left], 7, 8)).toEqual({
        displayId: 7, fullscreen: false, bounds: { x: -688, y: 98, width: 576, height: 324 },
    });
});

it('uses a different display unless one is chosen, and recovers from a disconnected choice', () => {
    const displays = [operator, left, right];
    expect(projectionTarget(displays, 3)).toEqual({ displayId: 7, fullscreen: true, bounds: left.bounds });
    expect(projectionTarget(displays, 3, 8)).toEqual({ displayId: 8, fullscreen: true, bounds: right.bounds });
    expect(projectionTarget(displays, 3, 3).displayId).toBe(7);
    expect(projectionTarget([operator, left], 3, 8).bounds).toEqual(left.bounds);
    expect(projectionTarget(displays, 7).bounds).toEqual(operator.bounds);
});
