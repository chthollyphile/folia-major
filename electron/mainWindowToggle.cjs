// electron/mainWindowToggle.cjs
// What the 显示/隐藏主界面 command does to the main window (command palette, and the system-wide
// shortcut bound to it). The tray item keeps its own rule, which follows its label: a window on
// screen is hidden. A key has no label and is pressed from inside another program, so a window that
// is on screen but not the one in use comes to the front first; the next press hides it.

const { resolveLinuxOzonePlatform } = require('./windowAlwaysOnTopSupport.cjs');

/**
 * Whether `setSkipTaskbar(true)` actually hides the window's taskbar entry on this system:
 * - Windows: yes, the taskbar button is removed.
 * - macOS: no, the Dock icon stays and restores a minimised window.
 * - Linux X11 / XWayland: sets `_NET_WM_STATE_SKIP_TASKBAR`, which mainstream panels honour
 *   (treating it as effective avoids stranding a minimised window with no tray or taskbar entry).
 * - Linux native Wayland: `xdg-shell` has no skip-taskbar request, so Chromium ignores it and the
 *   window stays reachable from the desktop's taskbar/overview.
 */
function isSkipTaskbarEffective(options = {}) {
    const platform = options.platform ?? process.platform;
    if (platform === 'win32') {
        return true;
    }
    if (platform === 'linux') {
        return resolveLinuxOzonePlatform(options) !== 'wayland';
    }
    return false;
}

/**
 * - `none`: wallpaper mode (no hidden state), or no tray icon while the taskbar icon is also hidden
 *   (minimising would leave no desktop entry to bring the window back from).
 * - `show`: minimised, hidden, or on screen behind or beside the window in use (unless pinned on
 *   top, including click-through desktop lyrics, which is already above other windows).
 * - `hide`: in use or pinned on top. `minimize` instead when there is no tray icon to bring it back
 *   from, so the taskbar button (or macOS Dock icon) stays.
 * `canRaise` is false on native Wayland, where a program cannot bring its own window to the front:
 * asking for that would do nothing and the window could never be hidden, so being on screen is enough
 * to hide it there.
 */
function resolveMainWindowToggle({
    wallpaperMode,
    visible,
    inFront,
    alwaysOnTop = false,
    canRaise,
    hasTray,
    skipTaskbar = false,
}) {
    if (wallpaperMode) {
        return 'none';
    }
    if (!visible || (canRaise && !inFront && !alwaysOnTop)) {
        return 'show';
    }
    if (hasTray) {
        return 'hide';
    }
    return skipTaskbar ? 'none' : 'minimize';
}

/** Matches MAC_WALLPAPER_FULLSCREEN_EXIT_MAX_WAIT_MS: ceiling if macOS cancels the exit. */
const MAC_FULLSCREEN_LEAVE_TIMEOUT_MS = 6000;

/**
 * On macOS, hiding or minimising a window while it is in native Space full screen can leave a blank
 * Space or be ignored, so the window exits full screen first and performs the action once
 * `leave-full-screen` fires. Repeated presses reuse the in-flight listener; destroying or replacing
 * the window, entering wallpaper mode, cancelling (e.g. a later `show`), or timing out clears all
 * listeners and drops the pending action.
 */
function createMacFullScreenHideDeferrer({
    getWindow,
    isWallpaperMode,
    performAction,
    timeoutMs = MAC_FULLSCREEN_LEAVE_TIMEOUT_MS,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
}) {
    let pending = null;

    const clearEntry = (entry) => {
        if (pending !== entry) {
            return false;
        }
        pending = null;
        if (entry.timer !== null) {
            clearTimeoutFn(entry.timer);
            entry.timer = null;
        }
        try {
            entry.win.removeListener('leave-full-screen', entry.onLeave);
            entry.win.removeListener('closed', entry.onClosed);
        } catch {
            // The window is already destroyed.
        }
        return true;
    };

    const cancel = () => {
        if (pending) {
            clearEntry(pending);
        }
    };

    const defer = (win, action) => {
        if (pending) {
            if (pending.win === win) {
                pending.action = action;
                return true;
            }
            cancel();
        }

        const entry = {
            win,
            action,
            timer: null,
            onLeave: null,
            onClosed: null,
        };

        entry.onLeave = () => {
            if (!clearEntry(entry)) {
                return;
            }
            if (getWindow() !== win || win.isDestroyed() || isWallpaperMode() || win.isFullScreen()) {
                return;
            }
            if (!win.isVisible() || win.isMinimized()) {
                return;
            }
            performAction(entry.action, win);
        };

        entry.onClosed = () => {
            clearEntry(entry);
        };

        pending = entry;
        win.on('leave-full-screen', entry.onLeave);
        win.on('closed', entry.onClosed);
        entry.timer = setTimeoutFn(() => {
            clearEntry(entry);
        }, timeoutMs);

        try {
            win.setFullScreen(false);
        } catch (error) {
            clearEntry(entry);
            console.warn('[MainWindowToggle] failed to exit full screen before hiding', error);
            return false;
        }
        return true;
    };

    // macOS clears the full screen flag before the exit animation ends and `leave-full-screen` fires,
    // so a window already being waited for counts as full screen until then.
    const mustWait = (win) => pending?.win === win || win.isFullScreen();

    return { cancel, defer, mustWait };
}

module.exports = {
    MAC_FULLSCREEN_LEAVE_TIMEOUT_MS,
    createMacFullScreenHideDeferrer,
    isSkipTaskbarEffective,
    resolveMainWindowToggle,
};
