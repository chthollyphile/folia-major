import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/electron/wallpaperTextInputOverlay.test.ts
// Locks down the wallpaper typing window (electron/wallpaper/textInputOverlay.cjs): the screen
// geometry it opens at, the bounds it accepts from the page, and the session lifecycle - a text
// field's window takes the keyboard, mirrors changes into the page, and is always destroyed with
// the session (a field that went away must not leave an input floating over the desktop). The
// window factory, the owner and the displays are injected, so no Electron host is needed.

const require = createRequire(import.meta.url);
const {
    computeTextInputOverlayBounds,
    createTextInputOverlay,
    normaliseSelection,
    normaliseTextInputOpenRequest,
    pickWorkArea,
} = require('../../../electron/wallpaper/textInputOverlay.cjs') as {
    computeTextInputOverlayBounds: (input: BoundsInput) => Rect;
    createTextInputOverlay: (options: ControllerOptions) => Controller;
    normaliseSelection: (value: unknown, length: number) => number | null;
    normaliseTextInputOpenRequest: (payload: unknown) => NormalisedRequest | null;
    pickWorkArea: (rect: Rect, workAreas: Rect[]) => Rect;
};

interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface BoundsInput {
    contentBounds: { x: number; y: number; width: number; height: number };
    rect: { left: number; top: number; width: number; height: number };
    zoom: number;
    workAreas: Rect[];
}

interface NormalisedRequest {
    rect: { left: number; top: number; width: number; height: number };
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
    multiline: boolean;
    maxLength: number | null;
    placeholder: string;
    placeholderColor: string;
    placeholderOpacity: number;
    ariaLabel: string;
    fontFaceCss: string;
    style: Record<string, string | number>;
}

interface FakeWindow extends EventEmitter {
    webContents: EventEmitter & {
        id: number;
        send: ReturnType<typeof vi.fn>;
        focus: ReturnType<typeof vi.fn>;
        getZoomFactor: () => number;
        isDestroyed: () => boolean;
    };
    getContentBounds: () => Rect;
    setBounds: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    isFocused: () => boolean;
    hide: ReturnType<typeof vi.fn>;
    destroy: () => void;
    isDestroyed: () => boolean;
}

interface ControllerOptions {
    getMainWindow: () => FakeWindow | null;
    createOverlayWindow: (bounds: Rect) => FakeWindow;
    getWorkAreas: () => Rect[];
    isWallpaperModeEnabled?: () => boolean;
    isWindowPositioningSupported?: () => boolean;
    logWarn?: (...args: unknown[]) => void;
}

interface Controller {
    open: (payload: unknown, sender: { id: number }) => { sessionId: number } | null;
    closeFromOwner: (sessionId: number, sender: { id: number }) => boolean;
    reposition: (payload: unknown, sender: { id: number }) => boolean;
    handleOverlayMessage: (message: unknown) => void;
    isOverlaySender: (sender: { id: number } | null) => boolean;
    hasSession: () => boolean;
    dispose: () => void;
}

function createFakeWindow(id: number, acceptFocus = true): FakeWindow {
    const win = new EventEmitter() as FakeWindow;
    let destroyed = false;
    let focused = false;
    win.webContents = Object.assign(new EventEmitter(), {
        id,
        send: vi.fn(),
        // Focusing the page does not make the window the foreground window; only win.focus() does.
        focus: vi.fn(),
        getZoomFactor: () => 1,
        isDestroyed: () => destroyed,
    });
    win.getContentBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 });
    win.setBounds = vi.fn();
    win.show = vi.fn(() => {
        focused = acceptFocus;
    });
    win.focus = vi.fn(() => {
        focused = acceptFocus;
    });
    win.isFocused = () => focused;
    win.hide = vi.fn(() => {
        focused = false;
    });
    win.destroy = vi.fn(() => {
        destroyed = true;
        win.emit('closed');
    });
    win.isDestroyed = () => destroyed;
    return win;
}

function createHarness(options: { wallpaperMode?: boolean; acceptFocus?: boolean; positioningSupported?: boolean } = {}) {
    const owner = createFakeWindow(1);
    const overlay = createFakeWindow(2, options.acceptFocus !== false);
    const createOverlayWindow = vi.fn(() => overlay);
    const logWarn = vi.fn();
    const controller = createTextInputOverlay({
        getMainWindow: () => owner,
        createOverlayWindow,
        getWorkAreas: () => [{ x: 0, y: 0, width: 1920, height: 1040 }],
        isWallpaperModeEnabled: () => options.wallpaperMode !== false,
        isWindowPositioningSupported: () => options.positioningSupported !== false,
        logWarn,
    });
    const sentToOwner = () => owner.webContents.send.mock.calls.map(call => call[1] as Record<string, unknown>);
    const sentToOverlay = () => overlay.webContents.send.mock.calls.map(call => call[1] as Record<string, unknown>);
    return { owner, overlay, createOverlayWindow, controller, logWarn, sentToOwner, sentToOverlay };
}

const request = {
    rect: { left: 100, top: 200, width: 300, height: 40 },
    value: 'hello',
    selectionStart: 2,
    selectionEnd: 5,
    multiline: false,
    maxLength: 80,
    placeholder: 'Search',
    placeholderColor: 'rgb(1, 2, 3)',
    placeholderOpacity: 0.4,
    ariaLabel: 'Search',
    fontFaceCss: '@font-face { font-family: Test; src: url(test.woff2) }',
    style: { fontFamily: 'Test, sans-serif', fontSize: 16, color: 'rgb(9, 9, 9)' },
};

describe('wallpaper typing window geometry', () => {
    it('puts the window exactly on the field content box, scaled by the page zoom', () => {
        expect(computeTextInputOverlayBounds({
            contentBounds: { x: 100, y: 50, width: 1920, height: 1080 },
            rect: { left: 10, top: 20, width: 200, height: 30 },
            zoom: 1.5,
            workAreas: [{ x: 0, y: 0, width: 1920, height: 1040 }],
        })).toEqual({ x: 115, y: 80, width: 300, height: 45 });
    });

    it('keeps a field that runs past the work area inside it', () => {
        const bounds = computeTextInputOverlayBounds({
            contentBounds: { x: 0, y: 0, width: 800, height: 600 },
            rect: { left: 700, top: 10, width: 300, height: 20 },
            zoom: 1,
            workAreas: [{ x: 0, y: 0, width: 800, height: 600 }],
        });
        expect(bounds.x).toBe(500);
        expect(bounds.width).toBe(300);
    });

    it('moves the window inside the work area when the field starts beyond its edge', () => {
        const bounds = computeTextInputOverlayBounds({
            contentBounds: { x: -50, y: 0, width: 1920, height: 1080 },
            rect: { left: 0, top: 0, width: 100, height: 20 },
            zoom: 1,
            workAreas: [{ x: 0, y: 0, width: 1920, height: 1040 }],
        });
        expect(bounds.x).toBe(0);
    });

    it('keeps a minimum box for a collapsed field', () => {
        const bounds = computeTextInputOverlayBounds({
            contentBounds: { x: 0, y: 0, width: 1920, height: 1080 },
            rect: { left: 5, top: 5, width: 1, height: 1 },
            zoom: 1,
            workAreas: [{ x: 0, y: 0, width: 1920, height: 1040 }],
        });
        expect(bounds.width).toBeGreaterThan(1);
        expect(bounds.height).toBeGreaterThan(1);
    });

    it('falls back to the first display when no work area intersects the field', () => {
        const workAreas = [{ x: 0, y: 0, width: 800, height: 600 }, { x: 1000, y: 0, width: 800, height: 600 }];
        expect(pickWorkArea({ x: 5000, y: 5000, width: 10, height: 10 }, workAreas)).toEqual(workAreas[0]);
    });
});

describe('what the page is allowed to open a typing window with', () => {
    it('accepts a normal request and keeps the field selection', () => {
        const normalised = normaliseTextInputOpenRequest(request);
        expect(normalised).not.toBeNull();
        expect(normalised?.value).toBe('hello');
        expect(normalised?.selectionStart).toBe(2);
        expect(normalised?.selectionEnd).toBe(5);
        expect(normalised?.style.fontFamily).toBe('Test, sans-serif');
        expect(normalised?.style.fontSize).toBe(16);
    });

    it('rejects a payload without a usable field box', () => {
        expect(normaliseTextInputOpenRequest(null)).toBeNull();
        expect(normaliseTextInputOpenRequest({ ...request, rect: null })).toBeNull();
        expect(normaliseTextInputOpenRequest({ ...request, rect: { left: 0, top: 0, width: 0, height: 10 } })).toBeNull();
        expect(normaliseTextInputOpenRequest({ ...request, rect: { left: 0, top: 0, width: 10, height: Number.NaN } })).toBeNull();
    });

    it('refuses a value it would have to truncate on the way back into the field', () => {
        expect(normaliseTextInputOpenRequest({ ...request, value: 'x'.repeat(30000) })).toBeNull();
    });

    it('clamps the selection and the maximum length to what the window can hold', () => {
        const normalised = normaliseTextInputOpenRequest({
            ...request,
            selectionStart: 99999,
            selectionEnd: -5,
            maxLength: 99999,
        });
        expect(normalised?.selectionStart).toBe(5);
        expect(normalised?.selectionEnd).toBe(0);
        expect(normalised?.maxLength).toBe(20000);
        expect(normalised?.placeholderOpacity).toBe(0.4);
    });

    it('fills in safe defaults for missing style values', () => {
        const normalised = normaliseTextInputOpenRequest({ ...request, style: { fontSize: -1 } });
        expect(normalised?.style.fontFamily).toBe('system-ui, sans-serif');
        expect(normalised?.style.fontSize).toBe(16);
        expect(normalised?.style.color).toBe('#000000');
        expect(normalised?.placeholderColor).toBe('rgb(1, 2, 3)');
        expect(normalised?.multiline).toBe(false);
    });

    it('takes a selection only when it is a number', () => {
        expect(normaliseSelection(3, 10)).toBe(3);
        expect(normaliseSelection(30, 10)).toBe(10);
        expect(normaliseSelection(-1, 10)).toBe(0);
        expect(normaliseSelection(null, 10)).toBeNull();
        expect(normaliseSelection('2', 10)).toBeNull();
    });
});

describe('the wallpaper typing window session', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('opens a window at the field, shows it on ready and sends the init it draws with', () => {
        const { owner, overlay, createOverlayWindow, controller, sentToOverlay } = createHarness();
        const answer = controller.open(request, owner.webContents);

        expect(answer).toEqual({ sessionId: 1 });
        expect(createOverlayWindow).toHaveBeenCalledWith({ x: 100, y: 200, width: 300, height: 40 });
        expect(overlay.show).not.toHaveBeenCalled();

        controller.handleOverlayMessage({ kind: 'ready' });

        expect(overlay.show).toHaveBeenCalledTimes(1);
        expect(overlay.focus).toHaveBeenCalledTimes(1);
        const init = sentToOverlay()[0];
        expect(init).toMatchObject({ sessionId: 1, value: 'hello', selectionStart: 2, selectionEnd: 5, scale: 1 });
        expect(init.style).toMatchObject({ fontFamily: 'Test, sans-serif', fontSize: 16 });
        expect(controller.hasSession()).toBe(true);
    });

    it('mirrors every change into the page', () => {
        const { owner, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        controller.handleOverlayMessage({
            kind: 'changed',
            sessionId: 1,
            value: 'hello!',
            selectionStart: 6,
            selectionEnd: 6,
        });
        expect(sentToOwner()).toEqual([{
            sessionId: 1,
            kind: 'value',
            value: 'hello!',
            selectionStart: 6,
            selectionEnd: 6,
        }]);
    });

    it('Ends the session on Enter and destroys the window', () => {
        const { owner, overlay, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        controller.handleOverlayMessage({
            kind: 'commit',
            sessionId: 1,
            action: 'submit',
            value: 'hello!',
            selectionStart: 6,
            selectionEnd: 6,
        });

        expect(sentToOwner().at(-1)).toMatchObject({ kind: 'action', action: 'submit', value: 'hello!' });
        expect(overlay.destroy).toHaveBeenCalledTimes(1);
        expect(controller.hasSession()).toBe(false);
    });

    it('ignores messages from a session that is no longer current', () => {
        const { owner, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        sentToOwner().length = 0;
        controller.handleOverlayMessage({ kind: 'changed', sessionId: 99, value: 'stale' });
        controller.handleOverlayMessage({ kind: 'commit', sessionId: 99, action: 'submit', value: 'stale' });
        expect(sentToOwner()).toEqual([]);
        expect(controller.hasSession()).toBe(true);
    });

    it('closes only the session its own page names, so a late answer cannot close the next field', () => {
        const { owner, overlay, controller } = createHarness();
        controller.open(request, owner.webContents);
        expect(controller.closeFromOwner(99, owner.webContents)).toBe(false);
        expect(controller.closeFromOwner(1, { id: 3 })).toBe(false);
        expect(overlay.destroy).not.toHaveBeenCalled();
        expect(controller.closeFromOwner(1, owner.webContents)).toBe(true);
        expect(overlay.destroy).toHaveBeenCalledTimes(1);
        expect(controller.hasSession()).toBe(false);
    });

    it('moves the window with the field while the session is open, and only then', () => {
        const { owner, overlay, controller } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        overlay.setBounds.mockClear();

        expect(controller.reposition({
            sessionId: 1,
            rect: { left: 220, top: 210, width: 420, height: 40 },
        }, owner.webContents)).toBe(true);
        expect(overlay.setBounds).toHaveBeenCalledWith({ x: 220, y: 210, width: 420, height: 40 }, false);

        expect(controller.reposition({
            sessionId: 99,
            rect: { left: 1, top: 1, width: 10, height: 10 },
        }, owner.webContents)).toBe(false);
        expect(controller.reposition({
            sessionId: 1,
            rect: { left: 1, top: 1, width: 10, height: 10 },
        }, { id: 3 })).toBe(false);
    });

    it('re-initialises a typing window that reloaded instead of leaving it empty', () => {
        const { owner, overlay, controller, sentToOverlay } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        controller.handleOverlayMessage({ kind: 'ready' });
        expect(overlay.destroy).not.toHaveBeenCalled();
        expect(sentToOverlay().filter(entry => entry.sessionId === 1)).toHaveLength(2);
    });

    it('ends the session without writing back a change too long to mirror', () => {
        const { owner, overlay, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        sentToOwner().length = 0;
        controller.handleOverlayMessage({
            kind: 'changed',
            sessionId: 1,
            value: 'x'.repeat(30000),
            selectionStart: 30000,
            selectionEnd: 30000,
        });
        expect(sentToOwner()).toEqual([{ sessionId: 1, kind: 'action', action: 'failed', value: 'hello' }]);
        expect(overlay.destroy).toHaveBeenCalledTimes(1);
        expect(controller.hasSession()).toBe(false);
    });

    it('ignores a blur from the window it just replaced, but closes on the next real one', () => {
        vi.useFakeTimers();
        const { owner, overlay, controller } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        controller.open({ ...request, value: 'next' }, owner.webContents);
        overlay.emit('blur');
        expect(controller.hasSession()).toBe(true);

        vi.advanceTimersByTime(300);
        overlay.emit('blur');
        expect(controller.hasSession()).toBe(false);
    });

    it('reuses the open window for the next field and starts a fresh session', () => {
        const { owner, overlay, createOverlayWindow, controller, sentToOverlay } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        const second = controller.open({ ...request, value: 'next' }, owner.webContents);
        expect(second).toEqual({ sessionId: 2 });
        expect(createOverlayWindow).toHaveBeenCalledTimes(1);
        expect(overlay.setBounds).toHaveBeenCalled();
        expect(sentToOverlay().at(-1)).toMatchObject({ sessionId: 2, value: 'next' });
    });

    it('closes the window when it cannot take the keyboard focus', () => {
        vi.useFakeTimers();
        const { owner, overlay, controller, sentToOwner } = createHarness({ acceptFocus: false });
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        vi.advanceTimersByTime(1200);
        expect(sentToOwner().at(-1)).toMatchObject({ kind: 'action', action: 'failed' });
        expect(overlay.destroy).toHaveBeenCalledTimes(1);
        expect(controller.hasSession()).toBe(false);
    });

    it('fails the session when the window never becomes ready', () => {
        vi.useFakeTimers();
        const { owner, overlay, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        vi.advanceTimersByTime(3000);
        expect(sentToOwner().at(-1)).toMatchObject({ kind: 'action', action: 'failed' });
        expect(overlay.destroy).toHaveBeenCalledTimes(1);
        expect(controller.hasSession()).toBe(false);
    });

    it('restores the page when the window closes by itself', () => {
        const { owner, overlay, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        overlay.destroy();
        expect(sentToOwner().at(-1)).toMatchObject({ kind: 'action', action: 'closed' });
        expect(controller.hasSession()).toBe(false);
    });

    it('ends the session when the page window loses focus or goes away', () => {
        const { owner, overlay, controller, sentToOwner } = createHarness();
        controller.open(request, owner.webContents);
        controller.handleOverlayMessage({ kind: 'ready' });
        owner.emit('hide');
        expect(overlay.destroy).toHaveBeenCalledTimes(1);
        expect(sentToOwner().at(-1)).toMatchObject({ kind: 'action', action: 'closed' });
    });

    it('refuses to open outside wallpaper mode or from a window that is not the owner', () => {
        const off = createHarness({ wallpaperMode: false });
        expect(off.controller.open(request, off.owner.webContents)).toBeNull();
        expect(off.createOverlayWindow).not.toHaveBeenCalled();

        const { controller } = createHarness();
        expect(controller.open(request, { id: 7 })).toBeNull();
    });

    it('refuses to open where the platform cannot place the window over the field', () => {
        const wayland = createHarness({ positioningSupported: false });
        expect(wayland.controller.open(request, wayland.owner.webContents)).toBeNull();
        expect(wayland.createOverlayWindow).not.toHaveBeenCalled();
    });

    it('only treats the typing window as the sender of overlay messages', () => {
        const { owner, overlay, controller } = createHarness();
        controller.open(request, owner.webContents);
        expect(controller.isOverlaySender(overlay.webContents)).toBe(true);
        expect(controller.isOverlaySender(owner.webContents)).toBe(false);
        expect(controller.isOverlaySender(null)).toBe(false);
    });
});
