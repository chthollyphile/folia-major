'use strict';
const path = require('node:path');

// One native operator window per playback window. Never navigate it to user-supplied content.
function timelineBounds(displays, playerDisplayId, primaryId, previous) {
    // Keep operator chrome next to the player. The projector owns the other screen.
    const display = displays.find(d => d.id === playerDisplayId)
        ?? displays.find(d => d.id === primaryId) ?? displays[0];
    const { x, y, width: w, height: h } = display.workArea;
    const width = Math.min(w, previous?.width ?? 490);
    const height = Math.min(h, previous?.height ?? 760);
    const saved = previous?.displayId === display.id ? previous : null;
    return {
        width, height,
        x: Math.min(x + w - width, Math.max(x, saved?.x ?? x + 24)),
        y: Math.min(y + h - height, Math.max(y, saved?.y ?? y + Math.round((h - height) / 2))),
    };
}

// The timeline has no links, including external ones that the main window opens in a browser.
function isolateFirstPartyWindow(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
}

function registerTimeline({ ipcMain, BrowserWindow, screen, icon, isTrustedMainWindowContents }) {
    let session = null;
    let previous = null;
    let timestamps = true;
    let output = null;
    const isPanel = sender => session && !session.win.isDestroyed() && sender === session.win.webContents;
    const close = () => {
        if (session && !session.win.isDestroyed()) session.win.destroy();
    };

    function open(sender, owner, song) {
        const player = BrowserWindow.fromWebContents(sender);
        const getBounds = () => timelineBounds(screen.getAllDisplays(),
            screen.getDisplayMatching(player.getBounds()).id, screen.getPrimaryDisplay().id, previous);
        const win = new BrowserWindow({
            ...getBounds(), minWidth: 340, minHeight: 350, icon, title: song.labels.title,
            show: false, autoHideMenuBar: true, backgroundColor: song.daylight ? '#f8f9fb' : '#15171d',
            webPreferences: {
                sandbox: true, contextIsolation: true, nodeIntegration: false,
                preload: path.join(__dirname, 'preload.cjs'),
            },
        });
        isolateFirstPartyWindow(win);
        const current = { win, sender, owner, song, ready: false, getBounds };
        session = current;
        const remember = () => {
            if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
            const bounds = win.getBounds();
            previous = { ...bounds, displayId: screen.getDisplayMatching(bounds).id };
        };
        const onDisplayRemoved = () => {
            if (win.isDestroyed() || player.isDestroyed()) return;
            win.setBounds(getBounds());
        };
        const dispose = () => { if (!win.isDestroyed()) win.destroy(); };
        sender.once('destroyed', dispose);
        sender.once('render-process-gone', dispose);
        // Same-document view changes and subframes also start loading. Close only when
        // another document actually replaces the player and its callbacks.
        sender.once('did-navigate', dispose);
        screen.on('display-removed', onDisplayRemoved);
        win.on('moved', remember);
        // Windows does not emit 'resized' for Snap and programmatic sizing.
        win.on('resize', remember);
        win.on('close', remember);
        // macOS uses a shared application menu, not a menu on each window.
        if (process.platform !== 'darwin') win.setMenu(null);
        win.webContents.on('render-process-gone', dispose);
        win.on('closed', () => {
            sender.removeListener('destroyed', dispose);
            sender.removeListener('render-process-gone', dispose);
            sender.removeListener('did-navigate', dispose);
            screen.removeListener('display-removed', onDisplayRemoved);
            if (session === current) session = null;
            if (!sender.isDestroyed() && !current.dismissed) {
                sender.send('timeline-action', { owner, type: 'closed' });
            }
        });
        // A slow first paint can span several lines or a track change. Replay the latest snapshot.
        win.webContents.on('did-finish-load', () => {
            if (session !== current || win.isDestroyed()) return;
            current.ready = true;
            win.webContents.send('timeline-update', current.song);
            if (!timestamps) win.webContents.send('timeline-update', { type: 'timestamps', visible: false });
            if (output) win.webContents.send('timeline-update', output);
            if (player.isAlwaysOnTop()) win.setAlwaysOnTop(true, 'screen-saver');
            win.show();
        });
        win.loadFile(path.join(__dirname, 'panel.html')).catch(error => {
            if (!win.isDestroyed()) {
                console.error('[Timeline] Failed to open panel', error);
                dispose();
            }
        });
    }

    ipcMain.on('timeline-publish', (event, owner, update) => {
        if (!isTrustedMainWindowContents(event.sender)) return;
        if (typeof owner !== 'string' || !update) return;
        if (update.type === 'song') {
            if (!Array.isArray(update.lines) || typeof update.labels?.title !== 'string') return;
            if (session?.owner !== owner || session.sender !== event.sender) {
                close();
                open(event.sender, owner, update);
                return;
            }
            session.song = update;
        } else {
            if (!session || session.owner !== owner || session.sender !== event.sender) return;
            if (update.type === 'focus') {
                if (session.ready) {
                    if (session.win.isMinimized()) session.win.restore();
                    session.win.show();
                    session.win.focus();
                }
                return;
            }
            if (update.type === 'close') {
                session.dismissed = true;
                close();
                return;
            }
            if (session.song.id !== update.id) return;
            if (update.type === 'current') session.song.active = update.active;
            else if (update.type === 'disabled') session.song.disabled = update.disabled;
            else return;
        }
        if (session.ready) session.win.webContents.send('timeline-update', update);
    });

    ipcMain.on('timeline-lock-background', (event, token, value) => {
        if (!isPanel(event.sender) || !session.ready || typeof value !== 'boolean') return;
        const { sender, owner, song } = session;
        if (!token || token !== song.lock?.token || !isTrustedMainWindowContents(sender)) return;
        sender.send('timeline-action', { owner, type: 'lock', token, value });
    });

    ipcMain.on('timeline-timestamps', (event, visible) => {
        if (!isPanel(event.sender) || typeof visible !== 'boolean') return;
        timestamps = visible;
    });

    ipcMain.on('timeline-toggle-timestamps', event => {
        if (!isTrustedMainWindowContents(event.sender)) return;
        timestamps = !timestamps;
        if (session?.ready) session.win.webContents.send('timeline-update', { type: 'timestamps', visible: timestamps });
    });

    ipcMain.on('timeline-seek', (event, id, index) => {
        if (!isPanel(event.sender) || !session.ready) return;
        const { sender, owner, song } = session;
        if (id !== song.id || song.disabled || !Number.isInteger(index) || index < 0 || index >= song.lines.length) return;
        if (isTrustedMainWindowContents(sender)) sender.send('timeline-action', { owner, type: 'seek', id, index });
    });

    return {
        playerFor: sender => isPanel(sender) && session.ready ? session.sender : null,
        report(state) {
            output = state;
            if (session?.ready && !session.win.isDestroyed() && !session.win.webContents.isDestroyed()) {
                session.win.webContents.send('timeline-update', state);
            }
        },
        clearDisplay(displayId) {
            if (!session || session.win.isDestroyed()) return;
            if (screen.getDisplayMatching(session.win.getBounds()).id !== displayId) return;
            if (session.win.isMaximized()) session.win.unmaximize();
            session.win.setBounds(session.getBounds());
        },
    };
}

module.exports = { registerTimeline, timelineBounds };
