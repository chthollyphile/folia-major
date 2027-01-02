import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import type { FoliumClientApi, FoliumEventMap, FoliumLoopMode, FoliumQueueItem, FoliumSong } from '@folia/folium';
import { startSpotifyConnect } from '../../../sources/spotify/client/spotifyConnect';

// test/unit/spotify/spotifyConnect.test.ts — unit tests for the Spotify Connect main protocol
// module (sources/spotify/main/connect.cjs) and client playback bridge (spotifyConnect.ts).

const require = createRequire(import.meta.url);
const {
    DEVICE_NAME,
    MAX_VOLUME,
    buildPutStateBody,
    createSpotifyConnect,
    normalizeReport,
    parseDealerCommand,
    parseHttpProxy,
} = require('../../../sources/spotify/main/connect.cjs') as {
    DEVICE_NAME: string;
    MAX_VOLUME: number;
    normalizeReport: (raw: unknown) => Record<string, unknown> | null;
    parseDealerCommand: (msg: unknown) => Record<string, unknown> | null;
    parseHttpProxy: (pac: unknown) => { protocol: string; host: string; port: number } | null;
    buildPutStateBody: (args: Record<string, unknown>) => Record<string, unknown>;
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
const TRACK_C = '0VjIjW4GlUZAMYd2vXMi3b';

class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    closed = false;
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();

    constructor(public readonly url: string) {
        FakeSocket.instances.push(this);
    }

    static instances: FakeSocket[] = [];

    on(event: string, handler: (...args: unknown[]) => void) {
        const list = this.handlers.get(event) ?? [];
        list.push(handler);
        this.handlers.set(event, list);
    }

    send(data: string) {
        this.sent.push(data);
    }

    close() {
        this.closed = true;
        this.readyState = 3;
    }

    emit(event: string, ...args: unknown[]) {
        for (const handler of this.handlers.get(event) ?? []) handler(...args);
    }
}

const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('Spotify Connect main module (connect.cjs)', () => {
    it('parses dealer player and volume commands accurately', () => {
        expect(parseDealerCommand({
            type: 'request',
            key: 'k1',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'pause' } },
        })).toEqual({ type: 'pause' });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k2',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'seek_to', value: 42_500 } },
        })).toEqual({ type: 'seek', positionMs: 42_500 });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k3',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    options: { skip_to: { track_uri: `spotify:track:${TRACK_A}` }, seek_to: 1200 },
                },
            },
        })).toEqual({ type: 'play', trackId: TRACK_A, positionMs: 1200 });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k4',
            message_ident: 'hm://connect-state/v1/connect/volume',
            payload: { volume: Math.round(MAX_VOLUME / 2) },
        })).toEqual({ type: 'volume', volume: expect.closeTo(0.5, 2) });

        // Protobuf SetVolumeCommand: field 1 varint = 32768 (0x08 0x80 0x80 0x02)
        const protoVolume = Buffer.from([0x08, 0x80, 0x80, 0x02]).toString('base64');
        expect(parseDealerCommand({
            type: 'message',
            uri: 'hm://connect-state/v1/connect/volume',
            payloads: [protoVolume],
        })).toEqual({ type: 'volume', volume: expect.closeTo(0.5, 2) });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k5',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'set_options', shuffling_context: true, repeating_context: true, repeating_track: false } },
        })).toEqual({ type: 'options', shuffling: true, repeat: 'all' });

        // Playlist / Liked Songs play commands referencing context.pages by track_uid, track_index, or first track
        expect(parseDealerCommand({
            type: 'request',
            key: 'k6',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: {
                        uri: 'spotify:user:test:collection',
                        pages: [{ tracks: [{ uri: `spotify:track:${TRACK_A}`, uid: 'u1' }, { uri: `spotify:track:${TRACK_B}`, uid: 'u2' }] }],
                    },
                    options: { skip_to: { track_uid: 'u2' } },
                },
            },
        })).toEqual({ type: 'play', trackId: TRACK_B, positionMs: 0 });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k7',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: {
                        uri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
                        pages: [{ tracks: [{ uri: `spotify:track:${TRACK_A}` }, { uri: `spotify:track:${TRACK_C}` }] }],
                    },
                    options: { skip_to: { page_index: 0, track_index: 1 } },
                },
            },
        })).toEqual({ type: 'play', trackId: TRACK_C, positionMs: 0 });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k8',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: {
                        uri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
                        pages: [{ tracks: [{ uri: `spotify:track:${TRACK_A}` }] }],
                    },
                },
            },
        })).toEqual({ type: 'play', trackId: TRACK_A, positionMs: 0 });

        // Unmatched track_uid on a playlist resolves via playPlaylistUid instead of silently playing track 0
        expect(parseDealerCommand({
            type: 'request',
            key: 'k9',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: {
                        uri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
                        pages: [{ tracks: [{ uri: `spotify:track:${TRACK_A}`, uid: 'u1' }] }],
                    },
                    options: { skip_to: { track_uid: 'missing-uid' } },
                },
            },
        })).toEqual({
            type: 'playPlaylistUid',
            playlistId: '37i9dQZF1DXcBWIGoYBM5M',
            trackUid: 'missing-uid',
            positionMs: 0,
        });

        // Unmatched track_uid on a non-playlist context (e.g. album) must return null rather than track 0
        expect(parseDealerCommand({
            type: 'request',
            key: 'k9b',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: {
                        uri: 'spotify:album:37i9dQZF1DXcBWIGoYBM5M',
                        pages: [{ tracks: [{ uri: `spotify:track:${TRACK_A}`, uid: 'u1' }] }],
                    },
                    options: { skip_to: { track_uid: 'missing-uid' } },
                },
            },
        })).toBeNull();

        // Out-of-page track_index falls back to a context lookup command instead of playing track 0
        expect(parseDealerCommand({
            type: 'request',
            key: 'k10',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: {
                        uri: 'spotify:user:test:collection',
                        pages: [{ tracks: [{ uri: `spotify:track:${TRACK_A}` }] }],
                    },
                    options: { skip_to: { track_index: 50 }, seek_to: 3000 },
                },
            },
        })).toEqual({ type: 'playContext', contextKind: 'liked', contextId: 'liked', trackIndex: 50, positionMs: 3000 });

        // Legacy user-scoped playlist URI is also accepted for context lookup
        expect(parseDealerCommand({
            type: 'request',
            key: 'k11',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'play',
                    context: { uri: 'spotify:user:alice:playlist:37i9dQZF1DXcBWIGoYBM5M' },
                    options: { skip_to: { track_index: 12 } },
                },
            },
        })).toEqual({ type: 'playContext', contextKind: 'playlist', contextId: '37i9dQZF1DXcBWIGoYBM5M', trackIndex: 12, positionMs: 0 });

        // TransferState protobuf: field 2 (Playback) -> field 2 (pos=12000), field 4 (is_paused=0), field 5 (ContextTrack field 1 = uri)
        const trackUriBytes = Buffer.from(`spotify:track:${TRACK_A}`, 'utf8');
        const contextTrack = Buffer.concat([Buffer.from([0x0a, trackUriBytes.length]), trackUriBytes]);
        const playbackBytes = Buffer.concat([
            Buffer.from([0x10, 0xe0, 0x5d]), // field 2 = 12000
            Buffer.from([0x20, 0x00]), // field 4 = 0 (not paused)
            Buffer.from([0x2a, contextTrack.length]),
            contextTrack,
        ]);
        const transferState = Buffer.concat([Buffer.from([0x12, playbackBytes.length]), playbackBytes]);
        expect(parseDealerCommand({
            type: 'request',
            key: 'k12',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'transfer', data: transferState.toString('base64') } },
        })).toEqual({ type: 'transfer', trackId: TRACK_A, positionMs: 12_000, paused: false });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k12b',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'skip_next', track: { uri: `spotify:track:${TRACK_C}` } } },
        })).toEqual({ type: 'next', trackId: TRACK_C });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k12c',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'skip_prev', track: { uid: TRACK_B } } },
        })).toEqual({ type: 'previous', trackId: TRACK_B });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k12d',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'add_to_queue', track: { uri: `spotify:track:${TRACK_A}` } } },
        })).toEqual({ type: 'enqueue', trackId: TRACK_A });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k12e',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'set_queue',
                    next_tracks: [
                        { uri: `spotify:track:${TRACK_B}`, metadata: { is_queued: 'true' } },
                        { uri: `spotify:track:${TRACK_C}`, provider: 'context' },
                    ],
                },
            },
        })).toEqual({ type: 'enqueue', trackId: TRACK_B });

        expect(parseDealerCommand({
            type: 'request',
            key: 'k12f',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                command: {
                    endpoint: 'set_queue',
                    next_tracks: [
                        { uri: `spotify:track:${TRACK_C}`, provider: 'context' },
                    ],
                },
            },
        })).toBeNull();

        expect(parseDealerCommand({ type: 'message' })).toBeNull();
    });

    it('builds connect-state payload with Folia device info and neighbor tracks', () => {
        const state = normalizeReport({
            active: true,
            trackId: TRACK_A,
            title: 'Song A',
            artist: 'Artist A',
            album: 'Album A',
            isPlaying: true,
            positionMs: 12_000,
            durationMs: 180_000,
            volume: 0.5,
            loopMode: 'one',
            shuffling: true,
            prevTrackIds: [TRACK_B],
            nextTrackIds: [TRACK_C, 'invalid-id'],
        });
        const body = buildPutStateBody({
            deviceId: 'a'.repeat(40),
            state,
            reason: 'PLAYER_STATE_CHANGED',
            nowMs: 1_700_000_000_000,
            sessionId: 'sess1',
            playbackId: 'play1',
        }) as unknown as {
            is_active: boolean;
            device: {
                device_info: { name: string; volume: number };
                player_state: {
                    track: { uri: string };
                    is_paused: boolean;
                    prev_tracks: Array<{ uri: string }>;
                    next_tracks: Array<{ uri: string }>;
                    options: { shuffling_context: boolean; repeating_track: boolean; repeating_context: boolean };
                };
            };
        };

        expect(body.is_active).toBe(true);
        expect(body.device.device_info.name).toBe(DEVICE_NAME);
        expect(body.device.device_info.volume).toBe(Math.round(0.5 * MAX_VOLUME));
        expect(body.device.player_state.track.uri).toBe(`spotify:track:${TRACK_A}`);
        expect(body.device.player_state.is_paused).toBe(false);
        expect(body.device.player_state.prev_tracks.map(t => t.uri)).toEqual([`spotify:track:${TRACK_B}`]);
        expect(body.device.player_state.next_tracks.map(t => t.uri)).toEqual([`spotify:track:${TRACK_C}`]);
        expect(body.device.player_state.options).toEqual({
            shuffling_context: true,
            repeating_track: true,
            repeating_context: false,
        });
    });

    it('registers device on dealer connection id, publishes reports, acks and forwards remote commands', async () => {
        FakeSocket.instances = [];
        const fetchMock = vi.fn<(url: string, init?: { body?: string }) => Promise<Response>>(async () => new Response('{}', { status: 200 }));
        const onCommand = vi.fn();
        const connect = createSpotifyConnect({
            accessToken: async () => 'secret-token-value',
            deviceId: () => 'd'.repeat(40),
            fetch: fetchMock,
            onCommand,
            WebSocketClass: FakeSocket,
            now: () => 100_000,
            log: () => {},
            warn: () => {},
        });

        connect.start();
        await flushMicrotasks();
        expect(FakeSocket.instances).toHaveLength(1);
        const ws = FakeSocket.instances[0];
        expect(ws.url).toContain('wss://dealer.spotify.com/?access_token=secret-token-value');

        ws.emit('message', JSON.stringify({
            type: 'message',
            headers: { 'Spotify-Connection-Id': 'conn-123' },
        }));
        await flushMicrotasks();

        expect(connect.status()).toEqual({ phase: 'ready', connected: true, active: false });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(`https://spclient.wg.spotify.com/connect-state/v1/devices/hobs_${'d'.repeat(40)}`);

        connect.report({
            active: true,
            trackId: TRACK_A,
            title: 'Song A',
            artist: 'Artist A',
            album: 'Album A',
            isPlaying: true,
            positionMs: 5000,
            durationMs: 200_000,
            volume: 0.8,
            loopMode: 'off',
            prevTrackIds: [],
            nextTrackIds: [TRACK_B],
        });
        await flushMicrotasks();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const putBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body ?? '{}'));
        expect(putBody.put_state_reason).toBe('PLAYER_STATE_CHANGED');
        expect(putBody.is_active).toBe(true);

        ws.emit('message', JSON.stringify({
            type: 'request',
            key: 'req-42',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: { command: { endpoint: 'skip_next' } },
        }));
        expect(ws.sent.map(line => JSON.parse(line))).toContainEqual({
            type: 'reply',
            key: 'req-42',
            payload: { success: true },
        });
        expect(onCommand).toHaveBeenCalledWith({ type: 'next' });

        connect.dispose();
        expect(ws.closed).toBe(true);
        expect(connect.status().phase).toBe('stopped');
    });

    it('does not let a stale epoch finally clear a newer epoch inFlight PUT lock', async () => {
        FakeSocket.instances = [];
        const tokenQueue: Array<(token: string) => void> = [];
        const putQueue: Array<(res: Response) => void> = [];
        const connect = createSpotifyConnect({
            accessToken: () => new Promise<string>(resolve => { tokenQueue.push(resolve); }),
            deviceId: () => 'd'.repeat(40),
            fetch: (_url: string, init?: { signal?: AbortSignal }) => new Promise<Response>((resolve, reject) => {
                putQueue.push(resolve);
                init?.signal?.addEventListener('abort', () => {
                    const idx = putQueue.indexOf(resolve);
                    if (idx >= 0) putQueue.splice(idx, 1);
                    reject(new Error('aborted'));
                }, { once: true });
            }),
            WebSocketClass: FakeSocket,
            now: () => 100_000,
            log: () => {},
            warn: () => {},
        });

        connect.start();
        await flushMicrotasks();
        tokenQueue.shift()!('tok-0');
        await flushMicrotasks();
        FakeSocket.instances[0].emit('message', JSON.stringify({
            type: 'message',
            headers: { 'Spotify-Connection-Id': 'conn-0' },
        }));
        await flushMicrotasks();
        // epoch 0 flushState is now waiting on tokenQueue[0]
        expect(tokenQueue).toHaveLength(1);
        const staleTokenResolve = tokenQueue.shift()!;

        // stop & restart -> epoch 1 opens a new socket and starts an in-flight PUT
        connect.stop();
        connect.start();
        await flushMicrotasks();
        tokenQueue.shift()!('tok-1');
        await flushMicrotasks();
        FakeSocket.instances[1].emit('message', JSON.stringify({
            type: 'message',
            headers: { 'Spotify-Connection-Id': 'conn-1' },
        }));
        await flushMicrotasks();
        tokenQueue.shift()!('tok-1-put');
        await flushMicrotasks();
        expect(putQueue).toHaveLength(1);

        // Stale epoch 0 token resolves late; must not clear epoch 1's inFlight lock
        staleTokenResolve('tok-0-late');
        await flushMicrotasks();

        connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 1000, durationMs: 10_000, volume: 0.7, loopMode: 'off' });
        await flushMicrotasks();
        expect(putQueue).toHaveLength(1);

        // Completing the first PUT flushes the queued report as the second PUT
        putQueue.shift()!(new Response('{}', { status: 200 }));
        await flushMicrotasks();
        tokenQueue.shift()!('tok-1-put-2');
        await flushMicrotasks();
        expect(putQueue).toHaveLength(1);

        connect.dispose();
        await flushMicrotasks();
        expect(putQueue).toHaveLength(0);
    });

    it('reconnects when dealer heartbeat pong times out or PUT returns 404', async () => {
        FakeSocket.instances = [];
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimerId = 1;
        let fetchStatus = 200;
        const connect = createSpotifyConnect({
            accessToken: async () => 'tok',
            deviceId: () => 'd'.repeat(40),
            fetch: async () => new Response('{}', { status: fetchStatus }),
            WebSocketClass: FakeSocket,
            setTimer: (fn: () => void, ms: number) => {
                const id = nextTimerId;
                nextTimerId += 1;
                timers.set(id, { fn, ms });
                return id;
            },
            clearTimer: (id: number) => { timers.delete(id); },
            log: () => {},
            warn: () => {},
        });

        const fireByMs = (ms: number) => {
            for (const [id, entry] of timers.entries()) {
                if (entry.ms === ms) {
                    timers.delete(id);
                    entry.fn();
                    return true;
                }
            }
            return false;
        };

        connect.start();
        await flushMicrotasks();
        const ws1 = FakeSocket.instances[0];
        ws1.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c1' } }));
        await flushMicrotasks();
        expect(connect.status().phase).toBe('ready');

        // Send ping and reply with pong: stays ready
        expect(fireByMs(30_000)).toBe(true);
        ws1.emit('message', JSON.stringify({ type: 'pong' }));
        expect(fireByMs(10_000)).toBe(false);
        expect(connect.status().phase).toBe('ready');

        // Send ping without pong: heartbeat timeout closes socket and enters backoff
        expect(fireByMs(30_000)).toBe(true);
        expect(fireByMs(10_000)).toBe(true);
        expect(ws1.closed).toBe(true);
        expect(connect.status().phase).toBe('backoff');

        // Backoff timer opens a new socket; PUT 404 triggers reconnect
        fetchStatus = 404;
        expect(fireByMs(2000)).toBe(true);
        await flushMicrotasks();
        const ws2 = FakeSocket.instances[1];
        ws2.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c2' } }));
        await flushMicrotasks();
        expect(ws2.closed).toBe(true);
        expect(connect.status().phase).toBe('backoff');

        connect.dispose();
        expect(timers.size).toBe(0);
    });

    it('cedes active state when another device takes over and echoes command ids on transfer', async () => {
        FakeSocket.instances = [];
        const fetchMock = vi.fn<(url: string, init?: { body?: string }) => Promise<Response>>(async () => new Response('{}', { status: 200 }));
        const onCommand = vi.fn();
        let clock = 500_000;
        const myId = 'd'.repeat(40);
        const connect = createSpotifyConnect({
            accessToken: async () => 'tok',
            deviceId: () => myId,
            fetch: fetchMock,
            onCommand,
            WebSocketClass: FakeSocket,
            now: () => clock,
            log: () => {},
            warn: () => {},
        });

        connect.start();
        await flushMicrotasks();
        const ws = FakeSocket.instances[0];
        ws.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c-1' } }));
        await flushMicrotasks();

        connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 90_000, durationMs: 200_000, volume: 0.8, loopMode: 'off' });
        await flushMicrotasks();

        // Cluster update naming our own hobs_<id> must NOT trigger cede
        ws.emit('message', JSON.stringify({
            type: 'message',
            uri: 'hm://connect-state/v1/cluster',
            payloads: [JSON.stringify({ cluster: { active_device_id: `hobs_${myId}` } })],
        }));
        await flushMicrotasks();
        expect(onCommand).not.toHaveBeenCalled();

        // Cluster update naming another device triggers cede and reports is_active: false
        ws.emit('message', JSON.stringify({
            type: 'message',
            uri: 'hm://connect-state/v1/cluster',
            payloads: [JSON.stringify({ cluster: { active_device_id: 'other-phone-id' } })],
        }));
        await flushMicrotasks();
        expect(onCommand).toHaveBeenCalledWith({ type: 'cede' });
        const cedePut = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}'));
        expect(cedePut.is_active).toBe(false);

        // Transfer back echoes last_command_* and resets has_been_playing_for_ms to 0
        clock = 510_000;
        ws.emit('message', JSON.stringify({
            type: 'request',
            key: 'k-xfer',
            message_ident: 'hm://connect-state/v1/player/command',
            payload: {
                id: 123456,
                sent_by_device_id: 'other-phone-id',
                command: { endpoint: 'transfer', options: { restore_paused: 'resume' } },
            },
        }));
        connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 120_000, durationMs: 200_000, volume: 0.8, loopMode: 'off' });
        await flushMicrotasks();
        const transferPut = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}'));
        expect(transferPut.is_active).toBe(true);
        expect(transferPut.has_been_playing_for_ms).toBe('0');
        expect(transferPut.last_command_message_id).toBe(123456);
        expect(transferPut.last_command_sent_by_device_id).toBe('other-phone-id');

        connect.dispose();
    });

    it('keeps backoff growing across repeated 401/404 PUTs, halts in idle after 5 failures, and resets backoff on 200', async () => {
        FakeSocket.instances = [];
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimerId = 1;
        let fetchStatus = 401;
        const tokenCalls: boolean[] = [];
        const connect = createSpotifyConnect({
            accessToken: async (force = false) => {
                tokenCalls.push(force);
                return 'tok';
            },
            deviceId: () => 'd'.repeat(40),
            fetch: async () => new Response('{}', { status: fetchStatus }),
            WebSocketClass: FakeSocket,
            setTimer: (fn: () => void, ms: number) => {
                const id = nextTimerId;
                nextTimerId += 1;
                timers.set(id, { fn, ms });
                return id;
            },
            clearTimer: (id: number) => { timers.delete(id); },
            log: () => {},
            warn: () => {},
        });

        const backoffDelays: number[] = [];
        const fireReconnect = () => {
            for (const [id, entry] of timers.entries()) {
                if (entry.ms === 2000 || entry.ms === 4000 || entry.ms === 8000 || entry.ms === 16_000 || entry.ms === 30_000) {
                    timers.delete(id);
                    backoffDelays.push(entry.ms);
                    entry.fn();
                    return true;
                }
            }
            return false;
        };

        connect.start();
        await flushMicrotasks();

        // 5 consecutive 401 PUT failures: backoff must grow without resetting on conn-id, then halt in idle
        for (let i = 0; i < 5; i += 1) {
            const ws = FakeSocket.instances[i];
            ws.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': `c-${i}` } }));
            await flushMicrotasks();
            if (i < 4) {
                expect(connect.status().phase).toBe('backoff');
                expect(fireReconnect()).toBe(true);
                await flushMicrotasks();
            }
        }

        expect(backoffDelays).toEqual([2000, 4000, 8000, 16_000]);
        expect(connect.status().phase).toBe('idle');
        expect(timers.size).toBe(0);

        // Passive report while halted must not reopen the connection
        connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 1000, durationMs: 10_000, volume: 0.7, loopMode: 'off' });
        await flushMicrotasks();
        expect(connect.status().phase).toBe('idle');
        expect(FakeSocket.instances).toHaveLength(5);

        // Explicit start() resets halt; a 200 PUT resets backoff back to 2000ms
        fetchStatus = 200;
        connect.start();
        await flushMicrotasks();
        const wsRecovered = FakeSocket.instances[5];
        wsRecovered.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c-ok' } }));
        await flushMicrotasks();
        expect(connect.status().phase).toBe('ready');

        wsRecovered.emit('close');
        expect(Array.from(timers.values()).map(t => t.ms)).toContain(2000);

        connect.dispose();
    });

    it('keeps ceded inactive across non-playing reports until local playback resumes or transfer arrives', async () => {
        FakeSocket.instances = [];
        const fetchMock = vi.fn<(url: string, init?: { body?: string }) => Promise<Response>>(async () => new Response('{}', { status: 200 }));
        const connect = createSpotifyConnect({
            accessToken: async () => 'tok',
            deviceId: () => 'd'.repeat(40),
            fetch: fetchMock,
            WebSocketClass: FakeSocket,
            log: () => {},
            warn: () => {},
        });

        connect.start();
        await flushMicrotasks();
        const ws = FakeSocket.instances[0];
        ws.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c-1' } }));
        await flushMicrotasks();

        connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 1000, durationMs: 10_000, volume: 0.5, loopMode: 'off' });
        await flushMicrotasks();

        // Phone takes over -> ceded
        ws.emit('message', JSON.stringify({
            type: 'message',
            uri: 'hm://connect-state/v1/cluster',
            payloads: [JSON.stringify({ cluster: { active_device_id: 'phone-1' } })],
        }));
        await flushMicrotasks();
        expect(connect.status().active).toBe(false);

        // Volume / paused reports while ceded must NOT reclaim active
        connect.report({ active: true, trackId: TRACK_A, isPlaying: false, positionMs: 1000, durationMs: 10_000, volume: 0.9, loopMode: 'off' });
        await flushMicrotasks();
        const volPut = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}'));
        expect(volPut.is_active).toBe(false);
        expect(volPut.put_state_reason).toBe('VOLUME_CHANGED');
        expect(connect.status().active).toBe(false);

        // Resuming local playback clears ceded and reclaims active
        connect.report({ active: true, trackId: TRACK_A, isPlaying: true, positionMs: 2000, durationMs: 10_000, volume: 0.9, loopMode: 'off' });
        await flushMicrotasks();
        const resumePut = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}'));
        expect(resumePut.is_active).toBe(true);
        expect(connect.status().active).toBe(true);

        connect.dispose();
    });

    it('aborts in-flight PUT on socket close and ignores stale PUT 404 after a newer connection opens', async () => {
        FakeSocket.instances = [];
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimerId = 1;
        let firstAbortCount = 0;
        let resolveStalePut: ((res: Response) => void) | null = null;
        let putCount = 0;

        const connect = createSpotifyConnect({
            accessToken: async () => 'tok',
            deviceId: () => 'd'.repeat(40),
            fetch: (_url: string, init?: { signal?: AbortSignal }) => {
                putCount += 1;
                if (putCount === 1) {
                    init?.signal?.addEventListener('abort', () => { firstAbortCount += 1; }, { once: true });
                    // Deliberately ignore abort so we can also test a stale 404 arriving on the newer connection
                    return new Promise<Response>(resolve => { resolveStalePut = resolve; });
                }
                return Promise.resolve(new Response('{}', { status: 200 }));
            },
            WebSocketClass: FakeSocket,
            setTimer: (fn: () => void, ms: number) => {
                const id = nextTimerId;
                nextTimerId += 1;
                timers.set(id, { fn, ms });
                return id;
            },
            clearTimer: (id: number) => { timers.delete(id); },
            log: () => {},
            warn: () => {},
        });

        connect.start();
        await flushMicrotasks();
        const ws1 = FakeSocket.instances[0];
        ws1.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c-1' } }));
        await flushMicrotasks();

        // Socket closes while PUT #1 is in flight -> must abort PUT #1
        ws1.emit('close');
        expect(firstAbortCount).toBe(1);
        expect(connect.status().phase).toBe('backoff');

        // Backoff opens ws2 and reaches ready on c-2
        const backoff = Array.from(timers.entries()).find(([, t]) => t.ms === 2000)!;
        timers.delete(backoff[0]);
        backoff[1].fn();
        await flushMicrotasks();
        const ws2 = FakeSocket.instances[1];
        ws2.emit('message', JSON.stringify({ type: 'message', headers: { 'Spotify-Connection-Id': 'c-2' } }));
        await flushMicrotasks();
        expect(connect.status().phase).toBe('ready');

        // Stale PUT #1 finally resolves 404 -> must NOT close ws2 or trigger reconnect
        resolveStalePut!(new Response('', { status: 404 }));
        await flushMicrotasks();
        expect(ws2.closed).toBe(false);
        expect(connect.status().phase).toBe('ready');

        connect.dispose();
    });

    it('parses HTTP/HTTPS proxy rules, deduplicates connect warnings, and recovers from constructor throws or connecting timeouts', async () => {
        expect(parseHttpProxy('DIRECT')).toBeNull();
        expect(parseHttpProxy('SOCKS5 127.0.0.1:1080')).toBeNull();
        expect(parseHttpProxy('PROXY 127.0.0.1:7890; DIRECT')).toEqual({ protocol: 'http', host: '127.0.0.1', port: 7890 });
        expect(parseHttpProxy('HTTPS proxy.local:8443')).toEqual({ protocol: 'https', host: 'proxy.local', port: 8443 });

        FakeSocket.instances = [];
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimerId = 1;
        const warn = vi.fn();
        let shouldThrow = true;

        class FlakySocket extends FakeSocket {
            constructor(url: string) {
                if (shouldThrow) throw new Error('boom');
                super(url);
            }
        }

        const connect = createSpotifyConnect({
            accessToken: async () => 'tok',
            deviceId: () => 'd'.repeat(40),
            fetch: async () => new Response('{}', { status: 200 }),
            WebSocketClass: FlakySocket,
            setTimer: (fn: () => void, ms: number) => {
                const id = nextTimerId;
                nextTimerId += 1;
                timers.set(id, { fn, ms });
                return id;
            },
            clearTimer: (id: number) => { timers.delete(id); },
            log: () => {},
            warn,
        });

        // Synchronous WebSocket constructor throw transitions cleanly to backoff and warns once
        connect.start();
        await flushMicrotasks();
        expect(connect.status().phase).toBe('backoff');
        expect(warn).toHaveBeenCalledTimes(1);

        // Next attempt opens a socket that never delivers conn-id -> 15s connecting timeout triggers reconnect without extra warn
        shouldThrow = false;
        const backoff = Array.from(timers.entries()).find(([, t]) => t.ms === 2000)!;
        timers.delete(backoff[0]);
        backoff[1].fn();
        await flushMicrotasks();
        expect(connect.status().phase).toBe('connecting');

        const handshakeTimeout = Array.from(timers.entries()).find(([, t]) => t.ms === 15_000)!;
        timers.delete(handshakeTimeout[0]);
        handshakeTimeout[1].fn();
        expect(FakeSocket.instances[0].closed).toBe(true);
        expect(connect.status().phase).toBe('backoff');
        expect(warn).toHaveBeenCalledTimes(1);

        connect.dispose();
        expect(timers.size).toBe(0);
    });

    it('ignores late token or proxy results that resolve after connecting has already timed out', async () => {
        FakeSocket.instances = [];
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimerId = 1;
        let resolveLateProxy: ((rule: string) => void) | null = null;
        let proxyCall = 0;

        const connect = createSpotifyConnect({
            accessToken: async () => 'tok',
            deviceId: () => 'd'.repeat(40),
            fetch: async () => new Response('{}', { status: 200 }),
            resolveProxy: () => {
                proxyCall += 1;
                if (proxyCall === 1) {
                    return new Promise<string>(resolve => { resolveLateProxy = resolve; });
                }
                return Promise.resolve('DIRECT');
            },
            WebSocketClass: FakeSocket,
            setTimer: (fn: () => void, ms: number) => {
                const id = nextTimerId;
                nextTimerId += 1;
                timers.set(id, { fn, ms });
                return id;
            },
            clearTimer: (id: number) => { timers.delete(id); },
            log: () => {},
            warn: () => {},
        });

        connect.start();
        await flushMicrotasks();
        expect(connect.status().phase).toBe('connecting');
        expect(FakeSocket.instances).toHaveLength(0);

        // 15s connecting timeout fires before resolveProxy settles -> enters backoff
        const handshakeTimeout = Array.from(timers.entries()).find(([, t]) => t.ms === 15_000)!;
        timers.delete(handshakeTimeout[0]);
        handshakeTimeout[1].fn();
        expect(connect.status().phase).toBe('backoff');

        // Late proxy resolution from timed-out attempt must NOT open a socket
        resolveLateProxy!('DIRECT');
        await flushMicrotasks();
        expect(FakeSocket.instances).toHaveLength(0);
        expect(connect.status().phase).toBe('backoff');

        // Scheduled retry opens exactly one socket cleanly
        const backoff = Array.from(timers.entries()).find(([, t]) => t.ms === 2000)!;
        timers.delete(backoff[0]);
        backoff[1].fn();
        await flushMicrotasks();
        expect(FakeSocket.instances).toHaveLength(1);
        expect(connect.status().phase).toBe('connecting');

        connect.dispose();
        expect(timers.size).toBe(0);
    });
});

describe('Spotify Connect client bridge (spotifyConnect.ts)', () => {
    const makeSong = (id: string, source: string, ref: string): FoliumSong => ({
        id,
        title: `Title ${id}`,
        artist: 'Artist',
        album: 'Album',
        source,
        ref,
    });

    const createFakeFolium = (initial: {
        song: FoliumSong | null;
        state: 'playing' | 'paused' | 'stopped';
        queue: FoliumQueueItem[];
        currentIndex: number;
        loopMode?: FoliumLoopMode;
        playSongStartsImmediately?: boolean;
        connectEnabled?: boolean;
    }) => {
        const eventListeners = new Map<string, Array<(payload: unknown) => void>>();
        const rpcListeners = new Map<string, Array<(payload: unknown) => void>>();
        const settingListeners: Array<() => void> = [];
        let settingValues: Record<string, unknown> = {};
        let currentSong = initial.song;
        let currentState = initial.state;
        const startsImmediately = initial.playSongStartsImmediately ?? true;
        const playback = {
            getState: vi.fn(() => ({
                song: currentSong,
                state: currentState,
                position: 10,
                duration: 200,
                liked: false,
                canLike: true,
            })),
            getVolume: vi.fn(() => ({ volume: 0.75, muted: false })),
            getLoopMode: vi.fn(() => initial.loopMode ?? 'off'),
            getQueue: vi.fn(() => ({
                items: initial.queue,
                length: initial.queue.length,
                currentIndex: initial.currentIndex,
                kind: 'queue' as const,
                version: 'v1',
            })),
            play: vi.fn(() => { currentState = 'playing'; }),
            pause: vi.fn(() => { currentState = 'paused'; }),
            seek: vi.fn(),
            next: vi.fn(),
            previous: vi.fn(),
            setVolume: vi.fn(),
            setMuted: vi.fn(),
            setLoopMode: vi.fn(),
            shuffleQueue: vi.fn(() => true),
            enqueue: vi.fn(() => true),
            playQueueItem: vi.fn(async () => true),
            playSong: vi.fn(async (song: FoliumSong) => {
                currentSong = song;
                if (startsImmediately) currentState = 'playing';
                return true;
            }),
        };
        const omni = {
            resolveSongs: vi.fn(async (keys: ReadonlyArray<{ source: string; id: string }>) => keys.map(key => ({
                status: 'found' as const,
                song: makeSong(key.id, key.source, `ref:${key.id}`),
            }))),
        };
        const folium = {
            env: { context: 'main' as const },
            account: { getState: vi.fn(() => ({ providerId: 'spotify', status: 'signed-in' as const })) },
            playback,
            omni,
            events: {
                on: <K extends keyof FoliumEventMap>(type: K, handler: (event: FoliumEventMap[K]) => void) => {
                    const list = eventListeners.get(type) ?? [];
                    list.push(handler as (payload: unknown) => void);
                    eventListeners.set(type, list);
                    return () => {};
                },
            },
            rpc: {
                on: (name: string, handler: (payload: unknown) => void) => {
                    const list = rpcListeners.get(name) ?? [];
                    list.push(handler);
                    rpcListeners.set(name, list);
                    return () => {};
                },
            },
            registries: {
                settingsSections: {
                    register: (def: { id: string; settings: Array<{ key: string; defaultValue?: unknown }> }) => {
                        settingValues = {};
                        for (const field of def.settings) {
                            settingValues[field.key] = field.defaultValue;
                        }
                        if (initial.connectEnabled !== undefined) {
                            settingValues.enabled = initial.connectEnabled;
                        }
                        return {
                            id: `spotify:${def.id}`,
                            unregister: vi.fn(),
                            settings: {
                                schema: def.settings,
                                get: () => settingValues,
                                set: (patch: Record<string, unknown>) => {
                                    settingValues = { ...settingValues, ...patch };
                                    for (const listener of settingListeners) listener();
                                },
                                reset: () => {},
                                onChange: (listener: () => void) => {
                                    settingListeners.push(listener);
                                    return () => {};
                                },
                            },
                        };
                    },
                },
            },
        } as unknown as FoliumClientApi;

        const setConnectEnabled = (value: boolean) => {
            settingValues = { ...settingValues, enabled: value };
            for (const listener of settingListeners) listener();
        };
        const emitEvent = <K extends keyof FoliumEventMap>(type: K, payload: FoliumEventMap[K]) => {
            if (type === 'playback.stateChanged') {
                currentState = (payload as { state: 'playing' | 'paused' | 'stopped' }).state;
            }
            for (const handler of eventListeners.get(type) ?? []) handler(payload);
        };
        const emitRpc = (name: string, payload: unknown) => {
            for (const handler of rpcListeners.get(name) ?? []) handler(payload);
        };
        return { folium, playback, omni, emitEvent, emitRpc, setConnectEnabled };
    };

    it('skips non-Spotify tracks when remote next/previous command arrives', async () => {
        const songA = makeSong(TRACK_A, 'spotify', 'ref:A');
        const songLocal = makeSong('local-1', 'local', 'ref:local');
        const songC = makeSong(TRACK_C, 'spotify', 'ref:C');
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, emitRpc } = createFakeFolium({
            song: songA,
            state: 'playing',
            queue: [
                { index: 0, song: songA },
                { index: 1, song: songLocal },
                { index: 2, song: songC },
            ],
            currentIndex: 0,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        await new Promise(resolve => { setTimeout(resolve, 10); });

        expect(sendReport).toHaveBeenCalledWith(expect.objectContaining({
            active: true,
            trackId: TRACK_A,
            nextTrackIds: [TRACK_C],
            prevTrackIds: [],
        }));

        emitRpc('connect.command', { type: 'next' });
        await flushMicrotasks();
        expect(playback.playQueueItem).toHaveBeenCalledWith(2, 'ref:C');

        dispose();
    });

    it('jumps directly to the chosen Up Next track when skip_next carries a trackId', async () => {
        const songA = makeSong(TRACK_A, 'spotify', 'ref:A');
        const songB = makeSong(TRACK_B, 'spotify', 'ref:B');
        const songC = makeSong(TRACK_C, 'spotify', 'ref:C');
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, emitRpc } = createFakeFolium({
            song: songA,
            state: 'playing',
            queue: [
                { index: 0, song: songA },
                { index: 1, song: songB },
                { index: 2, song: songC },
            ],
            currentIndex: 0,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'next', trackId: TRACK_C });
        await flushMicrotasks();
        expect(playback.playQueueItem).toHaveBeenCalledWith(2, 'ref:C');

        dispose();
    });

    it('falls back to playSong when skip_next target trackId is not in the host queue', async () => {
        const songA = makeSong(TRACK_A, 'spotify', 'ref:A');
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: songA,
            state: 'playing',
            queue: [{ index: 0, song: songA }],
            currentIndex: 0,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'next', trackId: TRACK_C });
        await flushMicrotasks();

        expect(playback.playQueueItem).not.toHaveBeenCalled();
        expect(omni.resolveSongs).toHaveBeenCalledWith([{ source: 'spotify', id: TRACK_C }]);
        expect(playback.playSong).toHaveBeenCalledWith(expect.objectContaining({ id: TRACK_C, source: 'spotify' }));

        dispose();
    });

    it('resolves and enqueues a Spotify track when add_to_queue arrives', async () => {
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: makeSong(TRACK_A, 'spotify', 'ref:A'),
            state: 'playing',
            queue: [{ index: 0, song: makeSong(TRACK_A, 'spotify', 'ref:A') }],
            currentIndex: 0,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'enqueue', trackId: TRACK_B });
        await flushMicrotasks();

        expect(omni.resolveSongs).toHaveBeenCalledWith([{ source: 'spotify', id: TRACK_B }]);
        expect(playback.enqueue).toHaveBeenCalledWith(expect.objectContaining({ id: TRACK_B, source: 'spotify' }));

        dispose();
    });

    it('does not call enqueue when resolveSongs fails to find the track', async () => {
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: makeSong(TRACK_A, 'spotify', 'ref:A'),
            state: 'playing',
            queue: [{ index: 0, song: makeSong(TRACK_A, 'spotify', 'ref:A') }],
            currentIndex: 0,
            connectEnabled: true,
        });
        omni.resolveSongs.mockResolvedValueOnce([{ status: 'not-found' as never, song: null as never }]);

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'enqueue', trackId: TRACK_B });
        await flushMicrotasks();

        expect(playback.enqueue).not.toHaveBeenCalled();

        dispose();
    });

    it('resolves and plays a single Spotify track pushed from phone', async () => {
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: null,
            state: 'stopped',
            queue: [],
            currentIndex: -1,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'play', trackId: TRACK_B, positionMs: 15_000 });
        await flushMicrotasks();

        expect(omni.resolveSongs).toHaveBeenCalledWith([{ source: 'spotify', id: TRACK_B }]);
        expect(playback.playSong).toHaveBeenCalledWith(expect.objectContaining({ id: TRACK_B, source: 'spotify' }));
        expect(playback.seek).toHaveBeenCalledWith(15);

        dispose();
    });

    it('resolves and plays a track from playlist/liked context when playContext arrives', async () => {
        const sendReport = vi.fn(async () => ({}));
        const resolveContextTrack = vi.fn(async () => TRACK_C);
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: null,
            state: 'stopped',
            queue: [],
            currentIndex: -1,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, {
            sendReport,
            setEnabled: async () => ({}),
            resolveContextTrack,
            isSoloist: () => false,
            debounceMs: 0,
        });
        emitRpc('connect.command', { type: 'playContext', contextKind: 'liked', contextId: 'liked', trackIndex: 50, positionMs: 3000 });
        await flushMicrotasks();

        expect(resolveContextTrack).toHaveBeenCalledWith('liked', 'liked', 50);
        expect(omni.resolveSongs).toHaveBeenCalledWith([{ source: 'spotify', id: TRACK_C }]);
        expect(playback.playSong).toHaveBeenCalledWith(expect.objectContaining({ id: TRACK_C, source: 'spotify' }));
        expect(playback.seek).toHaveBeenCalledWith(3);

        dispose();
    });

    it('takes over playback and reports becameActive when transfer command arrives', async () => {
        const sendReport = vi.fn(async () => ({}));
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: null,
            state: 'stopped',
            queue: [],
            currentIndex: -1,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'transfer', trackId: TRACK_A, positionMs: 12_000, paused: false });
        await new Promise(resolve => { setTimeout(resolve, 10); });

        expect(omni.resolveSongs).toHaveBeenCalledWith([{ source: 'spotify', id: TRACK_A }]);
        expect(playback.playSong).toHaveBeenCalledWith(expect.objectContaining({ id: TRACK_A, source: 'spotify' }));
        expect(playback.seek).toHaveBeenCalledWith(12);
        expect(sendReport).toHaveBeenCalled();

        dispose();
    });

    it('resolves and plays a playlist track by row uid when playPlaylistUid arrives', async () => {
        const sendReport = vi.fn(async () => ({}));
        const resolvePlaylistUid = vi.fn(async () => TRACK_B);
        const { folium, playback, omni, emitRpc } = createFakeFolium({
            song: null,
            state: 'stopped',
            queue: [],
            currentIndex: -1,
            connectEnabled: true,
        });

        const dispose = startSpotifyConnect(folium, {
            sendReport,
            setEnabled: async () => ({}),
            resolvePlaylistUid,
            isSoloist: () => false,
            debounceMs: 0,
        });
        emitRpc('connect.command', {
            type: 'playPlaylistUid',
            playlistId: '37i9dQZF1F5p3rmiWPIYgZ',
            trackUid: 'e4c5c4998bc6ef760303',
            positionMs: 0,
        });
        await flushMicrotasks();

        expect(resolvePlaylistUid).toHaveBeenCalledWith('37i9dQZF1F5p3rmiWPIYgZ', 'e4c5c4998bc6ef760303');
        expect(omni.resolveSongs).toHaveBeenCalledWith([{ source: 'spotify', id: TRACK_B }]);
        expect(playback.playSong).toHaveBeenCalledWith(expect.objectContaining({ id: TRACK_B, source: 'spotify' }));

        dispose();
    });

    it('seeks only once whether playSong enters playing immediately or later via stateChanged', async () => {
        const sendReport = vi.fn(async () => ({}));

        // Case 1: playSong enters playing immediately; subsequent stateChanged('playing') must not seek a second time
        const immediate = createFakeFolium({
            song: null,
            state: 'stopped',
            queue: [],
            currentIndex: -1,
            playSongStartsImmediately: true,
            connectEnabled: true,
        });
        const dispose1 = startSpotifyConnect(immediate.folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        immediate.emitRpc('connect.command', { type: 'play', trackId: TRACK_B, positionMs: 40_000 });
        await flushMicrotasks();
        immediate.emitEvent('playback.stateChanged', { state: 'playing' });
        expect(immediate.playback.seek).toHaveBeenCalledTimes(1);
        expect(immediate.playback.seek).toHaveBeenCalledWith(40);
        dispose1();

        // Case 2: playSong resolves before audio starts; seek waits for stateChanged('playing') and runs once
        const deferred = createFakeFolium({
            song: null,
            state: 'stopped',
            queue: [],
            currentIndex: -1,
            playSongStartsImmediately: false,
            connectEnabled: true,
        });
        const dispose2 = startSpotifyConnect(deferred.folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        deferred.emitRpc('connect.command', { type: 'play', trackId: TRACK_B, positionMs: 40_000 });
        await flushMicrotasks();
        expect(deferred.playback.seek).not.toHaveBeenCalled();

        deferred.emitEvent('playback.stateChanged', { state: 'playing' });
        deferred.emitEvent('playback.stateChanged', { state: 'playing' });
        expect(deferred.playback.seek).toHaveBeenCalledTimes(1);
        expect(deferred.playback.seek).toHaveBeenCalledWith(40);
        dispose2();
    });

    it('pauses before seeking on a paused transfer to a new track and leaves no pending seek', async () => {
        const sendReport = vi.fn(async () => ({}));
        const callOrder: string[] = [];
        const { folium, playback, emitEvent, emitRpc } = createFakeFolium({
            song: makeSong(TRACK_A, 'spotify', 'ref:A'),
            state: 'paused',
            queue: [],
            currentIndex: 0,
            connectEnabled: true,
        });
        playback.pause.mockImplementation(() => { callOrder.push('pause'); });
        playback.seek.mockImplementation(() => { callOrder.push('seek'); });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled: async () => ({}), isSoloist: () => false, debounceMs: 0 });
        emitRpc('connect.command', { type: 'transfer', trackId: TRACK_B, positionMs: 40_000, paused: true });
        await flushMicrotasks();

        expect(callOrder).toEqual(['pause', 'seek']);
        expect(playback.seek).toHaveBeenCalledTimes(1);
        expect(playback.seek).toHaveBeenCalledWith(40);

        // Resuming later must not trigger a stale pendingSeek
        emitEvent('playback.stateChanged', { state: 'playing' });
        expect(playback.seek).toHaveBeenCalledTimes(1);

        dispose();
    });

    it('defaults to disabled and does not claim active for a paused restored track on startup', async () => {
        const sendReport = vi.fn(async () => ({}));
        const setEnabled = vi.fn(async () => ({}));
        const { folium, emitEvent, emitRpc, setConnectEnabled } = createFakeFolium({
            song: makeSong(TRACK_A, 'spotify', 'ref:A'),
            state: 'paused',
            queue: [],
            currentIndex: 0,
        });

        const dispose = startSpotifyConnect(folium, { sendReport, setEnabled, isSoloist: () => false, debounceMs: 0 });
        await new Promise(resolve => { setTimeout(resolve, 10); });

        // Disabled by default: main is told disabled, nothing reported, remote commands ignored
        expect(setEnabled).toHaveBeenCalledWith(false);
        expect(sendReport).not.toHaveBeenCalled();
        emitRpc('connect.command', { type: 'resume' });
        await flushMicrotasks();
        expect(sendReport).not.toHaveBeenCalled();

        // Enabling while still paused on a restored track reports active: false (must not hijack phone)
        setConnectEnabled(true);
        await new Promise(resolve => { setTimeout(resolve, 10); });
        expect(setEnabled).toHaveBeenLastCalledWith(true);
        expect(sendReport).toHaveBeenCalledWith(expect.objectContaining({ active: false }));

        // Only after entering playing in this session does it report active: true
        emitEvent('playback.stateChanged', { state: 'playing' });
        await new Promise(resolve => { setTimeout(resolve, 10); });
        expect(sendReport).toHaveBeenLastCalledWith(expect.objectContaining({ active: true, trackId: TRACK_A, isPlaying: true }));

        dispose();
    });
});
