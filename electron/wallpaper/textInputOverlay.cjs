'use strict';

// electron/wallpaper/textInputOverlay.cjs
// The typing window wallpaper mode opens at a text field.
//
// A wallpaper window is parented under the desktop (WorkerW on Windows, the desktop layer on
// Linux/macOS), so it is never the foreground window: Windows sends it no keyboard messages, and an
// IME needs a real focused window anyway. This module opens a small ordinary window exactly on the
// field instead. It takes the keyboard and the IME, and every change goes back to the page, which
// mirrors it into the real input. The page hides the field's own text while a session is open, so
// only this window draws it (src/components/app/wallpaper-text-input/).
//
// The window is stateless between sessions: one is created per field and destroyed when the session
// ends, so a field that went away can never leave an orphan input on screen. Opening another field
// while one is open reuses the window (a new session id, a fresh init) to avoid a focus round trip.
//
// The pure parts (request validation, screen geometry) are exported for unit tests; the window and
// IPC wiring is injected so those tests need no Electron.

const { createSenderGuardedHandler } = require('../ipcAccessGuard.cjs');

const MIN_OVERLAY_WIDTH = 24;
const MIN_OVERLAY_HEIGHT = 12;
const MAX_VALUE_LENGTH = 20000;
const MAX_STYLE_VALUE_LENGTH = 256;
const MAX_FONT_FACE_CSS_LENGTH = 512 * 1024;
const MAX_PLACEHOLDER_LENGTH = 500;
const MAX_ARIA_LABEL_LENGTH = 200;
const MAX_FONT_SIZE = 512;
const MAX_ZOOM = 8;
const READY_TIMEOUT_MS = 3000;
const FOCUS_RETRY_MS = 80;
// If the window is visible but could not take the keyboard, it must go away again: typing then
// lands in whatever window still has the focus (the desktop, another app). The deadline is long
// enough for the click-the-window fallback, short enough that a refused focus cannot swallow keys
// meant for another app for long.
const FOCUS_DEADLINE_MS = 1200;
// A session opened while the previous window is still closing (switching fields) must not be torn
// down by the old window's late blur.
const BLUR_GUARD_MS = 250;
const FALLBACK_PLACEHOLDER_COLOR = 'rgba(128, 128, 128, 0.8)';
const FALLBACK_TEXT_COLOR = '#000000';
const FALLBACK_FONT_FAMILY = 'system-ui, sans-serif';

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const textOf = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

const styleText = (source, key, fallback, max = MAX_STYLE_VALUE_LENGTH) => (
    typeof source?.[key] === 'string' && source[key].length > 0
        ? source[key].slice(0, max)
        : fallback
);

function normaliseStyle(style) {
    const source = style && typeof style === 'object' ? style : {};
    const fontSize = isFiniteNumber(source.fontSize) && source.fontSize > 0
        ? Math.min(source.fontSize, MAX_FONT_SIZE)
        : 16;
    return {
        fontFamily: styleText(source, 'fontFamily', FALLBACK_FONT_FAMILY),
        fontSize,
        fontWeight: styleText(source, 'fontWeight', '400'),
        fontStyle: styleText(source, 'fontStyle', 'normal'),
        lineHeight: styleText(source, 'lineHeight', 'normal'),
        letterSpacing: styleText(source, 'letterSpacing', 'normal'),
        wordSpacing: styleText(source, 'wordSpacing', 'normal'),
        textAlign: styleText(source, 'textAlign', 'start'),
        textTransform: styleText(source, 'textTransform', 'none'),
        direction: styleText(source, 'direction', 'ltr'),
        textIndent: styleText(source, 'textIndent', '0px'),
        color: styleText(source, 'color', FALLBACK_TEXT_COLOR),
    };
}

/** A caret offset the page reported; null means "not given". */
function normaliseSelection(value, length) {
    return isFiniteNumber(value) ? clamp(Math.trunc(value), 0, length) : null;
}

/** A placeholder's computed opacity; the field's dimming must survive into the typing window. */
function normaliseOpacity(value) {
    return isFiniteNumber(value) ? clamp(value, 0, 1) : 1;
}

/** A field's content box; anything that is not a usable box is null. */
function normaliseRect(value) {
    if (!value || typeof value !== 'object') return null;
    if (![value.left, value.top, value.width, value.height].every(isFiniteNumber)) return null;
    if (!(value.width >= 1) || !(value.height >= 1)) return null;
    if (value.width > 20000 || value.height > 20000) return null;
    if (Math.abs(value.left) > 100000 || Math.abs(value.top) > 100000) return null;
    return { left: value.left, top: value.top, width: value.width, height: value.height };
}

/**
 * Validates one `wallpaper-text-input-open` payload into what the controller keeps. Anything the
 * renderer could send is bounded here: this is an IPC boundary even though the page is ours.
 * Returns null for a field that has no box to cover, or whose value is too long to mirror: the
 * value is written back into the field on every keystroke, so truncating it here would lose data.
 */
function normaliseTextInputOpenRequest(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const rect = normaliseRect(payload.rect);
    if (!rect) return null;
    const value = typeof payload.value === 'string' ? payload.value : '';
    if (value.length > MAX_VALUE_LENGTH) return null;
    const selectionStart = normaliseSelection(payload.selectionStart, value.length);
    const selectionEnd = normaliseSelection(payload.selectionEnd, value.length);
    const maxLength = isFiniteNumber(payload.maxLength) && payload.maxLength > 0
        ? Math.min(Math.floor(payload.maxLength), MAX_VALUE_LENGTH)
        : null;
    return {
        rect,
        value,
        selectionStart,
        selectionEnd,
        multiline: payload.multiline === true,
        maxLength,
        placeholder: textOf(payload.placeholder, MAX_PLACEHOLDER_LENGTH),
        placeholderColor: styleText(payload, 'placeholderColor', FALLBACK_PLACEHOLDER_COLOR),
        placeholderOpacity: normaliseOpacity(payload.placeholderOpacity),
        ariaLabel: textOf(payload.ariaLabel, MAX_ARIA_LABEL_LENGTH),
        fontFaceCss: textOf(payload.fontFaceCss, MAX_FONT_FACE_CSS_LENGTH),
        style: normaliseStyle(payload.style),
    };
}

/** A field's box changed while a session is open: the window has to follow it. */
function normaliseRepositionRequest(payload) {
    if (!payload || typeof payload !== 'object' || !isFiniteNumber(payload.sessionId)) return null;
    const sessionId = Math.trunc(payload.sessionId);
    if (sessionId < 1) return null;
    const rect = normaliseRect(payload.rect);
    return rect ? { sessionId, rect } : null;
}

const intersectionArea = (a, b) => {
    const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    return width * height;
};

const pickWorkArea = (rect, workAreas) => {
    if (!Array.isArray(workAreas) || workAreas.length === 0) return rect;
    let best = workAreas[0];
    let bestArea = -1;
    for (const workArea of workAreas) {
        const area = intersectionArea(rect, workArea);
        if (area > bestArea) {
            best = workArea;
            bestArea = area;
        }
    }
    return bestArea > 0 ? best : workAreas[0];
};

/**
 * Where the typing window goes: the field's content box, in DIP. The renderer measures in CSS
 * pixels, so every length is multiplied by the page zoom before the window bounds are built. The
 * window is kept inside one display's work area; a field wider than that area is clipped rather
 * than moved, which would take its text out from under the field.
 */
function computeTextInputOverlayBounds({ contentBounds, rect, zoom, workAreas }) {
    const scale = isFiniteNumber(zoom) && zoom > 0 && zoom <= MAX_ZOOM ? zoom : 1;
    const field = {
        x: contentBounds.x + rect.left * scale,
        y: contentBounds.y + rect.top * scale,
        width: Math.max(MIN_OVERLAY_WIDTH, rect.width * scale),
        height: Math.max(MIN_OVERLAY_HEIGHT, rect.height * scale),
    };
    const workArea = pickWorkArea(field, workAreas);
    const width = Math.max(1, Math.min(Math.round(field.width), workArea.width));
    const height = Math.max(1, Math.min(Math.round(field.height), workArea.height));
    return {
        x: clamp(Math.round(field.x), workArea.x, workArea.x + workArea.width - width),
        y: clamp(Math.round(field.y), workArea.y, workArea.y + workArea.height - height),
        width,
        height,
    };
}

function createTextInputOverlay(options) {
    const {
        getMainWindow,
        createOverlayWindow,
        getWorkAreas,
        isWallpaperModeEnabled = () => true,
        // Wayland compositors place top-level windows themselves; a window created at the field's
        // coordinates would land somewhere else and leave the field covered by nothing.
        isWindowPositioningSupported = () => true,
        logWarn = (...args) => console.warn('[WallpaperInput]', ...args),
    } = options;

    let overlayWindow = null;
    let session = null;
    let nextSessionId = 1;
    let readyTimer = null;
    let focusRetryTimer = null;
    let focusDeadlineTimer = null;

    const clearTimers = () => {
        if (readyTimer) {
            clearTimeout(readyTimer);
            readyTimer = null;
        }
        if (focusRetryTimer) {
            clearTimeout(focusRetryTimer);
            focusRetryTimer = null;
        }
        if (focusDeadlineTimer) {
            clearTimeout(focusDeadlineTimer);
            focusDeadlineTimer = null;
        }
    };

    const currentOwner = () => {
        const win = getMainWindow();
        return win && !win.isDestroyed() ? win : null;
    };

    const sendToOwner = (current, event) => {
        const contents = current?.ownerContents;
        if (!contents || contents.isDestroyed()) return false;
        contents.send('wallpaper-text-input-event', event);
        return true;
    };

    const detachOwnerListeners = (current) => {
        for (const { target, event, handler } of current.ownerListeners) {
            try {
                target.removeListener(event, handler);
            } catch {
                // The owner (or its webContents) is already gone.
            }
        }
        current.ownerListeners = [];
    };

    const destroyOverlayWindow = (win) => {
        if (!win || win.isDestroyed()) return;
        // Hide first: hiding the focused window hands the keyboard back to whatever was focused before
        // it, while a window destroyed while focused can leave the desktop without a foreground window.
        try {
            win.hide();
        } catch {
            // Already gone.
        }
        try {
            win.destroy();
        } catch {
            // Already gone.
        }
    };

    /**
     * Ends the current session. `action` is sent to the page before the window goes away so it can
     * restore the field's text and replay Enter/Escape; `null` is for an owner that is itself gone.
     */
    const finish = (action, valueOverride) => {
        const current = session;
        const win = overlayWindow;
        if (!current && !win) return false;
        session = null;
        overlayWindow = null;
        clearTimers();
        if (current) {
            detachOwnerListeners(current);
            if (action) {
                sendToOwner(current, {
                    sessionId: current.id,
                    kind: 'action',
                    action,
                    value: typeof valueOverride === 'string' ? valueOverride : current.value,
                });
            }
        }
        destroyOverlayWindow(win);
        return true;
    };

    const overlayContentsAlive = (win) => Boolean(
        win
        && !win.isDestroyed()
        && win.webContents
        && !win.webContents.isDestroyed()
        && !(typeof win.webContents.isCrashed === 'function' && win.webContents.isCrashed()),
    );

    const sendInit = (current) => {
        const win = overlayWindow;
        if (!win || win.isDestroyed() || session !== current) return false;
        if (!overlayContentsAlive(win)) {
            logWarn('the typing window page went away before it could be initialised');
            finish('failed');
            return false;
        }
        try {
            win.webContents.send('wallpaper-text-input-init', {
                sessionId: current.id,
                scale: current.zoom,
                value: current.value,
                selectionStart: current.selectionStart,
                selectionEnd: current.selectionEnd,
                multiline: current.request.multiline,
                maxLength: current.request.maxLength,
                placeholder: current.request.placeholder,
                placeholderColor: current.request.placeholderColor,
                placeholderOpacity: current.request.placeholderOpacity,
                ariaLabel: current.request.ariaLabel,
                fontFaceCss: current.request.fontFaceCss,
                style: current.request.style,
            });
        } catch (error) {
            logWarn('initialising the typing window failed', error);
            finish('failed');
            return false;
        }
        return true;
    };

    const reveal = (current) => {
        const win = overlayWindow;
        if (!win || win.isDestroyed() || session !== current) return;
        if (!overlayContentsAlive(win)) {
            logWarn('the typing window page went away before it could be shown');
            finish('failed');
            return;
        }
        try {
            win.show();
            win.focus();
            win.webContents.focus();
        } catch (error) {
            logWarn('showing the typing window failed', error);
            finish('failed');
            return;
        }
        if (focusRetryTimer) clearTimeout(focusRetryTimer);
        const retryFocus = () => {
            focusRetryTimer = null;
            if (overlayWindow !== win || session !== current || win.isDestroyed() || win.isFocused()) return;
            // Windows shows the window but may refuse it the foreground while the desktop is active.
            // Keep trying until the deadline; after that the session ends, and clicking the window
            // before then is the fallback.
            try {
                win.focus();
                win.webContents.focus();
            } catch {
                return;
            }
            focusRetryTimer = setTimeout(retryFocus, FOCUS_RETRY_MS * 3);
            if (typeof focusRetryTimer?.unref === 'function') focusRetryTimer.unref();
        };
        focusRetryTimer = setTimeout(retryFocus, FOCUS_RETRY_MS);
        if (typeof focusRetryTimer?.unref === 'function') focusRetryTimer.unref();
        if (focusDeadlineTimer) clearTimeout(focusDeadlineTimer);
        focusDeadlineTimer = setTimeout(() => {
            focusDeadlineTimer = null;
            if (overlayWindow !== win || session !== current || win.isDestroyed()) return;
            if (win.isFocused()) return;
            logWarn('the typing window could not take the keyboard focus');
            finish('failed');
        }, FOCUS_DEADLINE_MS);
        if (typeof focusDeadlineTimer?.unref === 'function') focusDeadlineTimer.unref();
    };

    const armReadyTimeout = (current) => {
        if (readyTimer) clearTimeout(readyTimer);
        readyTimer = setTimeout(() => {
            readyTimer = null;
            if (session !== current || current.ready) return;
            logWarn('the typing window did not become ready');
            finish('failed');
        }, READY_TIMEOUT_MS);
        if (typeof readyTimer?.unref === 'function') readyTimer.unref();
    };

    const handleOverlayGone = (win, action) => {
        if (overlayWindow !== win) return;
        finish(action);
    };

    const attachWindowListeners = (win) => {
        win.once('closed', () => handleOverlayGone(win, 'closed'));
        win.webContents.on('render-process-gone', () => handleOverlayGone(win, 'failed'));
        win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
            if (isMainFrame === false) return;
            logWarn('the typing window failed to load', errorDescription || String(errorCode), validatedUrl);
            handleOverlayGone(win, 'failed');
        });
        // The user switched to another window: the session ends and the text field keeps what was
        // typed. A blur that arrives right after a fresh session was opened belongs to the window
        // being replaced, not to the new field.
        win.on('blur', () => {
            if (overlayWindow !== win || !session) return;
            if (Date.now() < session.blurGuardUntil) return;
            finish('blur');
        });
    };

    const attachOwnerListeners = (owner, current) => {
        const listeners = [];
        const add = (target, event, handler) => {
            target.on(event, handler);
            listeners.push({ target, event, handler });
        };
        const endIfCurrent = action => () => {
            if (session === current) finish(action);
        };
        add(owner, 'hide', endIfCurrent('closed'));
        add(owner, 'minimize', endIfCurrent('closed'));
        // The owner is gone (window rebuild, quit): nothing left to restore, and its webContents is
        // already destroyed, so the action is never sent.
        add(owner, 'closed', endIfCurrent(null));
        add(owner.webContents, 'destroyed', endIfCurrent(null));
        add(owner.webContents, 'render-process-gone', endIfCurrent(null));
        add(owner.webContents, 'did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
            if (isMainFrame === false || isInPlace) return;
            if (session === current) finish('closed');
        });
        current.ownerListeners = listeners;
    };

    const open = (payload, sender) => {
        const owner = currentOwner();
        if (!owner || !sender || sender.id !== owner.webContents.id) return null;
        if (!isWallpaperModeEnabled() || !isWindowPositioningSupported()) return null;
        const request = normaliseTextInputOpenRequest(payload);
        if (!request) return null;
        let zoom = 1;
        try {
            zoom = owner.webContents.getZoomFactor();
        } catch {
            // No zoom to read: 1 CSS pixel is 1 DIP.
        }
        if (!isFiniteNumber(zoom) || zoom <= 0 || zoom > MAX_ZOOM) zoom = 1;
        const contentBounds = owner.getContentBounds();
        if (!contentBounds) return null;
        const bounds = computeTextInputOverlayBounds({
            contentBounds,
            rect: request.rect,
            zoom,
            workAreas: typeof getWorkAreas === 'function' ? getWorkAreas() : [],
        });

        const id = nextSessionId;
        nextSessionId += 1;
        const previous = session;
        if (previous) {
            // Another field took over the open window. The renderer has already restored the old field.
            detachOwnerListeners(previous);
            clearTimers();
        }
        const current = {
            id,
            ownerContents: owner.webContents,
            ownerListeners: [],
            request,
            zoom,
            value: request.value,
            selectionStart: request.selectionStart,
            selectionEnd: request.selectionEnd,
            ready: Boolean(previous?.ready),
            blurGuardUntil: Date.now() + BLUR_GUARD_MS,
        };

        const existing = overlayWindow && !overlayWindow.isDestroyed() ? overlayWindow : null;
        if (existing) {
            session = current;
            attachOwnerListeners(owner, current);
            try {
                existing.setBounds(bounds, false);
            } catch {
                // It went away between the check and the move; the init below reports the dead window.
            }
            if (current.ready) {
                if (!sendInit(current)) return null;
                reveal(current);
            } else {
                armReadyTimeout(current);
            }
            return { sessionId: id };
        }

        let created;
        try {
            created = createOverlayWindow(bounds);
        } catch (error) {
            logWarn('creating the typing window failed', error);
            return null;
        }
        if (!created) return null;
        overlayWindow = created;
        session = current;
        attachWindowListeners(created);
        attachOwnerListeners(owner, current);
        armReadyTimeout(current);
        return { sessionId: id };
    };

    /** Only the session's own page (the main window) may end it, and only by its id. */
    const closeFromOwner = (sessionId, sender) => {
        if (!session || !isFiniteNumber(sessionId) || session.id !== sessionId) return false;
        if (!sender || sender.id !== session.ownerContents.id) return false;
        finish('closed');
        return true;
    };

    /** The field's box changed (focus animation, layout): move the window with it. */
    const reposition = (payload, sender) => {
        const request = normaliseRepositionRequest(payload);
        if (!request || !session || session.id !== request.sessionId) return false;
        if (!sender || sender.id !== session.ownerContents.id) return false;
        const owner = currentOwner();
        if (!owner || owner.webContents.id !== session.ownerContents.id) return false;
        const win = overlayWindow;
        if (!win || win.isDestroyed()) return false;
        const contentBounds = owner.getContentBounds();
        if (!contentBounds) return false;
        let workAreas = [];
        try {
            workAreas = typeof getWorkAreas === 'function' ? getWorkAreas() : [];
        } catch {
            // No display list: the field's own rect is all the clamp needs.
        }
        const bounds = computeTextInputOverlayBounds({
            contentBounds,
            rect: request.rect,
            zoom: session.zoom,
            workAreas,
        });
        try {
            win.setBounds(bounds, false);
        } catch {
            return false;
        }
        return true;
    };

    const handleOverlayMessage = (message) => {
        if (!message || typeof message !== 'object' || !session) return;
        const current = session;
        if (message.kind === 'ready') {
            // A reload of the typing window sends ready again: initialise the fresh document,
            // otherwise the visible window stays empty over a field whose text is hidden.
            current.ready = true;
            if (readyTimer) {
                clearTimeout(readyTimer);
                readyTimer = null;
            }
            if (!sendInit(current)) return;
            reveal(current);
            return;
        }
        if (message.sessionId !== current.id) return;
        if (message.kind === 'changed') {
            if (typeof message.value !== 'string' || message.value.length > MAX_VALUE_LENGTH) {
                logWarn('the typing window value is too long to mirror');
                finish('failed');
                return;
            }
            const value = message.value;
            current.value = value;
            current.selectionStart = normaliseSelection(message.selectionStart, value.length);
            current.selectionEnd = normaliseSelection(message.selectionEnd, value.length);
            sendToOwner(current, {
                sessionId: current.id,
                kind: 'value',
                value,
                selectionStart: current.selectionStart,
                selectionEnd: current.selectionEnd,
            });
            return;
        }
        if (message.kind === 'commit') {
            const value = typeof message.value === 'string' ? message.value : current.value;
            if (value.length > MAX_VALUE_LENGTH) {
                logWarn('the typing window value is too long to mirror');
                finish('failed');
                return;
            }
            current.value = value;
            const action = message.action === 'submit' || message.action === 'dismiss' ? message.action : 'blur';
            finish(action, value);
        }
    };

    return {
        open,
        closeFromOwner,
        reposition,
        handleOverlayMessage,
        isOverlaySender: sender => Boolean(
            overlayWindow
      && !overlayWindow.isDestroyed()
      && sender
      && sender.id === overlayWindow.webContents.id,
        ),
        hasSession: () => Boolean(session),
        dispose: () => finish(null),
    };
}

/**
 * Registers the four channels (dev/dedicatus/ipcChannels.mjs): three the app page sends, one the
 * typing window's own preload sends. Every one validates its sender; the page channels additionally
 * check that its window is the session's owner inside the controller.
 */
function registerTextInputOverlayIpc({ ipcMain, overlay, isTrustedOwner }) {
    ipcMain.handle('wallpaper-text-input-open', createSenderGuardedHandler({
        channel: 'wallpaper-text-input-open',
        isTrusted: isTrustedOwner,
        handler: (event, payload) => overlay.open(payload, event.sender),
        onUntrusted: () => null,
    }));
    ipcMain.handle('wallpaper-text-input-close', createSenderGuardedHandler({
        channel: 'wallpaper-text-input-close',
        isTrusted: isTrustedOwner,
        handler: (event, sessionId) => overlay.closeFromOwner(sessionId, event.sender),
        onUntrusted: () => false,
    }));
    ipcMain.on('wallpaper-text-input-reposition', createSenderGuardedHandler({
        channel: 'wallpaper-text-input-reposition',
        isTrusted: isTrustedOwner,
        handler: (event, payload) => overlay.reposition(payload, event.sender),
        onUntrusted: () => false,
    }));
    ipcMain.on('wallpaper-text-input-overlay', createSenderGuardedHandler({
        channel: 'wallpaper-text-input-overlay',
        isTrusted: event => overlay.isOverlaySender(event.sender),
        handler: (_event, message) => overlay.handleOverlayMessage(message),
        // A window that is not the typing window has nothing to say about a session.
        onUntrusted: () => undefined,
    }));
}

module.exports = {
    normaliseTextInputOpenRequest,
    normaliseSelection,
    pickWorkArea,
    computeTextInputOverlayBounds,
    createTextInputOverlay,
    registerTextInputOverlayIpc,
};
