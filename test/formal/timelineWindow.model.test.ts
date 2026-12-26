import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import { explore, type FormalAction } from './explorer';

// Drive the actual timeline IPC handlers with a slow first load and a shorter replacement song.
const { registerTimeline } = createRequire(import.meta.url)('../../electron/timeline/host.cjs') as {
    registerTimeline: (dependencies: object) => void;
};
const song = (id: string) => ({
    type: 'song', id, labels: { title: 'Timeline' }, active: -1, disabled: false,
    lines: (id === 'A' ? [0, 30] : [5]).map(startTime => ({ startTime, fullText: id })),
});
type Session = { owner: string; song: ReturnType<typeof song>; ready: boolean };

function setup() {
    const ipcMain = new EventEmitter();
    const messages: unknown[] = [];
    const contents = (target: string) => Object.assign(new EventEmitter(), {
        send: (channel: string, payload: unknown) => messages.push([target, channel, structuredClone(payload)]),
        setWindowOpenHandler: () => undefined,
        isDestroyed: () => false,
    });
    const main = contents('player');
    const display = { id: 1, workArea: { x: 0, y: 0, width: 1280, height: 720 } };
    const screen = Object.assign(new EventEmitter(), {
        getAllDisplays: () => [display], getDisplayMatching: () => display, getPrimaryDisplay: () => display,
    });
    const windows: Panel[] = [];
    class Panel extends EventEmitter {
        webContents = contents('panel');
        visible = false;
        destroyed = false;
        constructor() { super(); windows.push(this); }
        static fromWebContents() { return { getBounds: () => display.workArea, isAlwaysOnTop: () => false }; }
        isDestroyed() { return this.destroyed; }
        isMinimized() { return false; }
        focus() { if (!this.visible) throw new Error('focused before ready'); }
        destroy() { this.destroyed = true; this.emit('closed'); }
        show() { this.visible = true; }
        setMenu() { return undefined; }
        loadFile() { return Promise.resolve(); }
    }
    registerTimeline({ ipcMain, screen, BrowserWindow: Panel, isTrustedMainWindowContents: (s: unknown) => s === main });
    return {
        windows, main, screen, messages, session: null as Session | null, expected: [] as unknown[], last: '',
        publish(owner: string, update: object, sender: unknown = main) {
            ipcMain.emit('timeline-publish', { sender }, owner, structuredClone(update));
        },
        seek(sender: unknown, id: string, index: number) { ipcMain.emit('timeline-seek', { sender }, id, index); },
    };
}
type System = ReturnType<typeof setup>;

function actions(s: System): FormalAction<System>[] {
    const list: FormalAction<System>[] = [];
    const add = (label: string, effect: () => void, ...expected: unknown[]) => {
        list.push({ label, run: () => {
            s.messages.length = 0;
            s.expected = expected;
            s.last = label;
            effect();
        } });
    };
    const session = s.session;
    const owner = session?.owner ?? 'one';
    const other = owner === 'one' ? 'two' : 'one';
    const id = session?.song.id ?? 'A';
    const next = id === 'A' ? 'B' : 'A';
    const stale = s.windows.filter(window => window.destroyed).at(-1);
    const closed = ['player', 'timeline-action', { type: 'closed', owner }];
    const update = (payload: object) => ['panel', 'timeline-update', payload];
    const open = (key: string) => {
        s.session = { owner: key, song: song(id), ready: false };
        s.publish(key, s.session.song);
    };
    add('foreign publish', () => s.publish(owner, song(next), new EventEmitter()));
    if (stale) add('late panel', () => {
        stale.webContents.emit('did-finish-load');
        s.seek(stale.webContents, id, 0);
    });
    if (!session) {
        add('open', () => open(owner));
        return list;
    }
    const panel = s.windows.at(-1)!;
    const { ready, song: current } = session;
    const replace = song(next);
    const disabled = { type: 'disabled', id, disabled: !current.disabled };
    const active = { type: 'current', id, active: current.active === -1 ? 0 : -1 };
    add('replace window', () => open(other), closed);
    add('request focus', () => s.publish(owner, { type: 'focus' }));
    add('dismiss', () => { s.publish(owner, { type: 'close' }); s.session = null; });
    add('close', () => { panel.destroy(); s.session = null; }, closed);
    add('view change', () => { s.main.emit('did-start-loading'); });
    add('reload', () => { s.main.emit('did-navigate'); s.session = null; }, closed);
    add('stale owner', () => s.publish(other, { type: 'close' }));
    add('stale disable', () => s.publish(owner, { ...disabled, id: next }));
    if (!ready) add('ready', () => {
        panel.webContents.emit('did-finish-load');
        session.ready = true;
    }, update(current));
    const delivery = (payload: object) => ready ? [update(payload)] : [];
    add('switch', () => { session.song = replace; s.publish(owner, replace); }, ...delivery(replace));
    add('disable', () => {
        current.disabled = disabled.disabled;
        s.publish(owner, disabled);
    }, ...delivery(disabled));
    add('advance', () => {
        current.active = active.active;
        s.publish(owner, active);
    }, ...delivery(active));
    add('foreign seek', () => s.seek(s.main, id, 0));
    add('stale seek', () => s.seek(panel.webContents, next, 0));
    for (const index of [-1, 0, 0.5, 1, 2]) {
        const valid = ready && !current.disabled && (index === 0 || (index === 1 && id === 'A'));
        const action = ['player', 'timeline-action', { type: 'seek', owner, id, index }];
        add(`seek ${index}`, () => s.seek(panel.webContents, id, index), ...(valid ? [action] : []));
    }
    return list;
}

it('keeps only the live timeline in control of the current lyrics', async () => {
    const result = await explore({
        name: 'timelineWindow', setup, actions, maxDepth: 12,
        observe: s => ({
            session: s.session, stale: s.windows.some(w => w.destroyed), last: s.last,
            live: s.windows.filter(w => !w.destroyed).map(w => w.visible),
            listeners: [s.screen.listenerCount('display-removed'), ...['did-navigate', 'render-process-gone', 'destroyed']
                .map(event => s.main.listenerCount(event))],
            error: isDeepStrictEqual(s.messages, s.expected) ? null : JSON.stringify([s.messages, s.expected]),
        }),
        transitions: { 'exact IPC delivery': (_before, _label, after) => after.error },
        invariants: {
            'one panel until closed': ({ session, live }) =>
                isDeepStrictEqual(live, session ? [session.ready] : []) ? null : 'wrong window visibility',
            'no leaked listeners': ({ session, listeners }) =>
                listeners.every(n => n === Number(Boolean(session))) ? null : 'wrong subscription count',
        },
        eventually: {
            'the pending load presents the latest song or stays closed': {
                drive: s => actions(s).find(a => a.label === 'ready')?.run(s),
                holds: ({ session, live, error }) => error ??
                    (isDeepStrictEqual(live, session ? [true] : []) ? null : 'panel did not settle'),
            },
        },
    });
    expect(result.exhausted).toBe(true);
    expect(result.states).toBeGreaterThan(32);
});
