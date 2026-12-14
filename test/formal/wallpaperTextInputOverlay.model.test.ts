import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { describe, expect, it, vi } from 'vitest';
import { explore, type FormalAction } from './explorer';

// test/formal/wallpaperTextInputOverlay.model.test.ts
// 壁纸模式输入浮窗的会话状态机（electron/wallpaper/textInputOverlay.cjs）的有界穷举模型：开窗、页面报 ready、
// 输入变化、Enter/Escape/切窗结束、页面主动关闭、窗口自己被关、页面窗口隐藏、超时、换字段复用窗口，这些动作的
// 所有交错。要保证的是：有会话就一定有窗口、没有会话就一点不留（不会在桌面上留下看不见的输入层）；窗口要等
// 页面 ready 才显示；会话结束只按自己的 id 回报，过期 id 的消息不改状态；没 ready 时一定有超时兜着。

const require = createRequire(import.meta.url);
const { createTextInputOverlay } = require('../../electron/wallpaper/textInputOverlay.cjs') as {
    createTextInputOverlay: (options: ControllerOptions) => Controller;
};

interface Bounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface WebContents extends EventEmitter {
    id: number;
    send: (channel: string, payload: Record<string, unknown>) => void;
    focus: () => void;
    getZoomFactor: () => number;
    isDestroyed: () => boolean;
    isCrashed: () => boolean;
}

interface FakeWindow extends EventEmitter {
    webContents: WebContents;
    shown: boolean;
    focused: boolean;
    isDestroyed: () => boolean;
    getContentBounds: () => Bounds;
    setBounds: (bounds: Bounds, animate?: boolean) => void;
    show: () => void;
    focus: () => void;
    isFocused: () => boolean;
    hide: () => void;
    destroy: () => void;
}

interface ControllerOptions {
    getMainWindow: () => FakeWindow | null;
    createOverlayWindow: (bounds: Bounds) => FakeWindow;
    getWorkAreas: () => Bounds[];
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

interface System {
    enabled: boolean;
    ready: boolean;
    owner: FakeWindow;
    overlay: FakeWindow | null;
    /** Every window ever created: a leak means more than one is alive at once. */
    windows: FakeWindow[];
    controller: Controller;
    lastOwnerEvent: { sessionId: number; kind: string; action?: string } | null;
    lastOverlayInit: { sessionId: number } | null;
    lastOpenedId: number | null;
    lastRepositionResult: boolean | null;
    lastStaleCloseAccepted: boolean | null;
    lastStaleRepositionAccepted: boolean | null;
}

interface Observed {
    enabled: boolean;
    ready: boolean;
    hasSession: boolean;
    overlayAlive: boolean;
    overlayShown: boolean;
    aliveWindows: number;
    timers: number;
    lastEvent: string | null;
    lastEventMatchesLatestOpen: boolean | null;
    lastInitMatchesLatestOpen: boolean | null;
    lastRepositionResult: boolean | null;
    lastStaleCloseAccepted: boolean | null;
    lastStaleRepositionAccepted: boolean | null;
}

const REQUEST = {
    rect: { left: 100, top: 200, width: 300, height: 40 },
    value: 'hello',
    selectionStart: 0,
    selectionEnd: 0,
    multiline: false,
    maxLength: null,
    placeholder: '',
    placeholderColor: 'rgb(1, 2, 3)',
    placeholderOpacity: 1,
    ariaLabel: '',
    fontFaceCss: '',
    style: {},
};

function createFakeWindow(id: number): FakeWindow {
    const win = new EventEmitter() as FakeWindow;
    let destroyed = false;
    win.webContents = Object.assign(new EventEmitter(), {
        id,
        send: (_channel: string, payload: Record<string, unknown>) => {
            if (id === 1) {
                const system = (win as unknown as { system?: System }).system;
                if (!system) return;
                system.lastOwnerEvent = payload as unknown as System['lastOwnerEvent'];
            } else {
                const system = (win as unknown as { system?: System }).system;
                if (!system) return;
                system.lastOverlayInit = payload as unknown as System['lastOverlayInit'];
            }
        },
        focus: () => {},
        getZoomFactor: () => 1,
        isDestroyed: () => destroyed,
        isCrashed: () => false,
    });
    win.shown = false;
    win.focused = false;
    win.getContentBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 });
    win.setBounds = () => {};
    win.show = () => {
        win.shown = true;
        win.focused = true;
    };
    win.focus = () => {
        win.focused = true;
    };
    win.isFocused = () => win.focused;
    win.hide = () => {
        win.shown = false;
        win.focused = false;
    };
    win.destroy = () => {
        destroyed = true;
        win.shown = false;
        win.focused = false;
        win.emit('closed');
    };
    win.isDestroyed = () => destroyed;
    return win;
}

function setup(): System {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const owner = createFakeWindow(1);
    const system: System = {
        enabled: true,
        ready: false,
        owner,
        overlay: null,
        windows: [],
        controller: null as unknown as Controller,
        lastOwnerEvent: null,
        lastOverlayInit: null,
        lastOpenedId: null,
        lastRepositionResult: null,
        lastStaleCloseAccepted: null,
        lastStaleRepositionAccepted: null,
    };
    (owner as unknown as { system: System }).system = system;
    system.controller = createTextInputOverlay({
        getMainWindow: () => system.owner,
        createOverlayWindow: () => {
            system.overlay = createFakeWindow(2);
            (system.overlay as unknown as { system: System }).system = system;
            system.windows.push(system.overlay);
            return system.overlay;
        },
        getWorkAreas: () => [{ x: 0, y: 0, width: 1920, height: 1040 }],
        isWallpaperModeEnabled: () => system.enabled,
        isWindowPositioningSupported: () => true,
        logWarn: () => {},
    });
    return system;
}

const currentHasSession = (system: System) => system.controller.hasSession();

const open = (system: System): void => {
    const hadSession = system.controller.hasSession();
    const wasReady = system.ready;
    system.lastOwnerEvent = null;
    system.lastOverlayInit = null;
    system.lastRepositionResult = null;
    const result = system.controller.open(REQUEST, system.owner.webContents);
    if (result) {
        system.lastOpenedId = result.sessionId;
        // A reused window keeps the ready document it already had; a new one starts unready.
        system.ready = hadSession && wasReady;
    }
};

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = [];
    if (system.enabled) list.push({ label: 'open', run: () => open(system) });
    list.push({
        label: system.enabled ? 'disable' : 'enable',
        run: () => {
            system.enabled = !system.enabled;
        },
    });
    const latest = system.lastOpenedId;
    if (latest !== null && currentHasSession(system)) {
        const session = () => latest;
        list.push(
            { label: 'ready', run: () => { system.ready = true; system.controller.handleOverlayMessage({ kind: 'ready' }); } },
            { label: 'changed', run: () => system.controller.handleOverlayMessage({ kind: 'changed', sessionId: session(), value: 'hello!', selectionStart: 6, selectionEnd: 6 }) },
            { label: 'changed stale', run: () => system.controller.handleOverlayMessage({ kind: 'changed', sessionId: session() + 100, value: 'stale', selectionStart: 0, selectionEnd: 0 }) },
            { label: 'submit', run: () => system.controller.handleOverlayMessage({ kind: 'commit', sessionId: session(), action: 'submit', value: 'hello!', selectionStart: 6, selectionEnd: 6 }) },
            { label: 'dismiss', run: () => system.controller.handleOverlayMessage({ kind: 'commit', sessionId: session(), action: 'dismiss', value: 'hello!', selectionStart: 6, selectionEnd: 6 }) },
            { label: 'blur', run: () => system.controller.handleOverlayMessage({ kind: 'commit', sessionId: session(), action: 'blur', value: 'hello!', selectionStart: 6, selectionEnd: 6 }) },
            { label: 'close', run: () => { system.controller.closeFromOwner(session(), system.owner.webContents); } },
            { label: 'close stale', run: () => { system.lastStaleCloseAccepted = system.controller.closeFromOwner(session() + 100, system.owner.webContents); } },
            { label: 'owner hide', run: () => { system.owner.emit('hide'); } },
            { label: 'reposition', run: () => { system.lastRepositionResult = system.controller.reposition({ sessionId: session(), rect: { left: 1, top: 2, width: 30, height: 20 } }, system.owner.webContents); } },
            { label: 'reposition stale', run: () => { system.lastStaleRepositionAccepted = system.controller.reposition({ sessionId: session() + 100, rect: { left: 1, top: 2, width: 30, height: 20 } }, system.owner.webContents); } },
        );
        if (system.overlay && !system.overlay.isDestroyed()) {
            list.push(
                { label: 'overlay closed', run: () => { system.overlay?.destroy(); } },
                { label: 'overlay blur', run: () => { system.overlay?.emit('blur'); } },
            );
        }
    }
    if (vi.getTimerCount() > 0) {
        list.push({ label: 'tick', run: () => { vi.advanceTimersToNextTimer(); } });
    }
    list.push({
        label: 'dispose',
        run: () => {
            system.lastOwnerEvent = null;
            system.lastOverlayInit = null;
            system.controller.dispose();
        },
    });
    return list;
};

const observe = (system: System): Observed => {
    const overlay = system.overlay;
    const event = system.lastOwnerEvent;
    return {
        enabled: system.enabled,
        ready: system.ready,
        hasSession: system.controller.hasSession(),
        overlayAlive: Boolean(overlay && !overlay.isDestroyed()),
        overlayShown: Boolean(overlay && overlay.shown),
        aliveWindows: system.windows.filter(window => !window.isDestroyed()).length,
        timers: vi.getTimerCount(),
        lastEvent: event ? `${event.kind}:${event.action ?? ''}` : null,
        lastEventMatchesLatestOpen: event ? event.sessionId === system.lastOpenedId : null,
        lastInitMatchesLatestOpen: system.lastOverlayInit
            ? system.lastOverlayInit.sessionId === system.lastOpenedId
            : null,
        lastRepositionResult: system.lastRepositionResult,
        lastStaleCloseAccepted: system.lastStaleCloseAccepted,
        lastStaleRepositionAccepted: system.lastStaleRepositionAccepted,
    };
};

describe('formal: wallpaper typing window session', () => {
    it('explores every interleaving of the session lifecycle', async () => {
        const result = await explore<System, Observed>({
            name: 'wallpaper typing window session',
            setup,
            teardown: (system) => {
                system.controller.dispose();
                vi.clearAllTimers();
            },
            actions,
            observe,
            transitions: {
                'stale change keeps the last event': (before, label, after) => (
                    label === 'changed stale' && before.lastEvent !== after.lastEvent
                        ? 'a stale change reached the page'
                        : null
                ),
                'stale close leaves the session': (before, label, after) => (
                    label === 'close stale' && before.hasSession && !after.hasSession
                        ? 'a stale close ended the current session'
                        : null
                ),
                'stale reposition leaves the session': (before, label, after) => (
                    label === 'reposition stale' && before.hasSession && !after.hasSession
                        ? 'a stale reposition ended the current session'
                        : null
                ),
            },
            invariants: {
                atMostOneWindow: observed => (
                    observed.aliveWindows > 1
                        ? `${observed.aliveWindows} typing windows are alive at once`
                        : null
                ),
                sessionOwnsExactlyOneWindow: observed => (
                    observed.hasSession === (observed.aliveWindows === 1)
                        ? null
                        : `hasSession=${observed.hasSession} but aliveWindows=${observed.aliveWindows}`
                ),
                noHiddenWindow: observed => (
                    !observed.hasSession && observed.overlayShown
                        ? 'a window is visible without a session'
                        : null
                ),
                shownOnlyWhenReady: observed => (
                    observed.overlayShown && !observed.ready
                        ? 'the typing window is visible before its page is ready'
                        : null
                ),
                staleClosesAreRejected: observed => (
                    observed.lastStaleCloseAccepted === true
                        ? 'a stale close was accepted'
                        : null
                ),
                staleRepositionsAreRejected: observed => (
                    observed.lastStaleRepositionAccepted === true
                        ? 'a stale reposition was accepted'
                        : null
                ),
                eventsBelongToTheLatestOpen: observed => (
                    observed.lastEvent !== null && observed.lastEventMatchesLatestOpen === false
                        ? `the last page event is not for session ${String(observed.lastEvent)}`
                        : null
                ),
                initsBelongToTheLatestOpen: observed => (
                    observed.hasSession && observed.lastInitMatchesLatestOpen === false
                        ? 'the typing window was initialised for another session'
                        : null
                ),
                valuesOnlyWhileASessionIsOpen: observed => (
                    observed.lastEvent?.startsWith('value:') && !observed.hasSession
                        ? 'a value was sent to the page with no session open'
                        : null
                ),
                noTimersAfterTheSession: observed => (
                    !observed.hasSession && observed.timers !== 0
                        ? `${observed.timers} timers left after the session ended`
                        : null
                ),
                aWindowWaitingForReadyHasATimeout: observed => (
                    observed.hasSession && !observed.overlayShown && observed.timers === 0
                        ? 'the window is waiting for ready with no timeout'
                        : null
                ),
            },
            maxDepth: 10,
        });
        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(10);
    });
});
