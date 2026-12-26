const { contextBridge, ipcRenderer } = require('electron');

// Only receive the local playback picture. Replay the latest values if React subscribes late.
const latest = new Map();
const listeners = new Map();
const subscribe = name => callback => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    const group = listeners.get(name);
    group.add(callback);
    if (latest.has(name)) callback(latest.get(name));
    return () => { group.delete(callback); };
};
ipcRenderer.on('projection-frame', (_event, name, value) => {
    latest.set(name, value);
    if (name === 'black') document.documentElement.classList.toggle('vj-black', value);
    else listeners.get(name)?.forEach(callback => callback(value));
});
contextBridge.exposeInMainWorld('foliaProjection', {
    onConfig: subscribe('config'), onClock: subscribe('clock'), onAudio: subscribe('audio'), onVideo: subscribe('video'),
});
window.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = 'html{background:#000!important} *{cursor:none!important} #root{pointer-events:none!important} html.vj-black body{opacity:0!important}';
    document.head.append(style);
});
