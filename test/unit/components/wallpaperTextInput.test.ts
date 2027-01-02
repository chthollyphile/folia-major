// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useWallpaperTextInput } from '@/components/app/wallpaper-text-input/useWallpaperTextInput';
import type { WallpaperTextInputApi, WallpaperTextInputEvent } from '@/types/wallpaperTextInput';

// test/unit/components/wallpaperTextInput.test.ts
// The page-side session of the wallpaper typing window: a focused text field opens one, a change
// from the window lands in the real input, Enter/Escape are replayed for the page, focus moving on
// closes it, and leaving wallpaper mode restores every field it hid. The bridge is faked; no
// Electron process is involved.

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

interface Harness {
    root: Root;
    api: {
        open: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
        reposition: ReturnType<typeof vi.fn>;
        onEvent: ReturnType<typeof vi.fn>;
    };
    emit: (event: WallpaperTextInputEvent) => void;
}

const mounted: Root[] = [];

function renderProbe(
    mode: boolean,
    children: React.ReactNode = null,
    electron: { platform?: string; isLinuxX11?: boolean } = {},
): Harness {
    const listeners: Array<(event: WallpaperTextInputEvent) => void> = [];
    let sessionId = 1;
    const api = {
        open: vi.fn(async () => ({ sessionId: sessionId++ })),
        close: vi.fn(async () => true),
        reposition: vi.fn(),
        onEvent: vi.fn((callback: (event: WallpaperTextInputEvent) => void) => {
            listeners.push(callback);
            return () => {
                const index = listeners.indexOf(callback);
                if (index >= 0) listeners.splice(index, 1);
            };
        }),
    };
    (window as unknown as { electron: { wallpaperTextInput: WallpaperTextInputApi } & typeof electron }).electron = {
        wallpaperTextInput: api,
        ...electron,
    };
    const emit = (event: WallpaperTextInputEvent) => {
        for (const listener of [...listeners]) listener(event);
    };

    const Probe: React.FC = () => {
        useWallpaperTextInput(mode);
        return children;
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push(root);
    act(() => {
        root.render(React.createElement(Probe));
    });
    return { root, api, emit };
}

function rect(width = 180, height = 24): DOMRect {
    return { left: 20, top: 30, width, height, right: 20 + width, bottom: 30 + height, x: 20, y: 30, toJSON: () => ({}) } as DOMRect;
}

function stubBox(input: HTMLInputElement): void {
    input.getBoundingClientRect = () => rect();
    Object.defineProperty(input, 'clientWidth', { value: 172, configurable: true });
    Object.defineProperty(input, 'clientHeight', { value: 20, configurable: true });
    Object.defineProperty(input, 'clientLeft', { value: 1, configurable: true });
    Object.defineProperty(input, 'clientTop', { value: 1, configurable: true });
}

function makeInput(value = ''): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'search';
    input.value = value;
    input.style.fontSize = '16px';
    input.style.padding = '4px';
    stubBox(input);
    document.body.appendChild(input);
    return input;
}

const settle = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

afterEach(async () => {
    for (const root of mounted.splice(0)) {
        await act(async () => root.unmount());
    }
    document.body.replaceChildren();
    delete (window as unknown as { electron?: unknown }).electron;
    vi.useRealTimers();
});

describe('the wallpaper typing window session in the page', () => {
    it('opens for a focused text field and mirrors the window value into it', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();

        expect(harness.api.open).toHaveBeenCalledTimes(1);
        expect(harness.api.open.mock.calls[0][0]).toMatchObject({
            value: '',
            multiline: false,
        });
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);

        act(() => harness.emit({ sessionId: 1, kind: 'value', value: 'hello', selectionStart: 5, selectionEnd: 5 }));

        expect(input.value).toBe('hello');
        expect(input.selectionStart).toBe(5);
    });

    it('replays Enter into the page and restores the field', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        const onKeyDown = vi.fn();
        input.addEventListener('keydown', onKeyDown);
        await act(async () => input.focus());
        await settle();

        act(() => harness.emit({ sessionId: 1, kind: 'action', action: 'submit', value: 'hello' }));

        expect(input.value).toBe('hello');
        expect(onKeyDown).toHaveBeenCalledTimes(1);
        expect(onKeyDown.mock.calls[0][0]).toMatchObject({ key: 'Enter' });
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
    });

    it('switches to the next field without closing the window in between', async () => {
        const harness = renderProbe(true);
        const first = makeInput('one');
        const second = makeInput('two');
        await act(async () => first.focus());
        await settle();
        await act(async () => second.focus());
        await settle();

        expect(first.classList.contains('wallpaper-text-input-source')).toBe(false);
        expect(second.classList.contains('wallpaper-text-input-source')).toBe(true);
        expect(harness.api.close).not.toHaveBeenCalled();
    });

    it('reopens the window when the still-focused field is clicked after a session ended', async () => {
        const harness = renderProbe(true);
        const input = makeInput('hello');
        await act(async () => input.focus());
        await settle();
        expect(harness.api.open).toHaveBeenCalledTimes(1);
        act(() => harness.emit({ sessionId: 1, kind: 'action', action: 'submit', value: 'hello' }));
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);

        // The field is still document.activeElement, so clicking it fires no focusin. The caret
        // has already moved by the time the release arrives; the new session starts with it.
        input.setSelectionRange(1, 1);
        await act(async () => input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
        await settle();

        expect(harness.api.open).toHaveBeenCalledTimes(2);
        expect(harness.api.open.mock.calls[1][0]).toMatchObject({ selectionStart: 1, selectionEnd: 1 });
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);
    });

    it('follows the field when it moves or resizes while the session is open', async () => {
        vi.useFakeTimers();
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();

        // What a focus animation or an inner scroll does: the box moves without a window resize.
        input.getBoundingClientRect = () => ({
            left: 50,
            top: 60,
            width: 300,
            height: 40,
            right: 350,
            bottom: 100,
            x: 50,
            y: 60,
            toJSON: () => ({}),
        }) as DOMRect;
        Object.defineProperty(input, 'clientWidth', { value: 290, configurable: true });
        Object.defineProperty(input, 'clientHeight', { value: 32, configurable: true });
        await act(async () => {
            vi.advanceTimersByTime(100);
        });

        expect(harness.api.reposition).toHaveBeenCalledWith({
            sessionId: 1,
            rect: { left: 55, top: 65, width: 282, height: 24 },
        });
    });

    it('closes the session when the field leaves the page', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();

        input.remove();
        await act(async () => new Promise(resolve => setTimeout(resolve, 0)));

        expect(harness.api.close).toHaveBeenCalledWith(1);
    });

    it('restores the field when the window reports failed or closed', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);

        act(() => harness.emit({ sessionId: 1, kind: 'action', action: 'failed', value: null }));
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);

        // The field is still focused; a click is what opens the next window.
        await act(async () => input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
        await settle();
        act(() => harness.emit({ sessionId: 2, kind: 'action', action: 'closed', value: null }));
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
    });

    it('closes the session when the window layout changes', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });

        expect(harness.api.close).toHaveBeenCalledWith(1);
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
    });

    it('closes a session whose open answer arrives after another field took over', async () => {
        const harness = renderProbe(true);
        let resolveFirst: (value: { sessionId: number }) => void = () => undefined;
        const firstAnswer = new Promise<{ sessionId: number }>(resolve => {
            resolveFirst = resolve;
        });
        harness.api.open.mockReturnValueOnce(firstAnswer);
        harness.api.open.mockResolvedValue({ sessionId: 2 });
        const first = makeInput('one');
        const second = makeInput('two');

        await act(async () => first.focus());
        await settle();
        await act(async () => second.focus());
        await settle();
        resolveFirst({ sessionId: 1 });
        await settle();

        expect(harness.api.close).toHaveBeenCalledWith(1);
    });

    it('keeps the session when the field fires focusout as the typing window takes the focus', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);

        // What Chromium does when another window takes the focus: focusout fires, but the field
        // stays the document's activeElement.
        await act(async () => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        await settle();

        expect(harness.api.close).not.toHaveBeenCalled();
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);
    });

    it('restores the field when the focus moves out of it', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        const button = document.createElement('button');
        document.body.appendChild(button);
        await act(async () => input.focus());
        await settle();
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);

        await act(async () => button.focus());
        await settle();

        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
        expect(harness.api.close).toHaveBeenCalledWith(1);
    });

    it('stays off on Wayland, where a top-level window cannot be placed over the field', async () => {
        const harness = renderProbe(true, null, { platform: 'linux', isLinuxX11: false });
        const input = makeInput();
        await act(async () => input.focus());
        await settle();

        expect(harness.api.open).not.toHaveBeenCalled();
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
    });

    it('does nothing outside wallpaper mode', async () => {
        const harness = renderProbe(false);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();
        expect(harness.api.open).not.toHaveBeenCalled();
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
    });

    it('closes and restores when wallpaper mode is switched off', async () => {
        const harness = renderProbe(true);
        const input = makeInput();
        await act(async () => input.focus());
        await settle();
        expect(harness.api.open).toHaveBeenCalledTimes(1);

        act(() => harness.root.render(React.createElement(() => {
            useWallpaperTextInput(false);
            return null;
        })));
        await settle();

        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
        expect(harness.api.close).toHaveBeenCalledWith(1);
    });

    it('keeps a controlled React input in sync with the window', async () => {
        const Controlled: React.FC = () => {
            const [value, setValue] = useState('');
            return React.createElement(
                'div',
                null,
                React.createElement('input', {
                    'aria-label': 'controlled',
                    value,
                    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.target.value),
                }),
                React.createElement('output', null, value),
            );
        };
        const harness = renderProbe(true, React.createElement(Controlled));
        const input = document.querySelector<HTMLInputElement>('input[aria-label="controlled"]');
        expect(input).not.toBeNull();
        stubBox(input as HTMLInputElement);

        await act(async () => (input as HTMLInputElement).focus());
        await settle();
        expect(harness.api.open).toHaveBeenCalledTimes(1);

        act(() => harness.emit({ sessionId: 1, kind: 'value', value: 'typed', selectionStart: 5, selectionEnd: 5 }));

        expect((input as HTMLInputElement).value).toBe('typed');
        expect(document.querySelector('output')?.textContent).toBe('typed');
    });
});
