import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { explore, type FormalAction } from './explorer';

// test/formal/spotifyConnect.model.test.ts
// Bounded exhaustive model for sources/spotify/main/connect.cjs: verifies that across arbitrary
// interleavings of start, report, stop, dispose, token resolution/rejection, dealer connection-id
// arrival, heartbeat ping/pong and pong timeout, socket close, PUT completion/401/404, and backoff
// timer firing:
// - at most one open socket and at most one in-flight PUT request exist at any time;
// - stale async callbacks after stop/dispose never mutate state or open sockets/PUTs;
// - once disposed (`stopped`), no new socket, timer, or PUT is ever created;
// - letting pending work settle eventually reaches a quiescent state.

const require = createRequire(import.meta.url);
const { createSpotifyConnect } = require('../../sources/spotify/main/connect.cjs') as {
    createSpotifyConnect: (options: Record<string, unknown>) => {
        start(): void;
        stop(): void;
        dispose(): void;
        report(raw: unknown): void;
        status(): { phase: string; connected: boolean; active: boolean };
    };
};

const TRACK_A = '4cOdK2wGLETKBW3PvgPWqT';
const TRACK_B = '7qiZfU4dY1lWllzX7mPBI3';

interface PendingPromise<T> {
    resolve: (value: T) => void;
    reject: (error: Error) => void;
}

interface ModelSocket {
    closed: boolean;
    readyState: number;
    handlers: Map<string, Array<(...args: unknown[]) => void>>;
    on(event: string, handler: (...args: unknown[]) => void): void;
    send(data: string): void;
    close(): void;
    emit(event: string, ...args: unknown[]): void;
}

interface PendingPut extends PendingPromise<Response> {
    connId: string;
}

interface System {
    connect: ReturnType<typeof createSpotifyConnect>;
    eligible: boolean;
    tokenWaits: Array<PendingPromise<string>>;
    putWaits: Array<PendingPut>;
    stalePutWaits: Array<PendingPut>;
    sockets: ModelSocket[];
    nextConnSeq: number;
    currentConnId: string | null;
    timers: Map<number, { fn: () => void; ms: number }>;
    nextTimerId: number;
    disposed: boolean;
    actionsAfterDispose: number;
}

const flush = async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

const openSockets = (s: System) => s.sockets.filter(ws => !ws.closed);
const findTimer = (s: System, ms: number) => {
    for (const [id, entry] of s.timers.entries()) {
        if (entry.ms === ms) return [id, entry] as const;
    }
    return null;
};

describe('Spotify Connect formal model', () => {
    it('preserves connection, concurrency, staleness, and shutdown invariants', async () => {
        const result = await explore<System, Record<string, unknown>>({
            name: 'spotifyConnect',
            maxDepth: 12,
            maxStates: 8000,
            setup: () => {
                const sys: System = {
                    connect: null as never,
                    eligible: true,
                    tokenWaits: [],
                    putWaits: [],
                    stalePutWaits: [],
                    sockets: [],
                    nextConnSeq: 1,
                    currentConnId: null,
                    timers: new Map(),
                    nextTimerId: 1,
                    disposed: false,
                    actionsAfterDispose: 0,
                };

                class ModelWebSocket implements ModelSocket {
                    static OPEN = 1;
                    closed = false;
                    readyState = 1;
                    handlers = new Map<string, Array<(...args: unknown[]) => void>>();

                    constructor() {
                        if (sys.disposed) sys.actionsAfterDispose += 1;
                        sys.sockets.push(this);
                    }

                    on(event: string, handler: (...args: unknown[]) => void) {
                        const list = this.handlers.get(event) ?? [];
                        list.push(handler);
                        this.handlers.set(event, list);
                    }

                    send() {}

                    close() {
                        this.closed = true;
                        this.readyState = 3;
                    }

                    emit(event: string, ...args: unknown[]) {
                        for (const handler of this.handlers.get(event) ?? []) handler(...args);
                    }
                }

                sys.connect = createSpotifyConnect({
                    accessToken: () => new Promise<string>((resolve, reject) => {
                        if (sys.disposed) sys.actionsAfterDispose += 1;
                        sys.tokenWaits.push({ resolve, reject });
                    }),
                    deviceId: () => 'a'.repeat(40),
                    fetch: (_url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => new Promise<Response>((resolve, reject) => {
                        if (sys.disposed) sys.actionsAfterDispose += 1;
                        const connId = init?.headers?.['X-Spotify-Connection-Id'] ?? '';
                        const entry: PendingPut = { resolve, reject, connId };
                        sys.putWaits.push(entry);
                        init?.signal?.addEventListener('abort', () => {
                            const idx = sys.putWaits.indexOf(entry);
                            if (idx >= 0) sys.putWaits.splice(idx, 1);
                            reject(new Error('aborted'));
                        }, { once: true });
                    }),
                    isEligible: () => sys.eligible,
                    WebSocketClass: ModelWebSocket,
                    now: () => 10_000,
                    setTimer: (fn: () => void, ms: number) => {
                        if (sys.disposed) sys.actionsAfterDispose += 1;
                        const id = sys.nextTimerId;
                        sys.nextTimerId += 1;
                        sys.timers.set(id, { fn, ms });
                        return id;
                    },
                    clearTimer: (id: number) => {
                        sys.timers.delete(id);
                    },
                    log: () => {},
                    warn: () => {},
                });
                return sys;
            },
            actions: s => {
                const list: FormalAction<System>[] = [];
                const st = s.connect.status();
                if (!s.disposed && st.phase === 'idle') {
                    list.push({
                        label: 'start',
                        run: async sys => { sys.connect.start(); await flush(); },
                    });
                }
                if (!s.disposed) {
                    list.push({
                        label: 'reportA',
                        run: async sys => {
                            sys.connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 1000, durationMs: 10_000, volume: 0.5, loopMode: 'off' });
                            await flush();
                        },
                    });
                    list.push({
                        label: 'reportB',
                        run: async sys => {
                            sys.connect.report({ active: true, trackId: TRACK_B, isPlaying: false, positionMs: 2000, durationMs: 10_000, volume: 0.8, loopMode: 'one' });
                            await flush();
                        },
                    });
                    list.push({
                        label: 'stop',
                        run: async sys => { sys.connect.stop(); await flush(); },
                    });
                    list.push({
                        label: 'dispose',
                        run: async sys => { sys.disposed = true; sys.connect.dispose(); await flush(); },
                    });
                }
                if (s.tokenWaits.length > 0) {
                    list.push({
                        label: 'tokenOk',
                        run: async sys => { sys.tokenWaits.shift()!.resolve('tok'); await flush(); },
                    });
                    list.push({
                        label: 'tokenErr',
                        run: async sys => { sys.tokenWaits.shift()!.reject(new Error('net')); await flush(); },
                    });
                }
                const live = openSockets(s);
                if (live.length > 0) {
                    if (st.phase === 'connecting') {
                        list.push({
                            label: 'connId',
                            run: async sys => {
                                const ws = openSockets(sys)[0];
                                const cid = `cid-${sys.nextConnSeq}`;
                                sys.nextConnSeq += 1;
                                sys.currentConnId = cid;
                                ws?.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': cid } }));
                                await flush();
                            },
                        });
                    }
                    list.push({
                        label: 'wsClose',
                        run: async sys => {
                            const ws = openSockets(sys)[0];
                            if (ws) {
                                ws.closed = true;
                                ws.readyState = 3;
                                sys.currentConnId = null;
                                ws.emit('close');
                            }
                            await flush();
                        },
                    });
                }
                if (s.putWaits.length > 0) {
                    list.push({
                        label: 'put200',
                        run: async sys => { sys.putWaits.shift()!.resolve(new Response('{}', { status: 200 })); await flush(); },
                    });
                    list.push({
                        label: 'put401',
                        run: async sys => { sys.putWaits.shift()!.resolve(new Response('', { status: 401 })); await flush(); },
                    });
                    list.push({
                        label: 'put404',
                        run: async sys => { sys.putWaits.shift()!.resolve(new Response('', { status: 404 })); await flush(); },
                    });
                }
                if (st.phase === 'ready') {
                    const pingEntry = findTimer(s, 30_000);
                    const pongEntry = findTimer(s, 10_000);
                    if (pingEntry && !pongEntry) {
                        list.push({
                            label: 'pingFire',
                            run: async sys => {
                                const found = findTimer(sys, 30_000);
                                if (found) {
                                    sys.timers.delete(found[0]);
                                    found[1].fn();
                                }
                                await flush();
                            },
                        });
                    }
                    if (pongEntry) {
                        list.push({
                            label: 'pong',
                            run: async sys => {
                                const ws = openSockets(sys)[0];
                                ws?.emit('message', JSON.stringify({ type: 'pong' }));
                                await flush();
                            },
                        });
                        list.push({
                            label: 'pongTimeout',
                            run: async sys => {
                                const found = findTimer(sys, 10_000);
                                if (found) {
                                    sys.timers.delete(found[0]);
                                    found[1].fn();
                                }
                                await flush();
                            },
                        });
                    }
                }
                if (st.phase === 'connecting' && findTimer(s, 15_000) !== null) {
                    list.push({
                        label: 'connectTimeout',
                        run: async sys => {
                            const found = findTimer(sys, 15_000);
                            if (found) {
                                sys.timers.delete(found[0]);
                                sys.currentConnId = null;
                                found[1].fn();
                            }
                            await flush();
                        },
                    });
                }
                if (s.timers.size > 0 && st.phase === 'backoff') {
                    list.push({
                        label: 'backoffFire',
                        run: async sys => {
                            const entry = sys.timers.entries().next().value;
                            if (entry) {
                                sys.timers.delete(entry[0]);
                                entry[1].fn();
                            }
                            await flush();
                        },
                    });
                }
                return list;
            },
            observe: s => {
                const st = s.connect.status();
                return {
                    phase: st.phase,
                    connected: st.connected,
                    active: st.active,
                    openWs: openSockets(s).length,
                    tokenWaits: Math.min(s.tokenWaits.length, 3),
                    putWaits: Math.min(s.putWaits.length, 3),
                    hasTimer: s.timers.size > 0,
                    hasPongTimer: findTimer(s, 10_000) !== null,
                    disposed: s.disposed,
                };
            },
            invariants: {
                atMostOneOpenSocket: (_obs, s) => (
                    openSockets(s).length <= 1 ? null : `expected <= 1 open socket, got ${openSockets(s).length}`
                ),
                atMostOneInFlightPut: (_obs, s) => (
                    s.putWaits.length <= 1 ? null : `expected <= 1 in-flight PUT, got ${s.putWaits.length}`
                ),
                readyRequiresOpenSocket: (obs, s) => (
                    obs.phase !== 'ready' || openSockets(s).length === 1
                        ? null
                        : 'phase is ready without an open socket'
                ),
                stoppedHasNoResources: (obs, s) => (
                    obs.phase !== 'stopped' || (openSockets(s).length === 0 && s.timers.size === 0)
                        ? null
                        : 'stopped phase still holds socket or timer'
                ),
                noActionsAfterDispose: (_obs, s) => (
                    s.actionsAfterDispose === 0 ? null : `created ${s.actionsAfterDispose} resource(s) after dispose`
                ),
            },
            eventually: {
                settlesAfterStop: {
                    drive: async sys => {
                        sys.connect.stop();
                        await flush();
                        while (sys.tokenWaits.length > 0) {
                            sys.tokenWaits.shift()!.resolve('late');
                            await flush();
                        }
                        while (sys.putWaits.length > 0) {
                            sys.putWaits.shift()!.resolve(new Response('{}', { status: 200 }));
                            await flush();
                        }
                    },
                    holds: (obs, s) => (
                        (obs.phase === 'idle' || obs.phase === 'stopped') && openSockets(s).length === 0 && s.timers.size === 0
                            ? null
                            : `did not settle cleanly: phase=${String(obs.phase)}, openWs=${openSockets(s).length}, timers=${s.timers.size}`
                    ),
                },
            },
        });

        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(20);
    });

    it('stale PUT 404 resolving after a newer connection opens never closes the new socket', async () => {
        const result = await explore<System, Record<string, unknown>>({
            name: 'spotifyConnect-stale-put-404',
            maxDepth: 10,
            maxStates: 2000,
            setup: () => {
                const sys: System = {
                    connect: null as never,
                    eligible: true,
                    tokenWaits: [],
                    putWaits: [],
                    stalePutWaits: [],
                    sockets: [],
                    nextConnSeq: 1,
                    currentConnId: null,
                    timers: new Map(),
                    nextTimerId: 1,
                    disposed: false,
                    actionsAfterDispose: 0,
                };

                class ModelWebSocket implements ModelSocket {
                    static OPEN = 1;
                    closed = false;
                    readyState = 1;
                    handlers = new Map<string, Array<(...args: unknown[]) => void>>();

                    constructor() {
                        sys.sockets.push(this);
                    }

                    on(event: string, handler: (...args: unknown[]) => void) {
                        const list = this.handlers.get(event) ?? [];
                        list.push(handler);
                        this.handlers.set(event, list);
                    }

                    send() {}

                    close() {
                        this.closed = true;
                        this.readyState = 3;
                    }

                    emit(event: string, ...args: unknown[]) {
                        for (const handler of this.handlers.get(event) ?? []) handler(...args);
                    }
                }

                sys.connect = createSpotifyConnect({
                    accessToken: async () => 'tok',
                    deviceId: () => 'a'.repeat(40),
                    // Models a response that already arrived on the wire before abort took effect.
                    fetch: (_url: string, init?: { headers?: Record<string, string> }) => new Promise<Response>((resolve, reject) => {
                        const connId = init?.headers?.['X-Spotify-Connection-Id'] ?? '';
                        sys.putWaits.push({ resolve, reject, connId });
                    }),
                    WebSocketClass: ModelWebSocket,
                    now: () => 10_000,
                    setTimer: (fn: () => void, ms: number) => {
                        const id = sys.nextTimerId;
                        sys.nextTimerId += 1;
                        sys.timers.set(id, { fn, ms });
                        return id;
                    },
                    clearTimer: (id: number) => {
                        sys.timers.delete(id);
                    },
                    log: () => {},
                    warn: () => {},
                });
                return sys;
            },
            actions: s => {
                const list: FormalAction<System>[] = [];
                const st = s.connect.status();
                if (st.phase === 'idle') {
                    list.push({ label: 'start', run: async sys => { sys.connect.start(); await flush(); } });
                }
                const live = openSockets(s);
                if (live.length > 0 && st.phase === 'connecting') {
                    list.push({
                        label: 'connId',
                        run: async sys => {
                            const ws = openSockets(sys)[0];
                            const cid = `cid-${sys.nextConnSeq}`;
                            sys.nextConnSeq += 1;
                            sys.currentConnId = cid;
                            ws?.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': cid } }));
                            await flush();
                        },
                    });
                }
                if (live.length > 0 && st.phase === 'ready' && s.nextConnSeq <= 2) {
                    list.push({
                        label: 'wsClose',
                        run: async sys => {
                            const ws = openSockets(sys)[0];
                            if (ws) {
                                ws.closed = true;
                                ws.readyState = 3;
                                sys.currentConnId = null;
                                ws.emit('close');
                            }
                            await flush();
                        },
                    });
                }
                if (st.phase === 'backoff' && s.timers.size > 0) {
                    list.push({
                        label: 'backoffFire',
                        run: async sys => {
                            const entry = sys.timers.entries().next().value;
                            if (entry) {
                                sys.timers.delete(entry[0]);
                                entry[1].fn();
                            }
                            await flush();
                        },
                    });
                }
                const staleIdx = s.putWaits.findIndex(p => p.connId !== s.currentConnId);
                if (st.phase === 'ready' && staleIdx >= 0) {
                    list.push({
                        label: 'stalePut404OnNewConn',
                        run: async sys => {
                            const idx = sys.putWaits.findIndex(p => p.connId !== sys.currentConnId);
                            if (idx >= 0) {
                                sys.putWaits.splice(idx, 1)[0].resolve(new Response('', { status: 404 }));
                                await flush();
                            }
                        },
                    });
                }
                const currentIdx = s.putWaits.findIndex(p => p.connId === s.currentConnId);
                if (currentIdx >= 0) {
                    list.push({
                        label: 'put200',
                        run: async sys => {
                            const idx = sys.putWaits.findIndex(p => p.connId === sys.currentConnId);
                            if (idx >= 0) {
                                sys.putWaits.splice(idx, 1)[0].resolve(new Response('{}', { status: 200 }));
                                await flush();
                            }
                        },
                    });
                }
                return list;
            },
            observe: s => ({
                phase: s.connect.status().phase,
                openWs: openSockets(s).length,
                hasStalePut: s.putWaits.some(p => p.connId !== s.currentConnId),
                hasCurrentPut: s.putWaits.some(p => p.connId === s.currentConnId),
                connStep: Math.min(s.nextConnSeq, 3),
            }),
            invariants: {
                atMostOneOpenSocket: (_obs, s) => (
                    openSockets(s).length <= 1 ? null : `expected <= 1 open socket, got ${openSockets(s).length}`
                ),
            },
            transitions: {
                stalePut404DoesNotKillNewConn: (before, label, after) => (
                    label !== 'stalePut404OnNewConn' || (before.phase === 'ready' && after.phase === 'ready' && after.openWs === 1)
                        ? null
                        : `stale PUT 404 broke newer connection: before=${String(before.phase)}, after=${String(after.phase)}`
                ),
            },
        });

        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(5);
    });
});
