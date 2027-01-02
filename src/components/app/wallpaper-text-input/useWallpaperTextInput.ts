import { useEffect, useRef } from 'react';
import type { WallpaperTextInputEvent, WallpaperTextInputRect } from '../../../types/wallpaperTextInput';
import {
    applyWallpaperTextInputValue,
    buildWallpaperTextInputRequest,
    dismissWallpaperTextInput,
    isWallpaperTextInputElement,
    markWallpaperTextInputSource,
    measureWallpaperTextInputRect,
    submitWallpaperTextInput,
    unmarkWallpaperTextInputSource,
    type WallpaperTextInputElement,
} from './wallpaperTextInputDom';

// src/components/app/wallpaper-text-input/useWallpaperTextInput.ts
// Wallpaper mode: while the wall page is in focus, its window sits below the desktop icons and no
// keyboard or IME ever reaches it (docs/wallpaper-mode.md, 「交互边界」). Whenever a text field
// gets the focus in that mode, this hook asks the main process for the small focused typing window
// at the field (electron/wallpaper/textInputOverlay.cjs), hides the field's own text so only the
// window draws it, mirrors every change back into the field, and replays Enter/Escape for the page.
// It is inert outside wallpaper mode and in the browser build, where there is no such bridge.
//
// A text field keeps document.activeElement when the typing window takes the OS focus; ending a
// session leaves it focused too, so focusin alone is not enough to open the next one. That is why
// the pointerup/mouseup listeners exist: releasing the mouse on the same field again must reopen
// its window, or the field would look focused and swallow every later click (the original bug).

type ActiveSession = {
    sessionId: number;
    element: WallpaperTextInputElement;
    observer: MutationObserver | null;
    /** Re-measures the field while the session is open: transforms and inner scrolling move it without resizing. */
    repositionTimer: ReturnType<typeof setInterval> | null;
    lastRectKey: string;
};

export const useWallpaperTextInput = (wallpaperMode: boolean): void => {
    const activeRef = useRef<ActiveSession | null>(null);

    useEffect(() => {
        if (!wallpaperMode) return undefined;
        const api = window.electron?.wallpaperTextInput;
        if (!api) return undefined;
        // A Wayland compositor places top-level windows itself, so the typing window could not be
        // put over the field: keep the old no-typing behaviour there instead of a stray window.
        if (window.electron?.platform === 'linux' && !window.electron.isLinuxX11) return undefined;
        let disposed = false;

        const restore = (session: ActiveSession): void => {
            session.observer?.disconnect();
            session.observer = null;
            if (session.repositionTimer !== null) clearInterval(session.repositionTimer);
            session.repositionTimer = null;
            unmarkWallpaperTextInputSource(session.element);
            if (activeRef.current === session) activeRef.current = null;
        };

        /** Ends one session by id; the id is checked in the main process, so a late close is safe. */
        const closeById = (sessionId: number, failureText: string): void => {
            if (sessionId < 0) return;
            void api.close(sessionId).catch((error: unknown) => {
                console.warn(failureText, error);
            });
        };

        const close = (session: ActiveSession, notifyMain: boolean): void => {
            restore(session);
            // A session that never got its id back has no window to close yet; its open() answer
            // arrives later and closes by id (see openSession).
            if (notifyMain) closeById(session.sessionId, '[WallpaperInput] closing the typing window failed:');
        };

        const openSession = (element: WallpaperTextInputElement): void => {
            const request = buildWallpaperTextInputRequest(element);
            if (!request) return;
            const previous = activeRef.current;
            const previousSessionId = previous?.sessionId ?? -1;
            // Opening the next field replaces the window's session in place; do not close it here.
            if (previous) restore(previous);
            markWallpaperTextInputSource(element);
            const session: ActiveSession = {
                sessionId: -1,
                element,
                observer: null,
                repositionTimer: null,
                lastRectKey: '',
            };
            activeRef.current = session;
            session.observer = new MutationObserver(() => {
                if (!element.isConnected && activeRef.current === session) close(session, true);
            });
            session.observer.observe(document.body, { childList: true, subtree: true });
            // Fields move and resize while they are being typed in: the home search box animates
            // wider on focus, a sheet slides its input up, an inner list scrolls. A one-shot
            // measurement would leave the window behind, so the field is sampled while the session
            // is open and the window follows every change of its content box.
            session.lastRectKey = rectKey(request.rect);
            session.repositionTimer = setInterval(() => {
                if (activeRef.current !== session || session.sessionId < 0) return;
                const rect = measureWallpaperTextInputRect(element);
                if (!rect) {
                    close(session, true);
                    return;
                }
                const key = rectKey(rect);
                if (key === session.lastRectKey) return;
                session.lastRectKey = key;
                api.reposition({ sessionId: session.sessionId, rect });
            }, 100);
            void api.open(request).then(result => {
                if (disposed || activeRef.current !== session) {
                    // The field went away (or another one took over, or the mode was switched off)
                    // while the window was opening: close what this request started, without
                    // touching whichever session is current.
                    if (result) closeById(result.sessionId, '[WallpaperInput] closing the stale typing window failed:');
                    return;
                }
                if (!result) {
                    restore(session);
                    closeById(previousSessionId, '[WallpaperInput] closing the replaced typing window failed:');
                    console.warn('[WallpaperInput] the typing window did not open');
                    return;
                }
                session.sessionId = result.sessionId;
            }).catch((error: unknown) => {
                if (activeRef.current === session) restore(session);
                closeById(previousSessionId, '[WallpaperInput] closing the replaced typing window failed:');
                console.warn('[WallpaperInput] opening the typing window failed:', error);
            });
        };

        const handleEvent = (event: WallpaperTextInputEvent): void => {
            const session = activeRef.current;
            if (!session || session.sessionId < 0 || event.sessionId !== session.sessionId) return;
            const element = session.element;
            if (event.kind === 'value') {
                applyWallpaperTextInputValue(element, event.value, event.selectionStart, event.selectionEnd);
                return;
            }
            if (typeof event.value === 'string') {
                applyWallpaperTextInputValue(element, event.value, null, null);
            }
            restore(session);
            if (event.action === 'submit') {
                submitWallpaperTextInput(element);
            } else if (event.action === 'dismiss') {
                dismissWallpaperTextInput(element);
            } else if (event.action === 'failed') {
                console.warn('[WallpaperInput] the typing window closed before it was ready');
            }
        };

        const handleFocusIn = (event: FocusEvent): void => {
            const target = event.target;
            if (!isWallpaperTextInputElement(target)) return;
            if (activeRef.current?.element === target) return;
            openSession(target);
        };

        // The field is already document.activeElement after a session ended (Enter, Escape, a
        // layout change), so clicking it fires no focusin. The release is what opens it again: by
        // then the browser has applied the click's caret or selection, so the window starts with
        // the position the user just chose. A field that is not focused yet still opens through
        // focusin, with the same post-click selection.
        const handlePointerUp = (event: Event): void => {
            const target = event.target;
            if (!isWallpaperTextInputElement(target)) return;
            if (activeRef.current?.element === target) return;
            if (document.activeElement !== target) return;
            openSession(target);
        };

        const handleFocusOut = (event: FocusEvent): void => {
            const session = activeRef.current;
            if (!session || event.target !== session.element) return;
            // The browser fires focusout on the field when the typing window takes the focus, while
            // the field stays document.activeElement; only focus actually moving within the page
            // (another control, or nothing) should end the session. Focus may also be on its way to
            // another field: focusin runs before this microtask and openSession has replaced the
            // session by then, so the old one is not closed.
            queueMicrotask(() => {
                if (disposed || activeRef.current !== session) return;
                if (session.element.isConnected && document.activeElement === session.element) return;
                close(session, true);
            });
        };

        // Window-level layout changes still end the session: the window would float somewhere else,
        // and the value is already mirrored. A change of the field's own box is handled above.
        const handleLayoutChange = (): void => {
            const session = activeRef.current;
            if (session) close(session, true);
        };

        // The page is going away; the main process closes the window on navigation/destroy anyway.
        const handlePageHide = (): void => {
            const session = activeRef.current;
            if (session) restore(session);
        };

        const unsubscribe = api.onEvent(handleEvent);
        window.addEventListener('focusin', handleFocusIn, true);
        window.addEventListener('focusout', handleFocusOut, true);
        window.addEventListener('pointerup', handlePointerUp, true);
        window.addEventListener('mouseup', handlePointerUp, true);
        window.addEventListener('resize', handleLayoutChange);
        window.addEventListener('scroll', handleLayoutChange, { passive: true });
        window.addEventListener('pagehide', handlePageHide);

        // A field can already have the focus when the mode is switched on.
        if (isWallpaperTextInputElement(document.activeElement)) openSession(document.activeElement);

        return () => {
            disposed = true;
            unsubscribe();
            window.removeEventListener('focusin', handleFocusIn, true);
            window.removeEventListener('focusout', handleFocusOut, true);
            window.removeEventListener('pointerup', handlePointerUp, true);
            window.removeEventListener('mouseup', handlePointerUp, true);
            window.removeEventListener('resize', handleLayoutChange);
            window.removeEventListener('scroll', handleLayoutChange);
            window.removeEventListener('pagehide', handlePageHide);
            const session = activeRef.current;
            if (session) close(session, true);
        };
    }, [wallpaperMode]);
};

/** A cheap identity for a measured content box; the sample timer only sends real changes. */
const rectKey = (rect: WallpaperTextInputRect): string => (
    `${rect.left},${rect.top},${rect.width},${rect.height}`
);
