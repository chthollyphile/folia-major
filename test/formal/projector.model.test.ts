import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import { explore, type FormalAction } from './explorer';

// Exercise the real projection handlers. Old windows can still deliver late Electron events.
const { registerProjector } = createRequire(import.meta.url)('../../electron/projector/host.cjs') as {
    registerProjector(options: object): { active(): boolean; canChoose(): boolean; publish(name: string, data: unknown): void };
};

function setup() {
    const main = Object.assign(new EventEmitter(), { isDestroyed: (): boolean => false });
    const ipcMain = new EventEmitter();
    const panel = {};
    const displays = [1, 2].map(id => {
        const bounds = { x: (id - 1) * 1280, y: 0, width: 1280, height: 720 };
        return { id, bounds, workArea: bounds };
    });
    const screen = Object.assign(new EventEmitter(), {
        getAllDisplays: () => displays,
        getDisplayMatching: (bounds: { x: number }) => displays[Number(bounds.x > 0)],
    });
    const messages: unknown[] = [];
    const windows: Audience[] = [];
    class Audience extends EventEmitter {
        muted = false;
        shown = false;
        closed = false;
        full = false;
        webContents = Object.assign(new EventEmitter(), {
            isDestroyed: () => this.closed,
            setWindowOpenHandler: () => undefined,
            setAudioMuted: (value: boolean) => { this.muted = value; },
            send: (...args: unknown[]) => messages.push(this.closed || this !== windows.at(-1) ? 'obsolete' : args),
        });
        constructor() { super(); windows.push(this); }
        static fromWebContents() { return { getBounds: () => displays[0].bounds, isDestroyed: () => false }; }
        isDestroyed() { return this.closed; }
        destroy() { this.closed = true; this.emit('closed'); }
        getBounds() { return displays[1].bounds; }
        setMenu() { return undefined; }
        isFullScreen() { return this.full; }
        setFullScreen(value: boolean) { this.full = value; }
        showInactive() { this.shown = true; }
    }
    const status = { active: false, ready: false, black: false };
    const host = registerProjector({
        ipcMain, screen, BrowserWindow: Audience,
        timeline: {
            playerFor: (sender: unknown) => sender === panel ? main : null,
            report: (value: typeof status) => Object.assign(status, value),
            clearDisplay: () => undefined,
        },
        isTrustedMainWindowContents: (sender: unknown) => sender === main,
        loadAppEntry: () => undefined,
        notifyPlayer: () => messages.push('notify'),
    });
    return {
        main, panel, ipcMain, screen, windows, host, status, messages,
        open: false, ready: false, black: false, expected: [] as unknown[], last: '',
        command(sender: unknown, command: string) { ipcMain.emit('projection-command', { sender }, command); },
    };
}
type System = ReturnType<typeof setup>;

it('refreshes the display command when an external screen connects to a running preview', () => {
    const s = setup();
    const displays = s.screen.getAllDisplays();
    const external = displays.pop()!;
    s.command(s.main, 'toggle');
    s.windows[0].webContents.emit('did-finish-load');
    expect(s.host.active()).toBe(true);
    expect(s.host.canChoose()).toBe(false);
    s.command(s.main, 'choose');
    displays.push(external);
    s.screen.emit('display-added', {}, external);
    expect(s.host.canChoose()).toBe(true);
    displays.pop();
    s.screen.emit('display-removed', {}, external);
    expect(s.host.canChoose()).toBe(false);
    expect(s.host.active()).toBe(true);
    expect(s.messages).toEqual(['notify', 'notify', 'notify']);
    s.command(s.main, 'toggle');
});

function actions(s: System): FormalAction<System>[] {
    const list: FormalAction<System>[] = [];
    function add(label: string, effect: () => void, ...expected: unknown[]) {
        list.push({ label, run: () => {
            s.messages.length = 0;
            s.last = label;
            s.expected = expected;
            effect();
        } });
    }
    const changed = s.ready ? ['notify'] : [];
    const finish = () => { s.open = false; s.ready = false; s.black = false; };
    const frame = (name: string, payload: unknown) => s.ready ? [['projection-frame', name, payload]] : [];
    for (const [name, sender] of [['main', s.main], ['panel', s.panel]] as const) {
        add(name + ' toggle', () => {
            s.command(sender, 'toggle');
            if (s.open) finish();
            else s.open = true;
        }, ...changed);
    }
    add('foreign toggle', () => s.command({}, 'toggle'));
    add('black', () => {
        s.command(s.panel, 'black');
        if (s.ready) s.black = !s.black;
    }, ...frame('black', !s.black));
    add('clock', () => s.host.publish('clock', 24), ...frame('clock', 24));
    add('config', () => s.host.publish('config', { nowPlayingCard: {} }), ...frame('config', { nowPlayingCard: null }));
    add('video', () => { s.ipcMain.emit('projection-video', { sender: s.main }, {}); }, ...frame('video', {}));
    add('panel video', () => { s.ipcMain.emit('projection-video', { sender: s.panel }, {}); });
    const old = s.windows.filter(w => w.closed).at(-1);
    if (old) add('obsolete callbacks', () => {
        old.webContents.emit('did-finish-load');
        old.webContents.emit('render-process-gone');
        s.command(old.webContents, 'toggle');
    });
    if (!s.open) return list;
    const win = s.windows.at(-1)!;
    if (!s.ready) add('loaded', () => { win.webContents.emit('did-finish-load'); s.ready = true; }, 'notify');
    add('close', () => { win.destroy(); finish(); }, ...changed);
    add('player lost', () => {
        s.main.isDestroyed = () => true;
        s.main.emit('destroyed');
        finish();
        s.main.isDestroyed = () => false;
    });
    add('audience lost', () => { win.webContents.emit('render-process-gone'); finish(); }, ...changed);
    for (const id of [1, 2]) {
        add('disconnect ' + id, () => { s.screen.emit('display-removed', {}, { id }); finish(); }, ...changed);
    }
    return list;
}

it('isolates the current projection across close, reopen, load, blackout and display changes', async () => {
    const result = await explore({
        name: 'projector', setup, actions, maxDepth: 10,
        observe: s => ({
            last: s.last, stale: s.windows.some(w => w.closed),
            open: s.open, ready: s.ready, black: s.black,
            reported: [s.status.active, s.status.ready, s.status.black, s.host.active(), s.host.canChoose()],
            live: s.windows.filter(w => !w.closed).map(w => [w.shown, w.muted]),
            listeners: [s.screen.listenerCount('display-removed'), s.screen.listenerCount('display-added'),
                ...['destroyed', 'did-navigate', 'render-process-gone'].map(event => s.main.listenerCount(event))],
            error: isDeepStrictEqual(s.messages, s.expected) ? null : JSON.stringify([s.messages, s.expected]),
        }),
        transitions: { 'frames and status changes reach only the current session': (_before, _label, after) => after.error },
        invariants: {
            'accurate timeline status': ({ open, ready, black, reported }) =>
                isDeepStrictEqual(reported, [open, ready, black, ready, ready]) ? null : 'incorrect projection status',
            'one silent window': ({ open, ready, live }) =>
                isDeepStrictEqual(live, open ? [[ready, true]] : []) ? null : 'wrong audience window',
            'listeners released': ({ open, listeners }) => listeners.every(n => n === Number(open)) ? null : 'listener leak',
        },
        eventually: {
            'finishing any pending load shows the current window only': {
                drive: s => actions(s).find(a => a.label === 'loaded')?.run(s),
                holds: ({ open, live, error }) => error ??
                    (isDeepStrictEqual(live, open ? [[true, true]] : []) ? null : 'load did not settle'),
            },
        },
    });
    expect(result.exhausted).toBe(true);
    expect(result.states).toBeGreaterThan(24);
});
