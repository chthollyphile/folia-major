// electron/closeToTray.cjs
// Whether a close of the main window that did not come from the page's own close button (that one
// goes through the `window-close` channel) hides it to the tray. Kept apart from electron/main.cjs
// so it can be tested without an Electron window.

// Platforms and windows where the system itself offers a close button:
// - Windows: the × of the taskbar preview. It arrives as the same WM_CLOSE as Alt+F4 and the taskbar
//   menu's "Close window", so all of them hide.
// - macOS: the red traffic light (and Cmd+W) of a window built with the native ones.
// Not on Linux: creating a Tray succeeds there even when the desktop shows no tray icons (GNOME
// without an extension), so `hasTray` does not prove there is a way back, and the window manager's
// close has to stay a way out.
function hasSystemCloseButton({ platform, nativeTrafficLights }) {
    return platform === 'win32' || nativeTrafficLights === true;
}

// Quitting the app sets `isAppQuitting` before it closes the windows and must always get through, and
// so must a close that follows the end of the Windows session (an installer that shuts the app down
// through the Restart Manager sends one). A page that is stuck or has crashed is let go as well:
// hiding it would only keep a window that cannot be used.
function shouldHideToTrayOnClose({
    platform, nativeTrafficLights, isAppQuitting, sessionEnding, pageUnusable, wallpaperMode, closeToTray, hasTray,
}) {
    return hasSystemCloseButton({ platform, nativeTrafficLights })
        && closeToTray === true
        && hasTray === true
        && !isAppQuitting
        && !sessionEnding
        && !pageUnusable
        && !wallpaperMode;
}

module.exports = { shouldHideToTrayOnClose };
