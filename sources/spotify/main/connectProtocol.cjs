const zlib = require('node:zlib');
const { CLIENT_ID } = require('./signIn.cjs');

// sources/spotify/main/connectProtocol.cjs
// Pure Spotify Connect protocol helpers: normalizes playback snapshots, builds connect-state/v1
// PUT payloads, and decodes dealer messages (volume, cluster active device, transfer, and play).

const DEVICE_NAME = 'Folia';
const MAX_VOLUME = 65535;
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

const parseSkipTrackId = cmd => (
    parseTrackId(cmd.track?.uri)
    ?? (typeof cmd.track?.uid === 'string' && TRACK_ID.test(cmd.track.uid) ? cmd.track.uid : null)
);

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

/** Reads a protobuf varint starting at `offset`, returning `{ value, next }` or null. */
function readVarint(buffer, offset) {
    let value = 0;
    let shift = 0;
    let pos = offset;
    while (pos < buffer.length) {
        const byte = buffer[pos];
        pos += 1;
        value += (byte & 0x7f) * (2 ** shift);
        if ((byte & 0x80) === 0) return { value, next: pos };
        shift += 7;
        if (shift > 53) return null;
    }
    return null;
}

/** Skips one protobuf field value of `wireType` starting at `offset`, returning the next offset or null. */
function skipProtobufField(buffer, offset, wireType) {
    if (wireType === 0) {
        const v = readVarint(buffer, offset);
        return v ? v.next : null;
    }
    if (wireType === 1) return offset + 8 <= buffer.length ? offset + 8 : null;
    if (wireType === 2) {
        const len = readVarint(buffer, offset);
        if (!len || len.next + len.value > buffer.length) return null;
        return len.next + len.value;
    }
    if (wireType === 5) return offset + 4 <= buffer.length ? offset + 4 : null;
    return null;
}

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
        const tag = readVarint(buffer, offset);
        if (!tag) return null;
        offset = tag.next;
        const fieldNumber = tag.value >>> 3;
        const wireType = tag.value & 0x07;
        if (fieldNumber === 1 && wireType === 0) {
            const val = readVarint(buffer, offset);
            return val ? val.value : null;
        }
        const next = skipProtobufField(buffer, offset, wireType);
        if (next === null) return null;
        offset = next;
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

/** Extracts `trackId` from a protobuf ContextTrack message (field 1 = uri string). */
function decodeContextTrackUri(buffer) {
    let offset = 0;
    while (offset < buffer.length) {
        const tag = readVarint(buffer, offset);
        if (!tag) return null;
        offset = tag.next;
        const fieldNumber = tag.value >>> 3;
        const wireType = tag.value & 0x07;
        if (fieldNumber === 1 && wireType === 2) {
            const len = readVarint(buffer, offset);
            if (!len || len.next + len.value > buffer.length) return null;
            const uri = buffer.subarray(len.next, len.next + len.value).toString('utf8');
            return parseTrackId(uri);
        }
        const next = skipProtobufField(buffer, offset, wireType);
        if (next === null) return null;
        offset = next;
    }
    return null;
}

/** Extracts `active_device_id` from a `hm://connect-state/v1/cluster` dealer message. */
function parseClusterActiveDeviceId(message) {
    if (!message || message.type !== 'message' || message.uri !== 'hm://connect-state/v1/cluster') return null;
    const first = Array.isArray(message.payloads) ? message.payloads[0] : null;
    if (first && typeof first === 'object') {
        const id = first.cluster?.active_device_id;
        return typeof id === 'string' ? id : null;
    }
    if (typeof first !== 'string' || !first) return null;
    try {
        const parsed = JSON.parse(first);
        const id = parsed?.cluster?.active_device_id;
        if (typeof id === 'string') return id;
    } catch { /* not plain JSON */ }
    try {
        let bytes = Buffer.from(first, 'base64');
        const encoding = message.headers?.['Content-Encoding'] ?? message.headers?.['content-encoding'];
        if (encoding === 'gzip' || (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)) {
            bytes = zlib.gunzipSync(bytes);
        }
        try {
            const parsed = JSON.parse(bytes.toString('utf8'));
            const id = parsed?.cluster?.active_device_id;
            if (typeof id === 'string') return id;
        } catch { /* not UTF-8 JSON; parse protobuf */ }
        // ClusterUpdate.cluster is field 1 (wireType 2); Cluster.active_device_id is field 2 (wireType 2).
        let offset = 0;
        while (offset < bytes.length) {
            const tag = readVarint(bytes, offset);
            if (!tag) return null;
            offset = tag.next;
            const fieldNumber = tag.value >>> 3;
            const wireType = tag.value & 0x07;
            if (fieldNumber === 1 && wireType === 2) {
                const len = readVarint(bytes, offset);
                if (!len || len.next + len.value > bytes.length) return null;
                const cluster = bytes.subarray(len.next, len.next + len.value);
                let cOff = 0;
                while (cOff < cluster.length) {
                    const cTag = readVarint(cluster, cOff);
                    if (!cTag) return null;
                    cOff = cTag.next;
                    const cField = cTag.value >>> 3;
                    const cWire = cTag.value & 0x07;
                    if (cField === 2 && cWire === 2) {
                        const idLen = readVarint(cluster, cOff);
                        if (!idLen || idLen.next + idLen.value > cluster.length) return null;
                        return cluster.subarray(idLen.next, idLen.next + idLen.value).toString('utf8');
                    }
                    const nextC = skipProtobufField(cluster, cOff, cWire);
                    if (nextC === null) return null;
                    cOff = nextC;
                }
                return '';
            }
            const next = skipProtobufField(bytes, offset, wireType);
            if (next === null) return null;
            offset = next;
        }
    } catch { /* ignore malformed cluster payload */ }
    return null;
}

/** Extracts `{ trackId, positionMs, timestampMs, speed, isPaused }` from a protobuf Playback message. */
function decodeTransferPlayback(buffer) {
    let offset = 0;
    let trackId = null;
    let positionMs = 0;
    let timestampMs = 0;
    let speed = 1;
    let isPaused = false;
    while (offset < buffer.length) {
        const tag = readVarint(buffer, offset);
        if (!tag) break;
        offset = tag.next;
        const fieldNumber = tag.value >>> 3;
        const wireType = tag.value & 0x07;
        if (fieldNumber === 1 && wireType === 0) {
            const val = readVarint(buffer, offset);
            if (!val) break;
            timestampMs = val.value;
            offset = val.next;
            continue;
        }
        if (fieldNumber === 2 && wireType === 0) {
            const val = readVarint(buffer, offset);
            if (!val) break;
            positionMs = Math.max(0, Math.round(val.value));
            offset = val.next;
            continue;
        }
        if (fieldNumber === 3 && wireType === 1 && offset + 8 <= buffer.length) {
            const val = buffer.readDoubleLE(offset);
            if (Number.isFinite(val) && val >= 0) speed = val;
            offset += 8;
            continue;
        }
        if (fieldNumber === 4 && wireType === 0) {
            const val = readVarint(buffer, offset);
            if (!val) break;
            isPaused = val.value !== 0;
            offset = val.next;
            continue;
        }
        if (fieldNumber === 5 && wireType === 2) {
            const len = readVarint(buffer, offset);
            if (!len || len.next + len.value > buffer.length) break;
            trackId = decodeContextTrackUri(buffer.subarray(len.next, len.next + len.value));
            offset = len.next + len.value;
            continue;
        }
        const next = skipProtobufField(buffer, offset, wireType);
        if (next === null) break;
        offset = next;
    }
    return { trackId, positionMs, timestampMs, speed, isPaused };
}

/** Decodes a base64 TransferState protobuf payload into `{ trackId, positionMs, paused }`. */
function parseTransferCommand(cmd, nowMs = Date.now()) {
    const restore = cmd.options?.restore_paused;
    let trackId = null;
    let positionMs = 0;
    let timestampMs = 0;
    let speed = 1;
    let isPaused = false;

    if (typeof cmd.data === 'string' && cmd.data.length > 0) {
        try {
            let bytes = Buffer.from(cmd.data, 'base64');
            if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
                bytes = zlib.gunzipSync(bytes);
            }
            let offset = 0;
            while (offset < bytes.length) {
                const tag = readVarint(bytes, offset);
                if (!tag) break;
                offset = tag.next;
                const fieldNumber = tag.value >>> 3;
                const wireType = tag.value & 0x07;
                if (fieldNumber === 2 && wireType === 2) {
                    const len = readVarint(bytes, offset);
                    if (!len || len.next + len.value > bytes.length) break;
                    const parsed = decodeTransferPlayback(bytes.subarray(len.next, len.next + len.value));
                    trackId = parsed.trackId;
                    positionMs = parsed.positionMs;
                    timestampMs = parsed.timestampMs;
                    speed = parsed.speed;
                    isPaused = parsed.isPaused;
                    break;
                }
                const next = skipProtobufField(bytes, offset, wireType);
                if (next === null) break;
                offset = next;
            }
            if (!trackId) {
                const match = /spotify:track:([0-9A-Za-z]{22})/.exec(bytes.toString('utf8'));
                if (match) trackId = match[1];
            }
        } catch { /* ignore malformed transfer payload */ }
    }

    const paused = restore === 'pause' ? true : restore === 'resume' ? false : isPaused;
    if (!paused && cmd.options?.restore_position === 'extrapolate' && timestampMs > 0 && speed > 0) {
        const elapsed = nowMs - timestampMs;
        if (elapsed > 0 && elapsed < 6 * 60 * 60 * 1000) {
            positionMs = Math.max(0, Math.round(positionMs + elapsed * speed));
        }
    }
    return {
        type: 'transfer',
        ...(trackId ? { trackId } : {}),
        positionMs,
        paused,
    };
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
    const trackUid = typeof skip?.track_uid === 'string' && skip.track_uid ? skip.track_uid : null;
    if (!hasIndex && trackUid && contextKind === 'playlist') {
        return { type: 'playPlaylistUid', playlistId: contextId, trackUid, positionMs };
    }
    const trackIndex = hasIndex ? Number(skip.track_index) : 0;
    if (!Number.isInteger(trackIndex) || trackIndex < 0) return null;
    // If the command specified a non-index target (e.g. an unmatched track_uid or episode URI), do not guess.
    if (!hasIndex && skip && (skip.track_uri !== undefined || skip.uri !== undefined || skip.track_uid !== undefined)) {
        return null;
    }
    return { type: 'playContext', contextKind, contextId, trackIndex, positionMs };
}

/** Parses an incoming dealer request payload into a normalized remote command, or null. */
function parseDealerCommand(message, nowMs = Date.now()) {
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
        case 'skip_next': {
            const trackId = parseSkipTrackId(cmd);
            return trackId ? { type: 'next', trackId } : { type: 'next' };
        }
        case 'skip_prev': {
            const trackId = parseSkipTrackId(cmd);
            return trackId ? { type: 'previous', trackId } : { type: 'previous' };
        }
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
            return parseTransferCommand(cmd, nowMs);
        case 'play': {
            const rawSeek = Number(cmd.options?.seek_to);
            const positionMs = Number.isFinite(rawSeek) && rawSeek > 0 ? Math.round(rawSeek) : 0;
            const trackId = resolvePlayTrackId(cmd);
            if (trackId) return { type: 'play', trackId, positionMs };
            return resolvePlayContext(cmd, positionMs);
        }
        case 'add_to_queue': {
            const trackId = parseTrackId(cmd.track?.uri) ?? parseTrackId(cmd.uri);
            return trackId ? { type: 'enqueue', trackId } : null;
        }
        // Only single-track append is supported via enqueue; batch queue edits, reordering, and removals are not mirrored.
        case 'set_queue': {
            const nextTracks = Array.isArray(cmd.next_tracks) ? cmd.next_tracks : [];
            let trackId = null;
            for (const item of nextTracks) {
                const isQueued = item?.metadata?.is_queued === 'true'
                    || item?.metadata?.is_queued === true
                    || item?.provider === 'queue';
                if (!isQueued) continue;
                const parsed = parseTrackId(item?.uri);
                if (parsed) trackId = parsed;
            }
            return trackId ? { type: 'enqueue', trackId } : null;
        }
        default:
            return null;
    }
}

/** Builds the connect-state/v1 PUT payload describing this device and its current playback state. */
function buildPutStateBody({
    deviceId, state, reason, nowMs, sessionId, playbackId,
    startedPlayingAt = 0, lastCommandMessageId = 0, lastCommandSentBy = '',
}) {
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
        device_id: `hobs_${deviceId}`,
        client_id: CLIENT_ID,
        brand: 'Folia',
        model: 'Desktop',
    };

    const activeSince = active ? (startedPlayingAt > 0 ? startedPlayingAt : nowMs) : 0;
    const playingForMs = active ? Math.max(0, nowMs - activeSince) : 0;
    const body = {
        member_type: 'CONNECT_STATE',
        put_state_reason: reason,
        client_side_timestamp: String(nowMs),
        is_active: active,
        started_playing_at: String(activeSince),
        has_been_playing_for_ms: String(playingForMs),
        ...(lastCommandSentBy || lastCommandMessageId > 0
            ? {
                last_command_message_id: lastCommandMessageId,
                last_command_sent_by_device_id: lastCommandSentBy,
            }
            : {}),
        device: {
            device_info: deviceInfo,
        },
    };

    if (!active) return body;

    const trackUri = `spotify:track:${state.trackId}`;
    const toNeighbor = id => ({ uri: `spotify:track:${id}`, uid: id, provider: 'context' });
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

module.exports = {
    DEVICE_NAME,
    MAX_VOLUME,
    normalizeReport,
    parseDealerVolume,
    parseClusterActiveDeviceId,
    parseDealerCommand,
    buildPutStateBody,
};
