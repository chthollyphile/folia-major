const crypto = require('node:crypto');
const zlib = require('node:zlib');
const WebSocket = require('ws');
const { CLIENT_ID } = require('./signIn.cjs');
const { describeError } = require('./errors.cjs');

// sources/spotify/main/connect.cjs
// Spotify Connect client for standard playback mode: keeps a dealer WebSocket open while the
// account is signed in on standard mode, registers this computer as a Connect device ("Folia")
// through spclient's connect-state/v1 API, publishes throttled playback state snapshots, and
// forwards remote player/volume commands back to the renderer via `onCommand`.

const DEALER_URL = 'wss://dealer.spotify.com/';
const CONNECT_STATE_URL = 'https://spclient.wg.spotify.com/connect-state/v1/devices';
const DEVICE_NAME = 'Folia';
const MAX_VOLUME = 65535;
const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const REQUEST_LIMIT_MS = 15_000;
const INITIAL_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 30_000;
const TRACK_ID = /^[0-9A-Za-z]{22}$/;
const TRACK_URI = /^spotify:track:([0-9A-Za-z]{22})$/;
const PLAYLIST_URI = /^spotify:(?:user:[^:]+:)?playlist:([0-9A-Za-z]{22})$/;
const ALBUM_URI = /^spotify:album:([0-9A-Za-z]{22})$/;
const LIKED_URI = /^spotify:user:[^:]+:collection$/;
const MAX_NEIGHBOR_TRACKS = 5;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const parseTrackId = value => {
    if (typeof value !== 'string') return null;
    const match = TRACK_URI.exec(value);
    return match ? match[1] : null;
};

const normalizeTrackIds = list => {
    if (!Array.isArray(list)) return [];
    const ids = [];
    for (const item of list) {
        if (typeof item === 'string' && TRACK_ID.test(item)) {
            ids.push(item);
            if (ids.length >= MAX_NEIGHBOR_TRACKS) break;
        }
    }
    return ids;
};

/** Normalizes a playback report coming from the renderer into a safe internal snapshot. */
function normalizeReport(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const volume = Number.isFinite(raw.volume) ? clamp(Number(raw.volume), 0, 1) : 1;
    const loopMode = raw.loopMode === 'one' || raw.loopMode === 'all' ? raw.loopMode : 'off';
    const shuffling = raw.shuffling === true;
    const trackId = typeof raw.trackId === 'string' && TRACK_ID.test(raw.trackId) ? raw.trackId : null;
    const active = raw.active === true && trackId !== null;
    if (!active) {
        return {
            active: false,
            trackId: null,
            title: '',
            artist: '',
            album: '',
            isPlaying: false,
            positionMs: 0,
            durationMs: 0,
            volume,
            loopMode,
            shuffling,
            prevTrackIds: [],
            nextTrackIds: [],
        };
    }
    return {
        active: true,
        trackId,
        title: typeof raw.title === 'string' ? raw.title.slice(0, 200) : '',
        artist: typeof raw.artist === 'string' ? raw.artist.slice(0, 200) : '',
        album: typeof raw.album === 'string' ? raw.album.slice(0, 200) : '',
        isPlaying: raw.isPlaying === true,
        positionMs: Math.max(0, Math.round(Number(raw.positionMs) || 0)),
        durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
        volume,
        loopMode,
        shuffling,
        prevTrackIds: normalizeTrackIds(raw.prevTrackIds),
        nextTrackIds: normalizeTrackIds(raw.nextTrackIds),
    };
}

/** Reads field 1 (varint int32 `volume`) from a protobuf SetVolumeCommand buffer. */
function decodeSetVolumeProtobuf(buffer) {
    let offset = 0;
    while (offset < buffer.length) {
        const tag = buffer[offset];
        offset += 1;
        const fieldNumber = tag >> 3;
        const wireType = tag & 0x07;
        if (wireType === 0) {
            let value = 0;
            let shift = 0;
            while (offset < buffer.length) {
                const byte = buffer[offset];
                offset += 1;
                value += (byte & 0x7f) * (2 ** shift);
                if ((byte & 0x80) === 0) break;
                shift += 7;
                if (shift > 35) return null;
            }
            if (fieldNumber === 1) return value;
        } else if (wireType === 2) {
            let length = 0;
            let shift = 0;
            while (offset < buffer.length) {
                const byte = buffer[offset];
                offset += 1;
                length += (byte & 0x7f) * (2 ** shift);
                if ((byte & 0x80) === 0) break;
                shift += 7;
                if (shift > 28) return null;
            }
            offset += length;
        } else {
            return null;
        }
    }
    return null;
}

/** Extracts a normalized volume command (0..1) from a dealer volume message or request. */
function parseDealerVolume(message) {
    if (!message || typeof message !== 'object') return null;
    if (message.type === 'request' && message.message_ident === 'hm://connect-state/v1/connect/volume') {
        const rawVolume = Number(message.payload?.volume ?? message.payload?.command?.volume);
        if (!Number.isFinite(rawVolume)) return null;
        return { type: 'volume', volume: clamp(rawVolume / MAX_VOLUME, 0, 1) };
    }
    if (message.type !== 'message' || message.uri !== 'hm://connect-state/v1/connect/volume') return null;
    const first = Array.isArray(message.payloads) ? message.payloads[0] : null;
    if (first === null || first === undefined) return null;
    if (typeof first === 'object') {
        const rawVolume = Number(first.volume);
        return Number.isFinite(rawVolume) ? { type: 'volume', volume: clamp(rawVolume / MAX_VOLUME, 0, 1) } : null;
    }
    if (typeof first !== 'string') return null;
    // Try plain JSON first, then base64-encoded JSON or protobuf SetVolumeCommand (optionally gzipped).
    try {
        const parsed = JSON.parse(first);
        const rawVolume = Number(parsed?.volume);
        if (Number.isFinite(rawVolume)) return { type: 'volume', volume: clamp(rawVolume / MAX_VOLUME, 0, 1) };
    } catch { /* not plain JSON */ }
    let bytes;
    try {
        bytes = Buffer.from(first, 'base64');
    } catch {
        return null;
    }
    if (bytes.length === 0) return null;
    const encoding = message.headers?.['Content-Encoding'] ?? message.headers?.['content-encoding'];
    if (encoding === 'gzip' || (bytes[0] === 0x1f && bytes[1] === 0x8b)) {
        try {
            bytes = zlib.gunzipSync(bytes);
        } catch {
            return null;
        }
    }
    try {
        const parsed = JSON.parse(bytes.toString('utf8'));
        const rawVolume = Number(parsed?.volume);
        if (Number.isFinite(rawVolume)) return { type: 'volume', volume: clamp(rawVolume / MAX_VOLUME, 0, 1) };
    } catch { /* not UTF-8 JSON; fall through to protobuf */ }
    const rawVolume = decodeSetVolumeProtobuf(bytes);
    if (!Number.isFinite(rawVolume) || rawVolume < 0 || rawVolume > MAX_VOLUME) return null;
    return { type: 'volume', volume: clamp(rawVolume / MAX_VOLUME, 0, 1) };
}

/** Extracts a playable Spotify track id from a Connect `play` command payload. */
function resolvePlayTrackId(cmd) {
    const skip = cmd.options?.skip_to;
    const direct = parseTrackId(skip?.track_uri)
        ?? parseTrackId(skip?.uri)
        ?? parseTrackId(cmd.track?.uri)
        ?? parseTrackId(cmd.uri)
        ?? parseTrackId(cmd.context?.uri);
    if (direct) return direct;

    const hasSkipTarget = Boolean(
        skip && (
            skip.track_uri !== undefined
            || skip.uri !== undefined
            || skip.track_uid !== undefined
            || skip.track_index !== undefined
        ),
    );
    const pages = Array.isArray(cmd.context?.pages) ? cmd.context.pages : [];
    if (pages.length === 0) return null;

    if (typeof skip?.track_uid === 'string' && skip.track_uid) {
        for (const page of pages) {
            const tracks = Array.isArray(page?.tracks) ? page.tracks : [];
            const matched = tracks.find(track => track?.uid === skip.track_uid);
            const id = parseTrackId(matched?.uri);
            if (id) return id;
        }
    }

    const trackIndex = Number(skip?.track_index);
    if (Number.isInteger(trackIndex) && trackIndex >= 0) {
        const rawPage = Number(skip?.page_index);
        const pageIndex = Number.isInteger(rawPage) && rawPage >= 0 ? rawPage : 0;
        const pageTracks = Array.isArray(pages[pageIndex]?.tracks) ? pages[pageIndex].tracks : [];
        const byPage = parseTrackId(pageTracks[trackIndex]?.uri);
        if (byPage) return byPage;
        const allTracks = pages.flatMap(page => (Array.isArray(page?.tracks) ? page.tracks : []));
        const byFlat = parseTrackId(allTracks[trackIndex]?.uri);
        if (byFlat) return byFlat;
    }

    // Only fall back to the first track in pages when the command did not request a specific track.
    if (hasSkipTarget) return null;

    for (const page of pages) {
        const tracks = Array.isArray(page?.tracks) ? page.tracks : [];
        for (const track of tracks) {
            const id = parseTrackId(track?.uri);
            if (id) return id;
        }
    }
    return null;
}

/** Builds a context lookup command when a playlist/album/liked track index is outside inline pages. */
function resolvePlayContext(cmd, positionMs) {
    const uri = typeof cmd.context?.uri === 'string' ? cmd.context.uri : '';
    let contextKind = null;
    let contextId = null;
    const playlistMatch = PLAYLIST_URI.exec(uri);
    if (playlistMatch) {
        contextKind = 'playlist';
        contextId = playlistMatch[1];
    } else {
        const albumMatch = ALBUM_URI.exec(uri);
        if (albumMatch) {
            contextKind = 'album';
            contextId = albumMatch[1];
        } else if (LIKED_URI.test(uri)) {
            contextKind = 'liked';
            contextId = 'liked';
        }
    }
    if (!contextKind || !contextId) return null;

    const skip = cmd.options?.skip_to;
    const hasIndex = skip?.track_index !== undefined;
    const trackIndex = hasIndex ? Number(skip.track_index) : 0;
    if (!Number.isInteger(trackIndex) || trackIndex < 0) return null;
    // If the command specified a non-index target (e.g. an unmatched track_uid or episode URI), do not guess.
    if (!hasIndex && skip && (skip.track_uri !== undefined || skip.uri !== undefined || skip.track_uid !== undefined)) {
        return null;
    }
    return { type: 'playContext', contextKind, contextId, trackIndex, positionMs };
}

/** Parses an incoming dealer request payload into a normalized remote command, or null. */
function parseDealerCommand(message) {
    const volumeCmd = parseDealerVolume(message);
    if (volumeCmd) return volumeCmd;
    if (!message || message.type !== 'request') return null;
    const ident = message.message_ident;
    if (ident !== 'hm://connect-state/v1/player/command') return null;
    const cmd = message.payload?.command;
    if (!cmd || typeof cmd.endpoint !== 'string') return null;
    switch (cmd.endpoint) {
        case 'pause':
            return { type: 'pause' };
        case 'resume':
            return { type: 'resume' };
        case 'skip_next':
            return { type: 'next' };
        case 'skip_prev':
            return { type: 'previous' };
        case 'seek_to': {
            const positionMs = Number(cmd.value);
            if (!Number.isFinite(positionMs)) return null;
            return { type: 'seek', positionMs: Math.max(0, Math.round(positionMs)) };
        }
        case 'set_repeating_track':
            return { type: 'repeat', mode: cmd.value ? 'one' : 'off' };
        case 'set_repeating_context':
            return { type: 'repeat', mode: cmd.value ? 'all' : 'off' };
        case 'set_shuffling_context':
            return { type: 'shuffle', enabled: Boolean(cmd.value) };
        case 'set_options': {
            const hasShuffle = typeof cmd.shuffling_context === 'boolean';
            const hasRepeatTrack = typeof cmd.repeating_track === 'boolean';
            const hasRepeatContext = typeof cmd.repeating_context === 'boolean';
            if (!hasShuffle && !hasRepeatTrack && !hasRepeatContext) return null;
            const repeat = hasRepeatTrack || hasRepeatContext
                ? (cmd.repeating_track ? 'one' : cmd.repeating_context ? 'all' : 'off')
                : undefined;
            return {
                type: 'options',
                ...(hasShuffle ? { shuffling: cmd.shuffling_context } : {}),
                ...(repeat !== undefined ? { repeat } : {}),
            };
        }
        case 'transfer':
            return { type: 'transfer' };
        case 'play': {
            const rawSeek = Number(cmd.options?.seek_to);
            const positionMs = Number.isFinite(rawSeek) && rawSeek > 0 ? Math.round(rawSeek) : 0;
            const trackId = resolvePlayTrackId(cmd);
            if (trackId) return { type: 'play', trackId, positionMs };
            return resolvePlayContext(cmd, positionMs);
        }
        default:
            return null;
    }
}

/** Builds the connect-state/v1 PUT payload describing this device and its current playback state. */
function buildPutStateBody({ deviceId, state, reason, nowMs, sessionId, playbackId }) {
    const volume = Math.round(clamp(state?.volume ?? 1, 0, 1) * MAX_VOLUME);
    const active = Boolean(state?.active && state.trackId);
    const deviceInfo = {
        can_play: true,
        volume,
        name: DEVICE_NAME,
        capabilities: {
            can_be_player: true,
            gaia_eq_connect_id: true,
            supports_logout: false,
            is_observable: true,
            volume_steps: 64,
            supported_types: ['audio/track'],
            command_acks: true,
            supports_rename: false,
            hidden: false,
            disable_volume: false,
            connect_disabled: false,
            supports_playlist_v2: true,
            is_controllable: true,
            supports_external_episodes: false,
            supports_set_backend_metadata: false,
            supports_transfer_command: true,
            supports_command_request: true,
            is_voice_enabled: false,
            needs_full_player_state: false,
            supports_gzip_pushes: false,
            supports_set_options_command: true,
            supports_hifi: { fully_supported: false, user_eligible: false, device_supported: false },
        },
        device_software_version: 'Spotify-11.1.0',
        device_type: 'COMPUTER',
        spirc_version: '3.2.6',
        device_id: deviceId,
        client_id: CLIENT_ID,
        brand: 'Folia',
        model: 'Desktop',
    };

    const body = {
        member_type: 'CONNECT_STATE',
        put_state_reason: reason,
        client_side_timestamp: String(nowMs),
        is_active: active,
        started_playing_at: active ? String(nowMs) : '0',
        has_been_playing_for_ms: active ? String(state.positionMs) : '0',
        device: {
            device_info: deviceInfo,
        },
    };

    if (!active) return body;

    const trackUri = `spotify:track:${state.trackId}`;
    const toNeighbor = id => ({ uri: `spotify:track:${id}`, provider: 'context' });
    body.device.player_state = {
        timestamp: String(nowMs),
        context_uri: trackUri,
        context_url: '',
        context_restrictions: {},
        play_origin: { feature_identifier: 'folia', feature_version: '1.0.0' },
        index: { page: 0, track: 0 },
        track: {
            uri: trackUri,
            uid: state.trackId,
            metadata: {
                title: state.title,
                artist_name: state.artist,
                album_title: state.album,
            },
            provider: 'context',
        },
        playback_id: playbackId,
        playback_speed: state.isPlaying ? 1 : 0,
        position_as_of_timestamp: String(state.positionMs),
        duration: String(state.durationMs),
        is_playing: true,
        is_paused: !state.isPlaying,
        is_buffering: false,
        is_system_initiated: false,
        options: {
            shuffling_context: state.shuffling === true,
            repeating_context: state.loopMode === 'all',
            repeating_track: state.loopMode === 'one',
        },
        restrictions: {},
        suppressions: {},
        prev_tracks: state.prevTrackIds.map(toNeighbor),
        next_tracks: state.nextTrackIds.map(toNeighbor),
        session_id: sessionId,
        signals: [],
    };
    return body;
}

/** Creates the main-process Spotify Connect state machine and dealer transport. */
function createSpotifyConnect({
    accessToken,
    deviceId,
    fetch,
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
    let socket = null;
    let connectionId = null;
    let pingTimer = null;
    let pongTimer = null;
    let reconnectTimer = null;
    let backoffMs = INITIAL_BACKOFF_MS;
    let lastReport = null;
    let inFlight = false;
    let putAbort = null;
    let pendingReason = null;
    let sessionId = randomHex(8);
    let playbackId = randomHex(16);
    let lastTrackId = null;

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
        const effectiveReason = reason === 'NEW_DEVICE'
            ? 'NEW_DEVICE'
            : snapshot?.active ? reason : 'BECAME_INACTIVE';
        const id = deviceId();
        const body = buildPutStateBody({
            deviceId: id,
            state: snapshot,
            reason: effectiveReason,
            nowMs: now(),
            sessionId,
            playbackId,
        });
        let needsReconnect = false;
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
            if (currentEpoch !== epoch) return;
            if (response.status === 401) {
                await accessToken(true).catch(() => {});
                needsReconnect = true;
            } else if (response.status === 404 || response.status === 410) {
                warn(`[Spotify] Connect connection expired (HTTP ${response.status}); reconnecting`);
                needsReconnect = true;
            } else if (!response.ok) {
                warn(`[Spotify] Connect state update refused: HTTP ${response.status}`);
            }
        } catch (error) {
            if (currentEpoch === epoch) {
                warn(`[Spotify] Connect state update failed: ${describeError(error)}`);
            }
        } finally {
            if (putAbort === controller) putAbort = null;
            if (currentEpoch === epoch) {
                inFlight = false;
                if (needsReconnect) {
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
                backoffMs = INITIAL_BACKOFF_MS;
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
            }
            return;
        }

        if (message.type === 'request') {
            const command = parseDealerCommand(message);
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
        Promise.resolve()
            .then(() => accessToken())
            .then(token => {
                if (currentEpoch !== epoch || phase === 'stopped' || !isEligible()) return;
                const url = `${DEALER_URL}?access_token=${encodeURIComponent(token)}`;
                const ws = new WebSocketClass(url);
                socket = ws;
                ws.on('message', raw => handleMessage(ws, raw, currentEpoch));
                ws.on('error', error => {
                    if (currentEpoch !== epoch || ws !== socket) return;
                    warn(`[Spotify] Connect dealer error: ${describeError(error)}`);
                });
                ws.on('close', () => {
                    if (currentEpoch !== epoch || ws !== socket) return;
                    socket = null;
                    connectionId = null;
                    clearPing();
                    clearPong();
                    scheduleReconnect(currentEpoch);
                });
            }, error => {
                if (currentEpoch !== epoch || phase === 'stopped') return;
                warn(`[Spotify] Connect could not obtain token: ${describeError(error)}`);
                scheduleReconnect(currentEpoch);
            });
    };

    const stop = () => {
        if (phase === 'stopped') return;
        epoch += 1;
        pendingReason = null;
        inFlight = false;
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
            if (phase === 'connecting' || phase === 'ready') return;
            openConnection();
        },
        /** Stops Connect and returns to idle (can be started again later). */
        stop,
        /** Permanently shuts down Connect when the source is unloaded. */
        dispose() {
            epoch += 1;
            pendingReason = null;
            inFlight = false;
            clearReconnect();
            closeSocket();
            phase = 'stopped';
        },
        /** Updates the latest playback snapshot and publishes it to Spotify Connect. */
        report(raw) {
            if (phase === 'stopped') return;
            const normalized = normalizeReport(raw);
            if (!normalized) return;
            const prevVolume = lastReport?.volume;
            const prevTrack = lastReport?.trackId;
            const prevActive = lastReport?.active;
            const prevPlaying = lastReport?.isPlaying;
            lastReport = normalized;
            if (!isEligible()) {
                if (phase !== 'idle') stop();
                return;
            }
            if (phase === 'idle') {
                openConnection();
                return;
            }
            if (phase !== 'ready' || !connectionId) return;
            const volumeOnly = prevActive === normalized.active
                && prevTrack === normalized.trackId
                && prevPlaying === normalized.isPlaying
                && prevVolume !== normalized.volume;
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
    createSpotifyConnect,
};
