const { contextBridge, ipcRenderer } = require('electron');

// No player APIs or raw IPC in the operator window.
contextBridge.exposeInMainWorld('timeline', {
    project: action => ipcRenderer.send('projection-command', action),
    onUpdate(callback) {
        const receive = (_event, update) => callback(update);
        ipcRenderer.on('timeline-update', receive);
        return () => ipcRenderer.removeListener('timeline-update', receive);
    },
    seek: (id, index) => ipcRenderer.send('timeline-seek', id, index),
    lock: (token, value) => ipcRenderer.send('timeline-lock-background', token, value),
    timestamps: visible => ipcRenderer.send('timeline-timestamps', visible),
});
