import type { FoliumClientApi, FoliumDisposer, FoliumLabel, FoliumLoopMode, FoliumQueueItem, FoliumSong } from '@folia/folium';
import { querySpotify, requestSpotify } from './spotifyTransport';
import { spotifyPlaysThroughSoloist } from './spotifySoloistPlayback';
import { spotifyCatalog } from './spotifyCatalog';
import { SPOTIFY_LIKED_ID, spotifyId, spotifyUri } from './spotifyNormalize';
import localeZhCN from '../locales/zh-CN.json';
import localeEn from '../locales/en.json';
import localeIn from '../locales/in.json';
import localeVi from '../locales/vi.json';

// sources/spotify/client/spotifyConnect.ts
// Client-side bridge for Spotify Connect (standard playback mode): subscribes to host playback
// events via Folium APIs to publish debounced state snapshots to the main entry, and executes
// remote commands pushed over `folium.rpc` (`connect.command`) through `folium.playback` / `folium.omni`.

const TRACK_ID = /^[0-9A-Za-z]{22}$/;
const REPORT_DEBOUNCE_MS = 120;
const NEIGHBOR_LIMIT = 5;
const QUEUE_PAGE_LIMIT = 100;
const PLAYLIST_UID_PAGE_ROWS = 500;
const PLAYLIST_UID_MAX_PAGES = 20;
const PLAYLIST_UID_CACHE_LIMIT = 4;
const PLAYLIST_UID_CACHE_TTL_MS = 5 * 60 * 1000;

type ConnectLocaleKey = keyof typeof localeZhCN.connect;

const connectLabel = (key: ConnectLocaleKey): FoliumLabel => ({
    'zh-CN': localeZhCN.connect[key],
    en: localeEn.connect[key],
    in: localeIn.connect[key],
    vi: localeVi.connect[key],
});

interface PlaylistUidCacheEntry {
    uids: Map<string, string>;
    complete: boolean;
    fetchedAt: number;
}

const playlistUidCache = new Map<string, PlaylistUidCacheEntry>();

interface PlaylistUidAnswer {
    playlistV2?: {
        content?: {
            totalCount?: number;
            items?: Array<{ uid?: string; itemV2?: { data?: { uri?: string } } }>;
        };
    };
}

export type SpotifyConnectCommand =
    | { type: 'pause' }
    | { type: 'resume' }
    | { type: 'next'; trackId?: string }
    | { type: 'previous'; trackId?: string }
    | { type: 'seek'; positionMs: number }
    | { type: 'volume'; volume: number }
    | { type: 'repeat'; mode: FoliumLoopMode }
    | { type: 'shuffle'; enabled: boolean }
    | { type: 'options'; shuffling?: boolean; repeat?: FoliumLoopMode }
    | { type: 'transfer'; trackId?: string; positionMs?: number; paused?: boolean }
    | { type: 'cede' }
    | { type: 'play'; trackId: string; positionMs: number }
    | { type: 'enqueue'; trackId: string }
    | { type: 'playContext'; contextKind: 'playlist' | 'album' | 'liked'; contextId: string; trackIndex: number; positionMs: number }
    | { type: 'playPlaylistUid'; playlistId: string; trackUid: string; positionMs: number };

const isSpotifySong = (song: FoliumSong | null | undefined): song is FoliumSong & { id: string } => (
    Boolean(song && song.source === 'spotify' && typeof song.id === 'string' && TRACK_ID.test(song.id))
);

const isCommand = (payload: unknown): payload is SpotifyConnectCommand => (
    Boolean(payload && typeof payload === 'object' && typeof (payload as { type?: unknown }).type === 'string')
);

/** Collects adjacent Spotify track ids around `currentIndex` for Connect preview lists. */
const collectNeighborTracks = (items: readonly FoliumQueueItem[], currentIndex: number) => {
    if (currentIndex < 0) return { prevTrackIds: [] as string[], nextTrackIds: [] as string[] };
    const prevTrackIds: string[] = [];
    const nextTrackIds: string[] = [];
    for (const item of items) {
        if (!isSpotifySong(item.song)) continue;
        if (item.index < currentIndex) {
            prevTrackIds.push(item.song.id);
        } else if (item.index > currentIndex && nextTrackIds.length < NEIGHBOR_LIMIT) {
            nextTrackIds.push(item.song.id);
        }
    }
    return {
        prevTrackIds: prevTrackIds.slice(-NEIGHBOR_LIMIT),
        nextTrackIds,
    };
};

/** Finds the target or nearest Spotify track before or after `currentIndex` in the host queue. */
const findAdjacentSpotifyItem = (
    items: readonly FoliumQueueItem[],
    currentIndex: number,
    direction: 'next' | 'previous',
    loopMode: FoliumLoopMode,
    targetTrackId?: string,
): FoliumQueueItem | null => {
    const spotifyItems = items.filter(item => isSpotifySong(item.song));
    if (spotifyItems.length === 0) return null;
    if (targetTrackId) {
        if (direction === 'next') {
            const after = spotifyItems.find(item => item.index > currentIndex && item.song.id === targetTrackId);
            if (after) return after;
        } else {
            for (let i = spotifyItems.length - 1; i >= 0; i -= 1) {
                if (spotifyItems[i].index < currentIndex && spotifyItems[i].song.id === targetTrackId) {
                    return spotifyItems[i];
                }
            }
        }
        return spotifyItems.find(item => item.song.id === targetTrackId) ?? null;
    }
    if (direction === 'next') {
        const after = spotifyItems.find(item => item.index > currentIndex);
        if (after) return after;
        return loopMode === 'all' ? spotifyItems[0] : null;
    }
    for (let i = spotifyItems.length - 1; i >= 0; i -= 1) {
        if (spotifyItems[i].index < currentIndex) return spotifyItems[i];
    }
    return loopMode === 'all' ? spotifyItems[spotifyItems.length - 1] : null;
};

/** Resolves a single Spotify track id at `trackIndex` inside a playlist, album, or Liked Songs. */
const defaultResolveContextTrack = async (
    contextKind: 'playlist' | 'album' | 'liked',
    contextId: string,
    trackIndex: number,
): Promise<string | null> => {
    const page = contextKind === 'album'
        ? await spotifyCatalog.getAlbumTracks?.(contextId, 1, trackIndex)
        : await spotifyCatalog.getPlaylistTracks?.(contextKind === 'liked' ? SPOTIFY_LIKED_ID : contextId, 1, trackIndex);
    const id = page?.items[0]?.id;
    return typeof id === 'string' && TRACK_ID.test(id) ? id : null;
};

/** Resolves a Spotify track id by playlist row `uid`, paging 500 rows at a time with a small in-memory cache. */
const defaultResolvePlaylistUid = async (playlistId: string, trackUid: string): Promise<string | null> => {
    const now = Date.now();
    const cached = playlistUidCache.get(playlistId);
    if (cached && now - cached.fetchedAt < PLAYLIST_UID_CACHE_TTL_MS) {
        const hit = cached.uids.get(trackUid);
        if (hit) return hit;
        if (cached.complete) return null;
    }

    const uids = new Map<string, string>();
    const uri = spotifyUri('playlist', playlistId);
    let offset = 0;
    let complete = false;
    let found: string | null = null;

    for (let page = 0; page < PLAYLIST_UID_MAX_PAGES; page += 1) {
        const answer = await querySpotify<PlaylistUidAnswer>('fetchPlaylist', {
            uri,
            offset,
            limit: PLAYLIST_UID_PAGE_ROWS,
            enableWatchFeedEntrypoint: false,
        });
        const content = answer.playlistV2?.content;
        const rows = Array.isArray(content?.items) ? content.items : [];
        for (const row of rows) {
            const id = spotifyId(row.itemV2?.data?.uri, 'track');
            if (typeof row.uid === 'string' && row.uid && id) {
                uids.set(row.uid, id);
                if (row.uid === trackUid) found = id;
            }
        }
        offset += rows.length;
        const total = content?.totalCount;
        if (rows.length === 0 || (typeof total === 'number' && offset >= total)) {
            complete = true;
            break;
        }
        if (found) break;
    }

    if (playlistUidCache.size >= PLAYLIST_UID_CACHE_LIMIT && !playlistUidCache.has(playlistId)) {
        const oldest = playlistUidCache.keys().next().value;
        if (oldest !== undefined) playlistUidCache.delete(oldest);
    }
    playlistUidCache.set(playlistId, { uids, complete, fetchedAt: Date.now() });
    return found;
};

/** Starts the client-side Spotify Connect bridge; returns a disposer to detach all listeners. */
export function startSpotifyConnect(
    folium: FoliumClientApi,
    options?: {
        sendReport?: (payload: Record<string, unknown>) => Promise<unknown>;
        setEnabled?: (enabled: boolean) => Promise<unknown>;
        resolveContextTrack?: (kind: 'playlist' | 'album' | 'liked', id: string, index: number) => Promise<string | null>;
        resolvePlaylistUid?: (playlistId: string, trackUid: string) => Promise<string | null>;
        isSoloist?: () => boolean;
        debounceMs?: number;
    },
): FoliumDisposer {
    if (folium.env.context === 'export') return () => {};
    const sendReport = options?.sendReport ?? (payload => requestSpotify('connect_report', payload));
    const setEnabled = options?.setEnabled ?? (value => requestSpotify('connect_enabled', { enabled: value }));
    const resolveContextTrack = options?.resolveContextTrack ?? defaultResolveContextTrack;
    const resolvePlaylistUid = options?.resolvePlaylistUid ?? defaultResolvePlaylistUid;
    const isSoloist = options?.isSoloist ?? spotifyPlaysThroughSoloist;
    const debounceMs = options?.debounceMs ?? REPORT_DEBOUNCE_MS;

    const settingsSection = folium.registries.settingsSections.register({
        id: 'connect',
        label: connectLabel('title'),
        description: connectLabel('description'),
        settings: [
            {
                key: 'enabled',
                type: 'boolean',
                label: connectLabel('enabled'),
                description: connectLabel('enabledDescription'),
                defaultValue: false,
            },
        ],
    });

    const readEnabled = () => settingsSection.settings.get().enabled === true;

    let disposed = false;
    let enabled = readEnabled();
    let hasActivatedThisSession = false;
    let shuffling = false;
    let suppressNextPauseReport = false;
    let pendingSeek: { trackId: string; positionSec: number; expiresAt: number } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
        if (timer === null) return;
        clearTimeout(timer);
        timer = null;
    };

    const buildSnapshot = (): Record<string, unknown> => {
        const state = folium.playback.getState();
        const { volume, muted } = folium.playback.getVolume();
        const loopMode = folium.playback.getLoopMode();
        const effectiveVolume = muted ? 0 : volume;
        if (isSpotifySong(state.song) && state.state === 'playing') {
            hasActivatedThisSession = true;
        }
        if (!isSpotifySong(state.song) || state.state === 'stopped' || !hasActivatedThisSession) {
            return { active: false, volume: effectiveVolume, loopMode, shuffling };
        }
        const queue = folium.playback.getQueue({ limit: QUEUE_PAGE_LIMIT });
        const { prevTrackIds, nextTrackIds } = collectNeighborTracks(queue.items, queue.currentIndex);
        return {
            active: true,
            trackId: state.song.id,
            title: state.song.title,
            artist: state.song.artist,
            album: state.song.album ?? '',
            isPlaying: state.state === 'playing',
            positionMs: Math.max(0, Math.round(state.position * 1000)),
            durationMs: Math.max(0, Math.round(state.duration * 1000)),
            volume: effectiveVolume,
            loopMode,
            shuffling,
            prevTrackIds,
            nextTrackIds,
        };
    };

    const pushNow = () => {
        clearTimer();
        if (disposed || !enabled || isSoloist()) return;
        let account: ReturnType<FoliumClientApi['account']['getState']>;
        try {
            account = folium.account.getState('spotify');
        } catch {
            return;
        }
        if (!account || account.status !== 'signed-in') return;
        void sendReport(buildSnapshot()).catch((error: unknown) => {
            console.warn('[Spotify] Connect state report failed', error);
        });
    };

    const schedulePush = () => {
        if (disposed || !enabled || isSoloist()) return;
        clearTimer();
        timer = setTimeout(pushNow, debounceMs);
    };

    const syncEnabled = (nextEnabled: boolean) => {
        enabled = nextEnabled;
        if (!enabled) {
            clearTimer();
            pendingSeek = null;
        }
        void setEnabled(enabled).catch((error: unknown) => {
            console.warn('[Spotify] Connect toggle sync failed', error);
        });
        if (enabled) schedulePush();
    };

    const skipSpotify = async (direction: 'next' | 'previous', targetTrackId?: string) => {
        const queue = folium.playback.getQueue({ limit: QUEUE_PAGE_LIMIT });
        if (queue.kind === 'fm' && !targetTrackId) {
            if (direction === 'next') folium.playback.next();
            else folium.playback.previous();
            return;
        }
        const loopMode = folium.playback.getLoopMode();
        const target = findAdjacentSpotifyItem(queue.items, queue.currentIndex, direction, loopMode, targetTrackId);
        if (target) {
            await folium.playback.playQueueItem(target.index, target.song.ref ?? undefined);
            return;
        }
        if (targetTrackId) {
            await playSpotifyTrack(targetTrackId, 0);
        }
    };

    const playSpotifyTrack = async (trackId: string, positionMs: number, paused = false) => {
        if (!TRACK_ID.test(trackId)) return;
        const results = await folium.omni.resolveSongs([{ source: 'spotify', id: trackId }]);
        if (results.length === 0 || results[0].status !== 'found') return;
        const targetSec = positionMs > 0 ? positionMs / 1000 : 0;
        pendingSeek = !paused && targetSec > 0
            ? { trackId, positionSec: targetSec, expiresAt: Date.now() + 5000 }
            : null;
        const started = await folium.playback.playSong(results[0].song);
        if (!started) {
            pendingSeek = null;
            return;
        }
        hasActivatedThisSession = true;
        if (paused) {
            folium.playback.pause();
            if (targetSec > 0) folium.playback.seek(targetSec);
            return;
        }
        if (targetSec > 0 && pendingSeek && pendingSeek.trackId === trackId) {
            const state = folium.playback.getState();
            if (state.state === 'playing' && isSpotifySong(state.song) && state.song.id === trackId) {
                pendingSeek = null;
                folium.playback.seek(targetSec);
            }
        }
    };

    const enqueueSpotifyTrack = async (trackId: string) => {
        if (!TRACK_ID.test(trackId)) return;
        const results = await folium.omni.resolveSongs([{ source: 'spotify', id: trackId }]);
        if (results.length === 0 || results[0].status !== 'found') return;
        folium.playback.enqueue(results[0].song);
    };

    const transferToFolia = async (trackId: string | undefined, positionMs: number, paused: boolean) => {
        suppressNextPauseReport = false;
        const state = folium.playback.getState();
        const sameTrack = Boolean(trackId && isSpotifySong(state.song) && state.song.id === trackId);
        if (trackId && !sameTrack) {
            await playSpotifyTrack(trackId, positionMs, paused);
            schedulePush();
            return;
        }
        if (isSpotifySong(state.song)) {
            hasActivatedThisSession = true;
            if (paused) folium.playback.pause();
            else folium.playback.play();
        }
        if (sameTrack && positionMs > 0) {
            folium.playback.seek(positionMs / 1000);
        }
        schedulePush();
    };

    const handleCommand = async (raw: unknown) => {
        if (disposed || !enabled || isSoloist() || !isCommand(raw)) return;
        try {
            switch (raw.type) {
                case 'pause':
                    folium.playback.pause();
                    break;
                case 'resume':
                    hasActivatedThisSession = true;
                    folium.playback.play();
                    break;
                case 'seek':
                    folium.playback.seek(Math.max(0, raw.positionMs) / 1000);
                    break;
                case 'volume':
                    folium.playback.setMuted(false);
                    folium.playback.setVolume(raw.volume);
                    break;
                case 'repeat':
                    folium.playback.setLoopMode(raw.mode);
                    break;
                case 'shuffle':
                    shuffling = raw.enabled;
                    if (raw.enabled) folium.playback.shuffleQueue();
                    break;
                case 'options':
                    if (typeof raw.shuffling === 'boolean') {
                        const turnedOn = raw.shuffling && !shuffling;
                        shuffling = raw.shuffling;
                        if (turnedOn) folium.playback.shuffleQueue();
                    }
                    if (raw.repeat) {
                        folium.playback.setLoopMode(raw.repeat);
                    }
                    break;
                case 'next':
                    await skipSpotify('next', raw.trackId);
                    break;
                case 'previous':
                    await skipSpotify('previous', raw.trackId);
                    break;
                case 'play':
                    await playSpotifyTrack(raw.trackId, raw.positionMs);
                    break;
                case 'enqueue':
                    await enqueueSpotifyTrack(raw.trackId);
                    break;
                case 'playContext': {
                    const trackId = await resolveContextTrack(raw.contextKind, raw.contextId, raw.trackIndex);
                    if (trackId) await playSpotifyTrack(trackId, raw.positionMs);
                    break;
                }
                case 'playPlaylistUid': {
                    const trackId = await resolvePlaylistUid(raw.playlistId, raw.trackUid);
                    if (trackId) await playSpotifyTrack(trackId, raw.positionMs);
                    break;
                }
                case 'transfer':
                    await transferToFolia(raw.trackId, raw.positionMs ?? 0, raw.paused === true);
                    return;
                case 'cede':
                    suppressNextPauseReport = true;
                    pendingSeek = null;
                    folium.playback.pause();
                    return;
                default:
                    return;
            }
            schedulePush();
        } catch (error) {
            console.warn('[Spotify] Connect command execution failed', error);
        }
    };

    const disposers: FoliumDisposer[] = [
        folium.events.on('playback.songChanged', () => {
            suppressNextPauseReport = false;
            schedulePush();
        }),
        folium.events.on('playback.stateChanged', ({ state }) => {
            if (state === 'paused' && suppressNextPauseReport) {
                suppressNextPauseReport = false;
                return;
            }
            if (state === 'playing') {
                const current = folium.playback.getState().song;
                if (isSpotifySong(current)) hasActivatedThisSession = true;
                if (pendingSeek) {
                    const target = pendingSeek;
                    pendingSeek = null;
                    if (Date.now() <= target.expiresAt && isSpotifySong(current) && current.id === target.trackId) {
                        folium.playback.seek(target.positionSec);
                    }
                }
            }
            schedulePush();
        }),
        folium.events.on('playback.seeked', schedulePush),
        folium.events.on('playback.volumeChanged', schedulePush),
        folium.events.on('playback.loopModeChanged', schedulePush),
        folium.events.on('playback.queueChanged', schedulePush),
        folium.events.on('account.changed', account => {
            if (account.providerId === 'spotify' && account.status === 'signed-in') schedulePush();
        }),
        folium.rpc.on('connect.command', payload => {
            void handleCommand(payload);
        }),
        settingsSection.settings.onChange(() => {
            const next = readEnabled();
            if (next !== enabled) syncEnabled(next);
        }),
        () => settingsSection.unregister(),
    ];

    syncEnabled(enabled);

    return () => {
        disposed = true;
        clearTimer();
        for (const dispose of disposers) dispose();
    };
}
