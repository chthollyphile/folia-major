'use strict';

// electron/wallpaperTextInputPreload.cjs
// The typing window's own preload (wallpaper-input.html). It exposes only the four messages that
// window needs and nothing of the app's bridge: the page has no access to the main window's IPC
// surface (D605). The main process validates every message against the session it opened.

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL = 'wallpaper-text-input-overlay';

contextBridge.exposeInMainWorld('wallpaperInput', {
    ready: () => ipcRenderer.send(CHANNEL, { kind: 'ready' }),
    // `kind` last: a caller cannot replace it with a spread.
    changed: message => ipcRenderer.send(CHANNEL, { ...message, kind: 'changed' }),
    commit: message => ipcRenderer.send(CHANNEL, { ...message, kind: 'commit' }),
    onInit: (callback) => {
        const listener = (_event, init) => callback(init);
        ipcRenderer.on('wallpaper-text-input-init', listener);
        return () => ipcRenderer.removeListener('wallpaper-text-input-init', listener);
    },
});
