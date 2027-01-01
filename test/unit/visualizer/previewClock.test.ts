// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { getPreviewPlaceholderStartOffset, type PreviewPlaceholderId } from '@/components/visualizer/PreviewPlaceholder';
import { createPreviewAudio } from '@/components/visualizer/preview/previewAudio';
import { usePreviewClock, valuesOf, type PreviewClock } from '@/components/visualizer/preview/usePreviewClock';

// Outgoing Pixi styles stay mounted during transitions and rebuild if their clock changes identity.
it.each([true, false])('keeps the preview signals when switching styles (paused: %s)', paused => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    let clock!: PreviewClock;
    function Probe(props: Parameters<typeof usePreviewClock>[0]) {
        clock = usePreviewClock(props);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const show = (mode: 'hanabi' | 'fume', placeholderId: PreviewPlaceholderId = 'default') => {
        act(() => root.render(createElement(Probe, { mode, placeholderId, paused })));
        const duration = clock.placeholder.loopDuration;
        const offset = getPreviewPlaceholderStartOffset(mode, duration);
        expect(clock.currentTime.get()).toBe(offset);
        const expected = createPreviewAudio(offset, duration);
        expect(clock.audioPower.get()).toBe(expected.audioPower.get());
        expect(clock.audioBands.spectrum?.get()).toEqual(expected.audioBands.spectrum?.get());
    };
    try {
        show('hanabi');
        const first = clock;
        act(() => { vi.advanceTimersByTime(128); });
        expect(clock.currentTime.get() === 0).toBe(paused);
        show('fume');
        expect(clock.audioBands).toBe(first.audioBands);
        const original = valuesOf(first);
        valuesOf(clock).forEach((signal, index) => expect(signal).toBe(original[index]));
        show('fume', 'reserved');
        expect(clock.currentTime).not.toBe(first.currentTime);
    } finally {
        act(() => root.unmount());
        vi.useRealTimers();
        vi.unstubAllGlobals();
    }
});
