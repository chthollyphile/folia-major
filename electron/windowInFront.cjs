// electron/windowInFront.cjs
// Whether a window is the one the listener is using. On Windows Electron's isFocused() asks the
// app's own thread for its active window, and stays true for a window that started without being
// given the foreground (launched at login, or while another program was in use), so the system is
// asked instead. Elsewhere, and where the system call is unavailable, isFocused() is the answer.

/** Undefined until first asked, null when the call could not be loaded. */
let getForegroundWindow;

const loadGetForegroundWindow = () => {
    try {
        return require('koffi').load('user32.dll').func('intptr_t __stdcall GetForegroundWindow()');
    } catch (error) {
        console.warn('[WindowInFront] GetForegroundWindow unavailable', error);
        return null;
    }
};

/** A window handle as its 32 significant bits: the same window reads alike from a number and from Electron's buffer. */
const handleBits = (value) => BigInt.asUintN(32, BigInt(value));

function isWindowInFront(win, { platform = process.platform, load = loadGetForegroundWindow } = {}) {
    if (platform !== 'win32') {
        return win.isFocused();
    }
    if (getForegroundWindow === undefined) {
        getForegroundWindow = load();
    }
    if (!getForegroundWindow) {
        return win.isFocused();
    }
    return handleBits(getForegroundWindow()) === handleBits(win.getNativeWindowHandle().readUInt32LE(0));
}

module.exports = { isWindowInFront };
