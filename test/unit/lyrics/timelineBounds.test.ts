import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

// Electron returns logical work areas, including negative coordinates for monitors on the left.
const { timelineBounds } = createRequire(import.meta.url)('../../../electron/timeline/host.cjs');
const left = { id: 1, workArea: { x: -1280, y: -60, width: 1280, height: 720 } };
const right = { id: 2, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const third = { id: 3, workArea: { x: 1920, y: 0, width: 1600, height: 860 } };

it('keeps the timeline on the operator display even when it is not primary', () => {
    const saved = { displayId: 2, ...right.workArea };
    expect(timelineBounds([left, right], 1, 2, saved)).toEqual(left.workArea);
    expect(timelineBounds([left, right], 2, 1).x).toBeGreaterThan(0);
});

it('clamps the previous position and falls back to the current operator screen', () => {
    const saved = { displayId: 3, x: 4500, y: -120, width: 400, height: 500 };
    expect(timelineBounds([left, right, third], 3, 1, saved)).toEqual({ x: 3120, y: 0, width: 400, height: 500 });
    expect(timelineBounds([left, right], 1, 1, saved)).toEqual({ x: -1256, y: 50, width: 400, height: 500 });
    expect(timelineBounds([right], 2, 2, saved)).toEqual({ x: 24, y: 270, width: 400, height: 500 });
});
