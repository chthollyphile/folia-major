// electron/windowInFront.cjs
// Whether a window is the one the listener is using. On Windows Electron's isFocused() asks the
// app's own thread for its active window, and stays true for a window that started without being
// given the foreground (launched at login, or while another program was in use), so the system is
// asked instead. Elsewhere, and where the system call is unavailable or fails, isFocused() is the
// answer.

/** Undefined until first asked, null when the call could not be loaded. */
let cachedGetForegroundWindow;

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

function resolveGetForegroundWindow(load) {
    if (load === loadGetForegroundWindow) {
        if (cachedGetForegroundWindow === undefined) {
            cachedGetForegroundWindow = loadGetForegroundWindow();
        }
        return cachedGetForegroundWindow;
    }
    try {
        return load();
    } catch (error) {
        console.warn('[WindowInFront] GetForegroundWindow loader threw', error);
        return null;
    }
}

function isWindowInFront(win, { platform = process.platform, load = loadGetForegroundWindow } = {}) {
    if (platform !== 'win32') {
        return win.isFocused();
    }
    const getForegroundWindow = resolveGetForegroundWindow(load);
    if (!getForegroundWindow) {
        return win.isFocused();
    }
    try {
        const handleBuffer = win.getNativeWindowHandle();
        if (!Buffer.isBuffer(handleBuffer) || handleBuffer.length < 4) {
            return win.isFocused();
        }
        const foreground = getForegroundWindow();
        if (foreground === null || foreground === undefined) {
            return win.isFocused();
        }
        return handleBits(foreground) === handleBits(handleBuffer.readUInt32LE(0));
    } catch (error) {
        console.warn('[WindowInFront] failed to read foreground window', error);
        return win.isFocused();
    }
}

module.exports = { isWindowInFront };
