const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const WebSocket = require('ws');
const { describeError } = require('./errors.cjs');
const {
    DEVICE_NAME,
    MAX_VOLUME,
    normalizeReport,
    parseDealerVolume,
    parseClusterActiveDeviceId,
    parseDealerCommand,
    buildPutStateBody,
} = require('./connectProtocol.cjs');

// sources/spotify/main/connect.cjs
// Spotify Connect client for standard playback mode: keeps a dealer WebSocket open while the
// account is signed in on standard mode, registers this computer as a Connect device ("Folia")
// through spclient's connect-state/v1 API, publishes throttled playback state snapshots, and
// forwards remote player/volume commands back to the renderer via `onCommand`.

const DEALER_URL = 'wss://dealer.spotify.com/';
const CONNECT_STATE_URL = 'https://spclient.wg.spotify.com/connect-state/v1/devices';
const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 15_000;
const REQUEST_LIMIT_MS = 15_000;
const INITIAL_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 30_000;
const MAX_PUT_RECONNECT_FAILURES = 5;

/** Parses the first usable HTTP/HTTPS proxy entry from Electron's PAC-style `resolveProxy` string. */
function parseHttpProxy(proxyString) {
    if (typeof proxyString !== 'string' || !proxyString.trim()) return null;
    for (const part of proxyString.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const [rawKind, rawTarget] = trimmed.split(/\s+/);
        const kind = rawKind?.toUpperCase();
        if (kind === 'DIRECT') return null;
        if ((kind !== 'PROXY' && kind !== 'HTTP' && kind !== 'HTTPS') || !rawTarget) continue;
        const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(rawTarget);
        if (!match) continue;
        const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
        const port = Number(match[2]);
        if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
        return { protocol: kind === 'HTTPS' ? 'https' : 'http', host, port };
    }
    return null;
}

/** Creates an `https.Agent` that tunnels TLS WebSocket connections through an HTTP(S) CONNECT proxy. */
function createConnectProxyAgent(proxy) {
    const agent = new https.Agent({ keepAlive: false });
    agent.createConnection = (options, callback) => {
        let settled = false;
        const finish = (err, socket) => {
            if (settled) return;
            settled = true;
            callback(err, socket);
        };
        const targetHost = options.host || options.hostname;
        const targetPort = Number(options.port) || 443;
        const authority = targetHost.includes(':') ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
        const requester = proxy.protocol === 'https' ? https : http;
        const req = requester.request({
            host: proxy.host,
            port: proxy.port,
            method: 'CONNECT',
            path: authority,
            headers: { Host: authority },
        });
        req.setTimeout(CONNECT_TIMEOUT_MS, () => {
            req.destroy(new Error('Proxy CONNECT timed out'));
        });
        req.once('connect', (res, tunnelSocket) => {
            if (res.statusCode !== 200) {
                tunnelSocket.destroy();
                finish(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode}`));
                return;
            }
            const tlsSocket = tls.connect({
                socket: tunnelSocket,
                servername: options.servername || targetHost,
            });
            finish(null, tlsSocket);
        });
        req.once('error', err => finish(err));
        req.end();
    };
    return agent;
}

/** Creates the main-process Spotify Connect state machine and dealer transport. */
function createSpotifyConnect({
    accessToken,
    deviceId,
    fetch,
    resolveProxy = null,
    isEligible = () => true,
    onCommand = () => {},
    WebSocketClass = WebSocket,
    now = Date.now,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = id => clearTimeout(id),
    randomHex = bytes => crypto.randomBytes(bytes).toString('hex'),
    log = (...args) => console.log(...args),
    warn = (...args) => console.warn(...args),
}) {
    let phase = 'idle'; // 'idle' | 'connecting' | 'ready' | 'backoff' | 'stopped'
    let epoch = 0;
    let connectAttempt = 0;
    let socket = null;
    let connectionId = null;
    let connectTimer = null;
    let pingTimer = null;
    let pongTimer = null;
    let reconnectTimer = null;
    let backoffMs = INITIAL_BACKOFF_MS;
    let consecutivePutAuthFailures = 0;
    let halted = false;
    let ceded = false;
    let connectWarned = false;
    let lastReport = null;
    let inFlight = false;
    let putAbort = null;
    let pendingReason = null;
    let sessionId = randomHex(8);
    let playbackId = randomHex(16);
    let lastTrackId = null;
    let startedPlayingAt = 0;
    let lastCommandMessageId = 0;
    let lastCommandSentBy = '';

    const clearConnectTimer = () => {
        if (connectTimer === null) return;
        clearTimer(connectTimer);
        connectTimer = null;
    };

    const clearPing = () => {
        if (pingTimer === null) return;
        clearTimer(pingTimer);
        pingTimer = null;
    };

    const clearPong = () => {
        if (pongTimer === null) return;
        clearTimer(pongTimer);
        pongTimer = null;
    };

    const clearReconnect = () => {
        if (reconnectTimer === null) return;
        clearTimer(reconnectTimer);
        reconnectTimer = null;
    };

    const warnConnectOnce = message => {
        if (connectWarned) return;
        connectWarned = true;
        warn(message);
    };

    const abortPut = () => {
        if (!putAbort) return;
        const controller = putAbort;
        putAbort = null;
        try {
            controller.abort();
        } catch { /* already aborted */ }
    };

    const closeSocket = () => {
        const ws = socket;
        socket = null;
        connectionId = null;
        clearConnectTimer();
        clearPing();
        clearPong();
        abortPut();
        if (!ws) return;
        try {
            ws.close();
        } catch { /* already closed */ }
    };

    const scheduleReconnect = currentEpoch => {
        if (currentEpoch !== epoch || phase === 'stopped') return;
        if (!isEligible()) {
            phase = 'idle';
            return;
        }
        clearReconnect();
        phase = 'backoff';
        const delay = backoffMs;
        backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
        reconnectTimer = setTimer(() => {
            reconnectTimer = null;
            if (currentEpoch !== epoch || phase === 'stopped') return;
            openConnection();
        }, delay);
    };

    const sendReply = (ws, key, success) => {
        if (typeof key !== 'string' || !key) return;
        if (!ws || ws.readyState !== WebSocketClass.OPEN) return;
        try {
            ws.send(JSON.stringify({ type: 'reply', key, payload: { success } }));
        } catch { /* socket closed before ack */ }
    };

    const flushState = async (reason, currentEpoch) => {
        if (currentEpoch !== epoch || phase !== 'ready' || !connectionId) return;
        if (inFlight) {
            pendingReason = reason;
            return;
        }
        inFlight = true;
        const activeConnectionId = connectionId;
        const snapshot = lastReport;
        if (snapshot?.trackId && snapshot.trackId !== lastTrackId) {
            lastTrackId = snapshot.trackId;
            playbackId = randomHex(16);
        }
        const id = deviceId();
        const cmdMsgId = lastCommandMessageId;
        const cmdSentBy = lastCommandSentBy;
        lastCommandMessageId = 0;
        lastCommandSentBy = '';
        const nowMs = now();
        if (snapshot?.active) {
            if (startedPlayingAt === 0) startedPlayingAt = nowMs;
        } else {
            startedPlayingAt = 0;
        }
        const body = buildPutStateBody({
            deviceId: id,
            state: snapshot,
            reason,
            nowMs,
            sessionId,
            playbackId,
            startedPlayingAt,
            lastCommandMessageId: cmdMsgId,
            lastCommandSentBy: cmdSentBy,
        });
        let needsReconnect = false;
        let needsHalt = false;
        let controller = null;
        try {
            const token = await accessToken();
            if (currentEpoch !== epoch || connectionId !== activeConnectionId) return;
            controller = new AbortController();
            putAbort = controller;
            const timeout = setTimer(() => controller.abort(), REQUEST_LIMIT_MS);
            let response;
            try {
                response = await fetch(`${CONNECT_STATE_URL}/hobs_${id}`, {
                    method: 'PUT',
                    signal: controller.signal,
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json',
                        'X-Spotify-Connection-Id': activeConnectionId,
                    },
                    body: JSON.stringify(body),
                });
            } finally {
                clearTimer(timeout);
                if (putAbort === controller) putAbort = null;
            }
            if (currentEpoch !== epoch || connectionId !== activeConnectionId) return;
            if (response.ok) {
                backoffMs = INITIAL_BACKOFF_MS;
                consecutivePutAuthFailures = 0;
            } else if (response.status === 401 || response.status === 404 || response.status === 410) {
                consecutivePutAuthFailures += 1;
                if (consecutivePutAuthFailures >= MAX_PUT_RECONNECT_FAILURES) {
                    halted = true;
                    needsHalt = true;
                    warn(`[Spotify] Connect stopped after ${consecutivePutAuthFailures} consecutive HTTP ${response.status} responses; will retry on next sign-in, mode change, or Connect toggle`);
                } else {
                    if (response.status === 401) {
                        await accessToken(true).catch(() => {});
                    } else {
                        warn(`[Spotify] Connect connection expired (HTTP ${response.status}); reconnecting`);
                    }
                    needsReconnect = true;
                }
            } else {
                warn(`[Spotify] Connect state update refused: HTTP ${response.status}`);
            }
        } catch (error) {
            if (currentEpoch === epoch && connectionId === activeConnectionId) {
                warn(`[Spotify] Connect state update failed: ${describeError(error)}`);
            }
        } finally {
            if (putAbort === controller) putAbort = null;
            if (currentEpoch === epoch) {
                inFlight = false;
                if (needsHalt && connectionId === activeConnectionId) {
                    pendingReason = null;
                    clearReconnect();
                    closeSocket();
                    phase = 'idle';
                } else if (needsReconnect && connectionId === activeConnectionId) {
                    closeSocket();
                    scheduleReconnect(currentEpoch);
                } else if (pendingReason !== null && phase === 'ready' && connectionId) {
                    const nextReason = pendingReason;
                    pendingReason = null;
                    void flushState(nextReason, currentEpoch);
                }
            }
        }
    };

    const handleMessage = (ws, raw, currentEpoch) => {
        if (currentEpoch !== epoch || ws !== socket) return;
        let message;
        try {
            message = JSON.parse(String(raw));
        } catch {
            return;
        }
        if (!message || typeof message !== 'object') return;
        if (message.type === 'pong') {
            clearPong();
            return;
        }

        if (message.type === 'message') {
            const nextId = message.headers?.['Spotify-Connection-Id'] ?? message.headers?.['spotify-connection-id'];
            if (typeof nextId === 'string' && nextId && nextId !== connectionId) {
                connectionId = nextId;
                phase = 'ready';
                connectWarned = false;
                clearConnectTimer();
                clearPing();
                clearPong();
                pingTimer = setTimer(function sendPing() {
                    if (currentEpoch !== epoch || ws !== socket || ws.readyState !== WebSocketClass.OPEN) return;
                    clearPong();
                    try {
                        ws.send(JSON.stringify({ type: 'ping' }));
                    } catch { /* close handler will reconnect */ }
                    pongTimer = setTimer(() => {
                        pongTimer = null;
                        if (currentEpoch !== epoch || ws !== socket) return;
                        warn('[Spotify] Connect dealer heartbeat timed out; reconnecting');
                        closeSocket();
                        scheduleReconnect(currentEpoch);
                    }, PONG_TIMEOUT_MS);
                    pingTimer = setTimer(sendPing, PING_INTERVAL_MS);
                }, PING_INTERVAL_MS);
                log('[Spotify] Connect device registered as Folia');
                void flushState('NEW_DEVICE', currentEpoch);
                return;
            }
            const volumeCmd = parseDealerVolume(message);
            if (volumeCmd) {
                try {
                    onCommand(volumeCmd);
                } catch (error) {
                    warn('[Spotify] Connect command handler failed', error);
                }
                return;
            }
            const activeDeviceId = parseClusterActiveDeviceId(message);
            if (activeDeviceId !== null) {
                const myId = deviceId();
                const isMine = activeDeviceId === myId || activeDeviceId === `hobs_${myId}`;
                const takenByOther = Boolean(activeDeviceId && !isMine);
                if (takenByOther) {
                    ceded = true;
                }
                if (takenByOther && lastReport?.active) {
                    const wasPlaying = lastReport.isPlaying;
                    startedPlayingAt = 0;
                    lastReport = { ...lastReport, active: false, isPlaying: false };
                    void flushState('PLAYER_STATE_CHANGED', currentEpoch);
                    if (wasPlaying) {
                        try {
                            onCommand({ type: 'cede' });
                        } catch (error) {
                            warn('[Spotify] Connect cede handler failed', error);
                        }
                    }
                }
            }
            return;
        }

        if (message.type === 'request') {
            const command = parseDealerCommand(message, now());
            const payloadId = Number(message.payload?.id ?? message.payload?.message_id) || 0;
            const sentBy = typeof message.payload?.sent_by_device_id === 'string'
                ? message.payload.sent_by_device_id
                : typeof message.payload?.command?.from_device_identifier === 'string'
                    ? message.payload.command.from_device_identifier
                    : '';
            if (command && (sentBy || payloadId > 0)) {
                lastCommandMessageId = payloadId;
                lastCommandSentBy = sentBy;
            }
            if (command?.type === 'transfer') {
                ceded = false;
                startedPlayingAt = now();
            } else if (
                command?.type === 'play'
                || command?.type === 'playContext'
                || command?.type === 'playPlaylistUid'
                || command?.type === 'resume'
            ) {
                ceded = false;
            }
            sendReply(ws, message.key, command !== null);
            if (!command) return;
            try {
                onCommand(command);
            } catch (error) {
                warn('[Spotify] Connect command handler failed', error);
            }
        }
    };

    const openConnection = () => {
        if (phase === 'stopped') return;
        if (!isEligible()) {
            phase = 'idle';
            return;
        }
        clearReconnect();
        closeSocket();
        phase = 'connecting';
        const currentEpoch = epoch;
        connectAttempt += 1;
        const attempt = connectAttempt;
        connectTimer = setTimer(() => {
            connectTimer = null;
            if (currentEpoch !== epoch || attempt !== connectAttempt || phase !== 'connecting') return;
            connectAttempt += 1;
            warnConnectOnce('[Spotify] Connect dealer handshake timed out; reconnecting');
            closeSocket();
            scheduleReconnect(currentEpoch);
        }, CONNECT_TIMEOUT_MS);
        const resolveProxyRule = resolveProxy
            ? Promise.resolve().then(() => resolveProxy('https://dealer.spotify.com/')).catch(() => 'DIRECT')
            : Promise.resolve('DIRECT');
        Promise.all([Promise.resolve().then(() => accessToken()), resolveProxyRule])
            .then(([token, proxyRule]) => {
                if (currentEpoch !== epoch || attempt !== connectAttempt || phase !== 'connecting') return;
                if (!isEligible()) {
                    clearConnectTimer();
                    phase = 'idle';
                    return;
                }
                const url = `${DEALER_URL}?access_token=${encodeURIComponent(token)}`;
                const proxy = parseHttpProxy(proxyRule);
                let ws;
                try {
                    ws = proxy
                        ? new WebSocketClass(url, { agent: createConnectProxyAgent(proxy) })
                        : new WebSocketClass(url);
                } catch (error) {
                    clearConnectTimer();
                    warnConnectOnce(`[Spotify] Connect dealer failed to open: ${describeError(error)}`);
                    scheduleReconnect(currentEpoch);
                    return;
                }
                socket = ws;
                ws.on('message', raw => handleMessage(ws, raw, currentEpoch));
                ws.on('error', error => {
                    if (currentEpoch !== epoch || ws !== socket) return;
                    warnConnectOnce(`[Spotify] Connect dealer error: ${describeError(error)}`);
                });
                ws.on('close', () => {
                    if (currentEpoch !== epoch || ws !== socket) return;
                    socket = null;
                    connectionId = null;
                    clearConnectTimer();
                    clearPing();
                    clearPong();
                    abortPut();
                    scheduleReconnect(currentEpoch);
                });
            }, error => {
                if (currentEpoch !== epoch || attempt !== connectAttempt || phase !== 'connecting') return;
                clearConnectTimer();
                warnConnectOnce(`[Spotify] Connect could not obtain token: ${describeError(error)}`);
                scheduleReconnect(currentEpoch);
            });
    };

    const stop = () => {
        if (phase === 'stopped') return;
        epoch += 1;
        connectAttempt += 1;
        pendingReason = null;
        inFlight = false;
        halted = false;
        ceded = false;
        connectWarned = false;
        consecutivePutAuthFailures = 0;
        clearReconnect();
        closeSocket();
        phase = 'idle';
        backoffMs = INITIAL_BACKOFF_MS;
    };

    return {
        /** Starts Connect if eligible and not already connecting or ready. */
        start() {
            if (phase === 'stopped') return;
            if (!isEligible()) {
                if (phase !== 'idle') stop();
                return;
            }
            halted = false;
            connectWarned = false;
            consecutivePutAuthFailures = 0;
            if (phase === 'connecting' || phase === 'ready') return;
            backoffMs = INITIAL_BACKOFF_MS;
            openConnection();
        },
        /** Stops Connect and returns to idle (can be started again later). */
        stop,
        /** Permanently shuts down Connect when the source is unloaded. */
        dispose() {
            epoch += 1;
            connectAttempt += 1;
            pendingReason = null;
            inFlight = false;
            halted = false;
            ceded = false;
            consecutivePutAuthFailures = 0;
            clearReconnect();
            closeSocket();
            phase = 'stopped';
        },
        /** Updates the latest playback snapshot and publishes it to Spotify Connect. */
        report(raw) {
            if (phase === 'stopped') return;
            const normalized = normalizeReport(raw);
            if (!normalized) return;
            let nextReport = normalized;
            if (ceded) {
                if (nextReport.active && nextReport.isPlaying) {
                    ceded = false;
                } else {
                    nextReport = { ...nextReport, active: false, isPlaying: false };
                }
            }
            const prevVolume = lastReport?.volume;
            const prevTrack = lastReport?.trackId;
            const prevActive = lastReport?.active;
            const prevPlaying = lastReport?.isPlaying;
            lastReport = nextReport;
            if (!isEligible()) {
                if (phase !== 'idle') stop();
                return;
            }
            if (phase === 'idle') {
                if (!halted) openConnection();
                return;
            }
            if (phase !== 'ready' || !connectionId) return;
            if (!prevActive && !nextReport.active && prevVolume === nextReport.volume) return;
            const volumeOnly = prevActive === nextReport.active
                && prevTrack === nextReport.trackId
                && prevPlaying === nextReport.isPlaying
                && prevVolume !== nextReport.volume;
            const reason = volumeOnly ? 'VOLUME_CHANGED' : 'PLAYER_STATE_CHANGED';
            void flushState(reason, epoch);
        },
        /** Snapshot of Connect's current lifecycle state (for diagnostics and tests). */
        status() {
            return {
                phase,
                connected: phase === 'ready' && connectionId !== null,
                active: Boolean(lastReport?.active),
            };
        },
    };
}

module.exports = {
    DEVICE_NAME,
    MAX_VOLUME,
    normalizeReport,
    parseDealerCommand,
    buildPutStateBody,
    parseHttpProxy,
    createSpotifyConnect,
};
