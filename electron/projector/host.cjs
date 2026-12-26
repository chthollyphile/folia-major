'use strict';
const path = require('node:path');

// A read-only audience surface. Pick a different display from the operator whenever possible.
function projectionTarget(displays, operatorId, chosenId) {
    const other = displays.filter(d => d.id !== operatorId);
    const target = other.find(d => d.id === chosenId) ?? other[0];
    if (target) return { displayId: target.id, fullscreen: true, bounds: { ...target.bounds } };
    const { x, y, width, height } = displays[0].workArea;
    const w = Math.min(960, Math.floor(width * 0.72), Math.floor(height * 1.25));
    const h = Math.round(w * 9 / 16);
    return {
        displayId: displays[0].id, fullscreen: false,
        bounds: { x: x + Math.floor((width - w) / 2), y: y + Math.floor((height - h) / 2), width: w, height: h },
    };
}

function isolateFirstPartyWindow(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.setAudioMuted(true);
}

function registerProjector({ ipcMain, BrowserWindow, screen, Menu, timeline, loadAppEntry, isTrustedMainWindowContents, notifyPlayer }) {
    let live = null;
    const active = () => Boolean(live?.ready);
    const canChoose = () => active() && screen.getAllDisplays().length > 1;
    const publish = (name, value) => {
        if (!active() || live.win.isDestroyed() || live.win.webContents.isDestroyed()) return;
        // Keep the optional OBS title pill off the audience screen.
        const data = name === 'config' ? { ...value, nowPlayingCard: null } : value;
        if (name === 'config') {
            const fallback = [value.visualizerMode, value.background?.mode].some(id => String(id).startsWith('mod:'));
            if (live.fallback !== fallback) {
                live.fallback = fallback;
                report();
            }
        }
        live.latest.set(name, data);
        live.win.webContents.send('projection-frame', name, data);
    };
    const report = (failed = false) => {
        const displays = screen.getAllDisplays();
        timeline.report({
            type: 'projection', active: !!live, ready: active(), failed,
            black: !!live?.black, fallback: !!live?.fallback, fullscreen: !!live?.win.isFullScreen(),
            number: displays.findIndex(d => d.id === live?.displayId) + 1, count: displays.length,
        });
    };
    const close = () => {
        if (live && !live.win.isDestroyed()) live.win.destroy();
    };
    const black = () => {
        if (!active()) return;
        live.black = !live.black;
        publish('black', live.black);
        report();
    };
    const fullscreen = () => {
        if (active()) live.win.setFullScreen(!live.win.isFullScreen());
    };

    function open(sender, chosenId) {
        const player = BrowserWindow.fromWebContents(sender);
        if (live || !player || player.isDestroyed()) return;
        const operator = screen.getDisplayMatching(player.getBounds()).id;
        const target = projectionTarget(screen.getAllDisplays(), operator, chosenId);
        const win = new BrowserWindow({
            ...target.bounds, title: 'Folia VJ', show: false, autoHideMenuBar: true,
            backgroundColor: '#000000', useContentSize: !target.fullscreen,
            webPreferences: {
                preload: path.join(__dirname, 'preload.cjs'),
                nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false,
            },
        });
        isolateFirstPartyWindow(win);
        if (process.platform !== 'darwin') win.setMenu(null);
        const current = {
            win, sender, displayId: target.displayId, ready: false, black: false, failed: false,
            fallback: false, latest: new Map(),
        };
        live = current;
        const dispose = () => { if (live === current) close(); };
        const failed = () => { current.failed = true; dispose(); };
        const removed = (_event, display) => {
            if (display.id === current.displayId || display.id === operator) dispose();
            else reportDisplays();
        };
        const update = () => {
            if (live !== current || win.isDestroyed()) return;
            current.displayId = screen.getDisplayMatching(win.getBounds()).id;
            report();
        };
        sender.once('destroyed', dispose);
        sender.once('render-process-gone', dispose);
        sender.once('did-navigate', dispose);
        screen.on('display-removed', removed);
        screen.on('display-added', reportDisplays);
        function reportDisplays() {
            report();
            if (current.ready && !sender.isDestroyed() && isTrustedMainWindowContents(sender)) notifyPlayer();
        }
        win.on('closed', () => {
            screen.removeListener('display-removed', removed);
            screen.removeListener('display-added', reportDisplays);
            sender.removeListener('destroyed', dispose);
            sender.removeListener('render-process-gone', dispose);
            sender.removeListener('did-navigate', dispose);
            if (live !== current) return;
            live = null;
            report(current.failed);
            // During app quit the WebContents can already be gone while BrowserWindow still exists.
            if (current.ready && !sender.isDestroyed() && isTrustedMainWindowContents(sender)) notifyPlayer();
        });
        win.on('moved', update);
        win.on('enter-full-screen', update);
        win.on('leave-full-screen', update);
        const contents = win.webContents;
        contents.once('render-process-gone', failed);
        contents.on('did-fail-load', (_e, _code, _reason, _url, main) => { if (main) failed(); });
        contents.on('before-input-event', (event, input) => {
            if (live !== current || input.type !== 'keyDown' || input.isAutoRepeat || input.alt || input.meta || input.control) return;
            const actions = { Escape: dispose, F11: fullscreen, b: black, B: black };
            if (!Object.hasOwn(actions, input.key)) return;
            event.preventDefault();
            actions[input.key]();
        });
        contents.on('did-finish-load', () => {
            if (live !== current || win.isDestroyed()) return;
            // A renderer reload loses its subscriptions. Restore the curtain before any lyrics.
            if (current.ready) {
                contents.send('projection-frame', 'black', current.black);
                for (const [name, data] of current.latest) {
                    if (name !== 'black') contents.send('projection-frame', name, data);
                }
                return;
            }
            current.ready = true;
            notifyPlayer();
            if (target.fullscreen) {
                timeline.clearDisplay(target.displayId);
                win.setFullScreen(true);
            }
            win.showInactive();
            report();
        });
        report();
        loadAppEntry(win, { obs: '1', splash: '0', projection: '1' });
    }

    ipcMain.on('projection-command', (event, command) => {
        const sender = timeline.playerFor(event.sender) || event.sender;
        if (!isTrustedMainWindowContents(sender) || (live && live.sender !== sender)) return;
        if (command === 'toggle') {
            if (live) close();
            else open(sender);
        } else if (command === 'black') black();
        else if (command === 'fullscreen') fullscreen();
        else if (command === 'choose' && canChoose()) {
            const current = live;
            const player = BrowserWindow.fromWebContents(sender);
            const operator = () => screen.getDisplayMatching(player.getBounds()).id;
            const template = screen.getAllDisplays().map((display, index) => ({
                type: 'radio', checked: display.id === current.displayId,
                enabled: display.id !== operator(),
                label: (index + 1) + '   ' + display.bounds.width + ' × ' + display.bounds.height,
                click: () => {
                    if (live !== current || display.id === operator() || !screen.getAllDisplays().some(d => d.id === display.id)) return;
                    const move = () => {
                        if (live !== current || display.id === operator() || !screen.getAllDisplays().some(d => d.id === display.id)) return;
                        timeline.clearDisplay(display.id);
                        current.win.setBounds(display.bounds);
                        current.win.setFullScreen(true);
                    };
                    if (current.win.isFullScreen()) {
                        current.win.once('leave-full-screen', move);
                        current.win.setFullScreen(false);
                    } else move();
                },
            }));
            Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(event.sender) });
        }
    });
    ipcMain.on('projection-video', (event, video) => {
        if (live?.sender === event.sender && isTrustedMainWindowContents(event.sender)) publish('video', video);
    });
    return { active, canChoose, publish };
}

module.exports = { registerProjector, projectionTarget };
