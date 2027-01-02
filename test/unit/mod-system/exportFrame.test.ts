// @vitest-environment jsdom
import { createElement, lazy, Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ExportFrame } from '@/mods/export/ExportFrame';
import { useFirstFrameDrawn } from '@/components/visualizer/styleTransition/firstFrame';

// Capture must wait for the lazy module and for styles that draw asynchronously.
it.each([true, false])('waits for a mounted export style (explicit first frame: %s)', async slow => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const ready = vi.fn();
    const root = createRoot(document.createElement('div'));
    let drawn!: () => void;
    let load!: () => void;
    const Slow = () => {
        drawn = useFirstFrameDrawn();
        return null;
    };
    const Style = lazy(() => new Promise<{ default: typeof Slow }>(resolve => {
        load = () => resolve({ default: slow ? Slow : () => null });
    }));
    try {
        await act(async () => root.render(createElement(Suspense, { fallback: null },
            createElement(ExportFrame, { ready, children: createElement(Style) }))));
        expect(ready).not.toHaveBeenCalled();
        await act(async () => { load(); });
        if (slow) {
            expect(ready).not.toHaveBeenCalled();
            drawn();
        }
        expect(ready).toHaveBeenCalledTimes(1);
    } finally {
        act(() => root.unmount());
        vi.unstubAllGlobals();
    }
});
