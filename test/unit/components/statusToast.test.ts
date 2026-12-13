// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusToast } from '@/components/app/dialogs/StatusToast';
import type { AppStatusToast } from '@/components/app/dialogs/buildAppDialogsModel';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';

// test/unit/components/statusToast.test.ts
// A toast replaced in place (a channel's next message, the same plain message again) comes with a new revision:
// its display time starts over from the whole duration, instead of running out on the clock of the card it replaced.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'channel:play-mode';
let root: Root | null = null;
let host: HTMLElement | null = null;

const render = (revision: number) => {
    const toast: AppStatusToast = { type: 'success', text: `loop ${revision}`, durationMs: 1000, isDaylight: false, toastKey: KEY, toastRevision: revision };
    act(() => root!.render(React.createElement(StatusToast, { toast })));
};
const stillShown = () => useStatusMessageStore.getState().entries.some(entry => entry.key === KEY);

beforeEach(() => {
    vi.useFakeTimers();
    useStatusMessageStore.setState({
        message: { type: 'success', text: 'loop 0', channel: 'play-mode' },
        entries: [{ key: KEY, revision: 0, message: { type: 'success', text: 'loop 0', channel: 'play-mode' } }],
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.useRealTimers();
});

describe('a toast replaced in place', () => {
    it('runs out after its own time', () => {
        render(0);
        act(() => { vi.advanceTimersByTime(999); });
        expect(stillShown()).toBe(true);
        act(() => { vi.advanceTimersByTime(1); });
        expect(stillShown()).toBe(false);
    });

    it('starts its display time over with a new revision', () => {
        render(0);
        act(() => { vi.advanceTimersByTime(900); });
        render(1);
        act(() => { vi.advanceTimersByTime(900); });
        expect(stillShown()).toBe(true);
        act(() => { vi.advanceTimersByTime(100); });
        expect(stillShown()).toBe(false);
    });

    it('stays held while the focus rests on it, when it is replaced meanwhile', () => {
        render(0);
        const card = host!.querySelector('.status-toast')!;
        act(() => { card.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
        render(1);
        act(() => { vi.advanceTimersByTime(5000); });
        expect(stillShown()).toBe(true);
        act(() => { card.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })); });
        act(() => { vi.advanceTimersByTime(999); });
        expect(stillShown()).toBe(true);
        act(() => { vi.advanceTimersByTime(1); });
        expect(stillShown()).toBe(false);
    });
});
