// electron/mainWindowToggle.cjs
// What the 显示/隐藏主界面 command does to the main window (command palette, and the system-wide
// shortcut bound to it). The tray item keeps its own rule, which follows its label: a window on
// screen is hidden. A key has no label and is pressed from inside another program, so a window that
// is on screen but not the one in use comes to the front first; the next press hides it.

/**
 * - `none`: wallpaper mode. The window is the desktop there and has no hidden state.
 * - `show`: minimised, hidden, or on screen behind or beside the window in use.
 * - `hide`: in use. `minimize` instead when there is no tray icon to bring it back from, so the
 *   taskbar button stays.
 * `canRaise` is false on native Wayland, where a program cannot bring its own window to the front:
 * asking for that would do nothing and the window could never be hidden, so being on screen is enough
 * to hide it there.
 */
function resolveMainWindowToggle({ wallpaperMode, visible, inFront, canRaise, hasTray }) {
    if (wallpaperMode) {
        return 'none';
    }
    if (!visible || (canRaise && !inFront)) {
        return 'show';
    }
    return hasTray ? 'hide' : 'minimize';
}

/** Longer than the wait before a held key starts repeating (Windows: half a second unless changed). */
const HELD_KEY_GAP_MS = 600;

/**
 * Tells a new press from a held key. The system sends a held combination again and again, which
 * suits the volume but would make the window flash; what follows the last request within the gap
 * counts as the same press, however long it is held.
 */
function createHeldKeyGate({ now = Date.now } = {}) {
    let last = Number.NEGATIVE_INFINITY;
    return () => {
        const time = now();
        const isNewPress = time - last >= HELD_KEY_GAP_MS;
        last = time;
        return isNewPress;
    };
}

module.exports = { createHeldKeyGate, resolveMainWindowToggle };
