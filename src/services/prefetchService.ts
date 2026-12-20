/**
 * Song Prefetch Service
 * 
 * Prefetches nearby songs in the queue to enable smooth transitions.
 * Handles URL expiration (1200s TTL) and re-prefetches on queue changes.
 */

import { ReplayGainInfo, SongResult, LyricData, OnlineLyricsState, type LyricProviderSource } from '../types';
import { readCachedPlaybackLyrics } from './onlineMusic/cachedPlaybackLyrics';
import { isPureMusicLyricText } from '../utils/lyrics/pureMusic';
import { autoMatchBestLyric, hasOwnLyricAnswer } from '../utils/lyrics/autoMatchBestLyric';
import { getPlatformLyricSource } from '../utils/lyrics/lyricSources';
import { settlesOnOwnWordTiming } from '../utils/lyrics/ownWordTiming';
import { loadOnlineLyricsState, markOnlineLyricsPureMusic, resolveOnlineLyrics, saveOnlineLyricsState } from '../utils/onlineLyricsState';
import type { AudioQualityPreference, MediaId } from '../types/onlineMusic';
import { getPlaybackSongKey, getPlaybackSourceRef, resolveNavidromePlaybackCarrier } from '../utils/appPlaybackGuards';
import { nextTransitionSong, queueIndexOf } from '../utils/playbackNeighbors';
import { omni } from './onlineMusic/omni';
import { itemTraits, soundsInHost } from './onlineMusic/itemTraits';
import { getSongResourceCacheKey } from './onlineMusic/resourceKeys';
import { hasCachedSongAudio } from './onlineMusic/resourceCache';
import { toPlayableAudioUrl, toSafePlaybackUrl } from '../utils/appPlaybackHelpers';
import { getProviderSongMetadata } from './onlineMusic/songMetadata';
import { ensureTrackProfile, getTrackAnalysisScope, setAnalysisScope } from './automix/profileService';
import { loadBalanceRecord } from './volumeBalance/balanceRecords';
import { getNavidromeConfig, navidromeApi } from './navidromeService';
import { onPlaybackRepresentationRegistered } from './playbackRecovery/representationRegistry';
import { modeNeedsBeatGrid } from './automix/transitionStrategy';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { useAutomixSettingsStore } from '../stores/useAutomixSettingsStore';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import { onlineFailureOf } from './onlineMusic/failure/onlineFailureCase';
import { noteOnlineRequestCooldown, onlineRequestCooldown } from './onlineMusic/failure/onlineRequestCooldown';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { getExternalSong, isExternalPlaybackReadyForPrefetch, subscribeExternalPlayback } from './onlineMusic/externalPlayback';
import { clearLyricPrematches, requestNavidromeLyricPrematch, retainLyricPrematches } from './lyricPrematch';

// Prefetch configuration
//
// Two ahead and one behind - the ordinary playback window, restored. This governs only the LIGHT
// resources: a resolved URL, a lyric set and a cover URL, so a normal next/previous keypress lands on
// something already fetched rather than a fresh network round-trip.
//
// The heavy automix work - the full decode and the beat-model pass - does NOT scale with this window.
// It is capped separately to the current track plus the immediate next by `setAnalysisScope` below
// (and gated off entirely when blending is disabled, in `analyseForAutomix`). So widening the playback
// window back out costs a URL and some lyrics per extra track, not a decode - the memory the old
// one-ahead value was protecting was already protected a layer down.
const PREFETCH_COUNT_NEXT = 2;  // The next two songs' light resources (URL + lyrics + cover)
const PREFETCH_COUNT_PREV = 1;  // One behind, so "previous" is instant rather than a refetch
const URL_TTL_MS = 1200 * 1000; // 1200 seconds = 20 minutes
const MAX_PREFETCH_CACHE_SIZE = 200; // Evict least recently used entries beyond this limit

/**
 * Hands a track to the automix analyser with whatever URL this file resolved for it.
 *
 * 'CACHED_IN_DB' is this file's sentinel for "the bytes are in the media cache rather than at a
 * URL", and the analyser finds those on its own - so it gets a null instead of a string it would
 * try to fetch. Never awaited: a slow decode must not hold up the song after this one.
 */
const analyseForAutomix = (song: SongResult, audioUrl: string | null | undefined, preparedScope?: symbol | null) => {
  const settingsAudioSettings = useAudioSettingsStore.getState();
  const settingsAutomixSettings = useAutomixSettingsStore.getState();
  const settingsLyricSettings = useLyricSettingsStore.getState();
    // Nothing reads a profile while blending is switched off, and this is not a cheap thing to
    // produce for nobody: the whole file is read, decoded, and put through the beat model in the
    // inference process - per prefetched track, and a prefetch pass covers three of them. Blending
    // is off by default, so without this gate every listener paid for a feature they never enabled.
    //
    // Off is the only state where the profile itself is never wanted, so that is what gates the
    // call. The mode does not: the crossfade planner reads the profile's SILENCE EDGES - `leadIn`
    // and `leadOut` - so a master with eight seconds of padding does not spend the whole fade
    // blending into nothing. Gating the analysis on `transitionMode` would take the silence trim
    // away from crossfade.
    //
    // The BEAT MODEL is a different question, and it is not this file's to answer. Which modes read
    // a grid is a property of the planners, so it is asked of them - `modeNeedsBeatGrid` - rather
    // than restated here. It was restated here once: crossfade ran the model on every prefetched
    // track and threw the answer away, because a comment in this file said crossfade did "beat
    // alignment" and nothing next to the planner could contradict it.
    //
    // The volume balance (ReplayGain 'auto') reads the profile's loudness too, so it asks for one with
    // blending off - without the beat model, which only a blend reads.
    const balancing = usePlaybackStore.getState().replayGainMode === 'auto';
    // The balance's own record is read straight from the cache, not behind the analysis queue.
    if (balancing) void loadBalanceRecord(song);
    if (!settingsAutomixSettings.automixEnabled && !balancing) return;
    void ensureTrackProfile({
        song,
        audioUrl: audioUrl === 'CACHED_IN_DB' ? null : audioUrl ?? null,
        enableMediaCache: settingsAudioSettings.enableMediaCache,
        wantGrid: settingsAutomixSettings.automixEnabled && modeNeedsBeatGrid(settingsAutomixSettings.transitionMode),
    }, preparedScope);
};

/**
 * Where the analyser may read a library song from: a Navidrome song's stream, built from the
 * configuration of now as playback builds it (songAudioSource.ts) - not the address stored on the
 * queued song, which a restored queue may carry from a server since moved. A local file has no URL
 * to give - the analyser reads it off its own handle (analysis/trackAudio.ts).
 */
const libraryAudioUrl = (song: SongResult): string | null => {
    const carrier = resolveNavidromePlaybackCarrier(song);
    const config = carrier ? getNavidromeConfig() : null;
    if (!carrier || !config) return null;
    try {
        return navidromeApi.getStreamUrl(config, carrier.navidromeData.id);
    } catch {
        // A server address that is not a URL: playback says so; the prefetch of the songs around is not stopped for it.
        return null;
    }
};

/**
 * The tracks the analysis scope was last set to - the current one and the one after it - kept to answer
 * a transcode registering for one of them (below).
 */
let analysisScopeSongs: readonly SongResult[] = [];

// Analysis follows live playback even if no metadata prefetch can start for the new queue.
const syncAnalysisScope = ({ waitForQueueWrite = false } = {}) => {
    const { activePlaybackContext, currentSong, playQueue, isFmMode } = usePlaybackStore.getState();
    const current = activePlaybackContext === 'main' ? currentSong : null;
    const songs: SongResult[] = [];
    if (current) {
        songs.push(current);
        const next = nextTransitionSong(playQueue, current, useAudioSettingsStore.getState().loopMode, isFmMode);
        if (next) songs.push(next);
    }
    analysisScopeSongs = songs;
    if (waitForQueueWrite) setAnalysisScope(songs, { waitForQueueWrite });
    else setAnalysisScope(songs);
};

// A transcode registering for a track in scope moves its analysis to the transcode's key, and nothing
// asks about that key on its own: the request made at the track change went out under the original's
// key and read the file the browser could not play, and the next prefetch pass comes with a queue
// edit, a shuffle or the next track change - usually the last, by when this track has left the scope.
// So it is asked here - a read of the transcode, which is on this machine, or of the profile an
// earlier session stored under its key. Matched on the source revision as well as the song, as the
// registry matches it, and compared here rather than looked up: a lookup that misses the revision
// drops the registration (representationRegistry.ts).
onPlaybackRepresentationRegistered(representation => {
    const song = analysisScopeSongs.find(candidate => (
        getPlaybackSongKey(candidate) === representation.songKey
        && candidate.playbackSourceRevision === representation.sourceRevision
    ));
    if (song) analyseForAutomix(song, libraryAudioUrl(song));
});

export interface PrefetchedSongData {
    songKey: string;
    songId: MediaId;
    audioUrl: string | null;
    audioUrlFetchedAt: number;
    audioUrlQuality: string | null; // Track which quality the URL was fetched for
    playbackOnlyAudio?: boolean;
    replayGain?: ReplayGainInfo;
    lyrics: LyricData | null;
    lyricRaw: {
        mainLrc: string | null;
        yrcLrc: string | null;
        transLrc: string | null;
        isPureMusic: boolean;
    } | null;
    lyricPreferenceSource: LyricProviderSource | null;
    coverUrl: string | null;
}

// In-memory prefetch cache (not persisted to IndexedDB to avoid stale URLs)
const prefetchCache = new Map<string, PrefetchedSongData>();
const pendingAudio = new Map<string, {
    scope: symbol | null;
    consumers: Set<AbortSignal | undefined>;
    work: Promise<void>;
}>();

const getPrefetchSongKey = (song: SongResult): string => getSongResourceCacheKey('audio', song);

syncAnalysisScope();
usePlaybackStore.subscribe((state, previous) => {
    if (state.playQueue !== previous.playQueue || state.activePlaybackContext !== previous.activePlaybackContext) {
        syncAnalysisScope();
    } else if (state.currentSong !== previous.currentSong) {
        syncAnalysisScope({ waitForQueueWrite: true });
    }
    if (previous.activePlaybackContext === 'stage' && state.activePlaybackContext === 'main') {
        // Stage restores the main song and queue after changing context.
        queueMicrotask(requestRestoredProfiles);
    }
    // An FM attempt can set its flag before playback actually lands. The current song and queue
    // writes (or the prefetch of the landed song) pick up the new mode once it is in use.
    // Switched on mid-song: the playing and the next track are measured now, not from the next song change.
    if (state.replayGainMode !== 'auto' || previous.replayGainMode === 'auto') return;
    const { audioQuality } = useAudioSettingsStore.getState();
    analysisScopeSongs.forEach(song => analysePrefetchedTrack(song, audioQuality));
});

// 预取到歌词时通知（字体笔画的预备服务据此给后两首歌补算字）：预取是异步的，没有这一步就得靠轮询队列碰运气。
const prefetchedLyricsListeners = new Set<() => void>();
export const subscribePrefetchedLyrics = (listener: () => void): (() => void) => {
    prefetchedLyricsListeners.add(listener);
    return () => { prefetchedLyricsListeners.delete(listener); };
};

const touchPrefetchCacheEntry = (songKey: string, data: PrefetchedSongData): PrefetchedSongData => {
    prefetchCache.delete(songKey);
    prefetchCache.set(songKey, data);
    if (prefetchCache.size > MAX_PREFETCH_CACHE_SIZE) {
        const oldest = prefetchCache.keys().next().value;
        if (oldest !== undefined) prefetchCache.delete(oldest);
    }
    return data;
};

// Track current prefetch operation to cancel on queue change
let currentPrefetchAbortController: AbortController | null = null;

// A restored or buffering external player gets the page's network capacity before nearby metadata.
const waitForExternalPrefetch = (song: SongResult, signal: AbortSignal): Promise<boolean> => {
    if (signal.aborted) return Promise.resolve(false);
    if (isExternalPlaybackReadyForPrefetch(song)) return Promise.resolve(true);
    return new Promise(resolve => {
        const finish = (ready: boolean) => {
            unsubscribe();
            signal.removeEventListener('abort', abort);
            resolve(ready);
        };
        const abort = () => finish(false);
        const unsubscribe = subscribeExternalPlayback(() => {
            if (isExternalPlaybackReadyForPrefetch(song)) finish(true);
            else if (!getExternalSong() || getPlaybackSongKey(getExternalSong()!) !== getPlaybackSongKey(song)) finish(false);
        });
        signal.addEventListener('abort', abort, { once: true });
    });
};
/**
 * Check if a prefetched URL is still valid (not expired)
 */
export const isUrlValid = (fetchedAt: number): boolean => {
    return Date.now() - fetchedAt < URL_TTL_MS;
};

/**
 * Get prefetched data for a song
 * @param songId - The song ID to get prefetched data for
 * @param requiredQuality - The audio quality to validate against (optional)
 */
export const getPrefetchedData = (song: SongResult, requiredQuality?: AudioQualityPreference): PrefetchedSongData | null => {
    // A song of a source switched to "used only for matching" or off does not play (Folium 2.0 plan §5.3): what
    // was fetched for it before is not handed out, so no deck warms with it or plays it.
    const sourceRef = getPlaybackSourceRef(song);
    if (sourceRef.kind === 'online' && !omni.isSourceSwitchedOn(sourceRef.providerId)) return null;
    const songKey = getPrefetchSongKey(song);
    const songId = song.id;
    const cached = prefetchCache.get(songKey);
    if (!cached) return null;

    if (cached.audioUrl && cached.audioUrl !== 'CACHED_IN_DB') {
        cached.audioUrl = toSafePlaybackUrl(cached.audioUrl) ?? null;
    }

    // 'CACHED_IN_DB' is not a URL. It says the bytes are already in the media cache, so it has no
    // expiry to run out and no quality to match against - `audioUrlQuality` stays null for one.
    // Both checks below fired on it anyway (null never equals the required quality), and each one
    // ANSWERED by nulling the sentinel. So the first read of a media-cached track threw away the
    // fact that it was cached, and the next prefetch pass rediscovered it from scratch - which is
    // the "Starting prefetch for X" / "Audio already cached for X" pair repeating for the same
    // song every time the queue moves.
    const hasUrl = Boolean(cached.audioUrl) && cached.audioUrl !== 'CACHED_IN_DB';

    // Check if URL is expired
    if (hasUrl && !isUrlValid(cached.audioUrlFetchedAt)) {
        console.log(`[Prefetch] URL expired for song ${songId}, will refetch`);
        cached.audioUrl = null;
        cached.audioUrlQuality = null;
        cached.replayGain = undefined;
    }

    // Check if quality matches (if requiredQuality is specified)
    if (hasUrl && requiredQuality && cached.audioUrlQuality !== requiredQuality) {
        console.log(`[Prefetch] Quality mismatch for song ${songId}: cached=${cached.audioUrlQuality}, required=${requiredQuality}`);
        // Don't use cached URL, but keep other data (lyrics, cover)
        cached.audioUrl = null;
        cached.audioUrlQuality = null;
        cached.replayGain = undefined;
    }

    return touchPrefetchCacheEntry(songKey, cached);
};

/** 预取到的音源：'CACHED_IN_DB' 表示媒体缓存里已有这首歌，否则是 provider 给的地址与它附带的 ReplayGain。 */
export interface PrefetchedAudioUrl {
    audioUrl: string;
    replayGain?: ReplayGainInfo;
}

/**
 * 预取一首歌的音源地址；拿不到时返回 null，调用方什么都不写。
 *
 * 平台要求稍后再试的冷却期内不请求（failure/onlineRequestCooldown.ts）；请求失败只在平台要求等时登记冷却，
 * 从不回写预取条目、可用性或缓存。提供 signal 时在每个 await 后检查，丢弃被新队列取代的预取结果。
 */
export const resolvePrefetchAudioUrl = async (
    song: SongResult,
    audioQuality: AudioQualityPreference,
    signal?: Pick<AbortSignal, 'aborted'>,
): Promise<PrefetchedAudioUrl | null> => {
    const sourceRef = getPlaybackSourceRef(song);
    const providerId = sourceRef.kind === 'online' ? sourceRef.providerId : undefined;
    // The provider's own player fetches what it plays; there is no URL for this app to prefetch.
    if (!soundsInHost(song)) return null;
    try {
        // A copy fetched at another level than the one asked for does not count: playback will
        // pass it over, so the song gets a URL here like one with no copy.
        const audioExists = await hasCachedSongAudio(song, providerId ? omni.resolveAudioQuality(providerId, audioQuality) : undefined);
        if (signal?.aborted) return null;
        if (audioExists) {
            console.log(`[Prefetch] Audio already cached for: ${song.name}`);
            return { audioUrl: 'CACHED_IN_DB' };
        }

        const cooldown = providerId ? onlineRequestCooldown(providerId, 'prefetch') : null;
        if (cooldown) {
            console.log(`[Prefetch] Skipping audio URL for ${song.name}: ${providerId} is cooling down (${Math.ceil(cooldown.remainingMs / 1000)}s left)`);
            return null;
        }

        const audioSource = await omni.getAudioSource(song, audioQuality);
        if (signal?.aborted) return null;
        const url = toPlayableAudioUrl(audioSource?.url);
        if (!url) return null;
        console.log(`[Prefetch] Got audio URL for: ${song.name} (quality: ${audioQuality})`);
        return { audioUrl: url, replayGain: audioSource?.replayGain };
    } catch (e) {
        console.warn(`[Prefetch] Failed to get audio URL for ${song.name}:`, e);
        // 只有平台要求稍后再试、或它的服务出了错才登记冷却；别的失败在这里什么都不留。
        noteOnlineRequestCooldown(onlineFailureOf({ operation: 'audio', providerId }, { error: e }));
        return null;
    }
};

const needsTrackProfile = () => useAutomixSettingsStore.getState().automixEnabled
    || usePlaybackStore.getState().replayGainMode === 'auto';

const scopedAudioUrl = (entry: PrefetchedSongData | null, quality: AudioQualityPreference, scope: symbol | null) => {
    if (!entry || (entry.playbackOnlyAudio && scope !== null && needsTrackProfile())) return null;
    return entry.audioUrl === 'CACHED_IN_DB' || entry.audioUrlQuality === quality ? entry.audioUrl : null;
};

// Ordinary prefetch and repeat-all share an audio lookup for the same quality and scope. An
// ordinary pass can be replaced while the repeat-all caller still needs the answer.
const prefetchOnlineAudio = async (
    song: SongResult,
    audioQuality: AudioQualityPreference,
    cached: PrefetchedSongData | null,
    signal?: AbortSignal,
): Promise<void> => {
    const qualityIsCurrent = () => useAudioSettingsStore.getState().audioQuality === audioQuality;
    if (!qualityIsCurrent()) return;
    const scope = getTrackAnalysisScope(song);
    const cachedUrl = scopedAudioUrl(cached, audioQuality, scope);
    if (cachedUrl && cachedUrl !== 'CACHED_IN_DB') {
        analyseForAutomix(song, cachedUrl, scope);
        return;
    }
    const key = `${getPrefetchSongKey(song)}:${audioQuality}`;
    const pending = pendingAudio.get(key);
    if (pending?.scope === scope) {
        pending.consumers.add(signal);
        return pending.work;
    }

    const consumers = new Set([signal]);
    const isCurrent = (): boolean => {
        if (!qualityIsCurrent()) return false;
        if (pendingAudio.get(key)?.work !== work) return false;
        const currentScope = getTrackAnalysisScope(song);
        if (currentScope === scope) return [...consumers].some(consumer => !consumer?.aborted);
        // An ordinary window may still need audio for playback after analysis drops the track.
        return (currentScope === null || !needsTrackProfile()) && [...consumers].some(consumer => consumer && !consumer.aborted);
    };
    // A cache marker is only a hint: the media copy can already have been evicted.
    const work = resolvePrefetchAudioUrl(song, audioQuality, {
        get aborted() { return !isCurrent(); },
    }).then(audio => {
        if (!isCurrent()) return;

        // Playback can have resolved a usable address while this lookup waited.
        const currentUrl = scopedAudioUrl(getPrefetchedData(song), audioQuality, scope);
        if (currentUrl && currentUrl !== 'CACHED_IN_DB') {
            analyseForAutomix(song, currentUrl, scope);
            return;
        }
        if (audio) {
            const quality = audio.audioUrl === 'CACHED_IN_DB' ? null : audioQuality;
            const playbackOnly = getTrackAnalysisScope(song) !== scope;
            updatePrefetchedAudioUrl(song, audio.audioUrl, quality, audio.replayGain, playbackOnly);
        }
        analyseForAutomix(song, audio?.audioUrl, scope);
    }).finally(() => {
        if (pendingAudio.get(key)?.work === work) pendingAudio.delete(key);
    });
    pendingAudio.set(key, { scope, consumers, work });
    return work;
};

const requestTrackProfile = (song: SongResult, audioQuality: AudioQualityPreference): void => {
    const { kind } = getPlaybackSourceRef(song);
    if (kind === 'local' || kind === 'navidrome') {
        analyseForAutomix(song, libraryAudioUrl(song));
        return;
    }
    if (kind === 'online' && omni.canPlaySong(song)) {
        void prefetchOnlineAudio(song, audioQuality, getPrefetchedData(song));
    }
};

const analysePrefetchedTrack = (song: SongResult, audioQuality: AudioQualityPreference) => {
    const cached = prefetchCache.get(getPrefetchSongKey(song));
    if (cached?.playbackOnlyAudio && needsTrackProfile()) {
        requestTrackProfile(song, audioQuality);
        return;
    }
    analyseForAutomix(song, cached?.audioUrl ?? libraryAudioUrl(song));
};

const requestRestoredProfiles = () => {
    if (usePlaybackStore.getState().activePlaybackContext !== 'main' || !needsTrackProfile()) return;
    syncAnalysisScope();
    const { audioQuality } = useAudioSettingsStore.getState();
    analysisScopeSongs.forEach(song => requestTrackProfile(song, audioQuality));
};

useAudioSettingsStore.subscribe((state, previous) => {
    if (state.loopMode === previous.loopMode) return;
    const oldNext = analysisScopeSongs.at(1);
    syncAnalysisScope();
    const next = analysisScopeSongs.at(1);
    if (!next || (oldNext && getPlaybackSongKey(oldNext) === getPlaybackSongKey(next))) return;
    if (!needsTrackProfile()) return;
    // A loop change does not run the metadata prefetch that would normally request this profile.
    requestTrackProfile(next, state.audioQuality);
});

/** Whether `song` is the one the player shows now: nothing ahead of time is done for it. */
const isPlayingNow = (song: SongResult): boolean => {
    const playing = usePlaybackStore.getState().currentSong;
    return playing !== null && getPlaybackSongKey(playing) === getPlaybackSongKey(song);
};

/**
 * The next song's lyrics, matched ahead of time by the rules its play follows (local: localLyricsMatch.ts; Navidrome:
 * its playback's own rules) and kept in memory until it plays (lyricPrematch.ts). Never for the song playing: that one
 * is matched by its play. A local song whose title, artists or album the metadata fill still has to fill (put at the
 * front by this same pass, or waiting already) is left to its play: the match would be made on the old ones. One
 * missing only its cover is matched now. `fillPlaced` is the putting at the front, waited for so the fill's answer
 * counts.
 */
const prematchLibraryLyrics = (song: SongResult, fillPlaced: Promise<void>): void => {
    if (isPlayingNow(song)) return;
    const sourceRef = getPlaybackSourceRef(song);
    if (sourceRef.kind === 'navidrome') {
        requestNavidromeLyricPrematch(song);
        return;
    }
    if (sourceRef.kind !== 'local') return;
    void (async () => {
        await fillPlaced;
        const { mayLocalMetadataFillChangeLyricMatch } = await import('./localMetadataFill');
        if (await mayLocalMetadataFillChangeLyricMatch(sourceRef.mediaId)) return;
        // Asked again after the waits: the listener may have moved on to it meanwhile.
        if (isPlayingNow(song)) return;
        const { prematchLocalSongLyrics } = await import('./localLyricsMatch');
        await prematchLocalSongLyrics(sourceRef.mediaId);
    })().catch((error: unknown) => console.warn('[Prefetch] Lyric prematch failed to start:', error));
};

/**
 * The local songs among the next ones go to the front of the background metadata fill, the next first, so their gaps
 * are filled before they play (localMetadataFill.ts decides which still need it). Never the song playing, asked again
 * once the fill has read the records: a fill changes what is shown of a song. The song now playing, if it was put
 * there while it was next and still waits, goes back behind the others: it is no longer ahead of anything; so do the
 * songs put there before that are no longer among the next ones. Resolves once the songs are placed (never rejects).
 */
const prioritizeNextLocalMetadata = async (
    currentSong: SongResult,
    nextSongs: readonly SongResult[],
    signal: AbortSignal,
): Promise<void> => {
    const currentKey = getPlaybackSongKey(currentSong);
    const currentRef = getPlaybackSourceRef(currentSong);
    const songIds = nextSongs.flatMap((song) => {
        const sourceRef = getPlaybackSourceRef(song);
        return sourceRef.kind === 'local' && getPlaybackSongKey(song) !== currentKey ? [sourceRef.mediaId] : [];
    });
    // No local song playing or next: the fill is not loaded for it (songs put at its front before stay there, and
    // only come up earlier than the others).
    if (songIds.length === 0 && currentRef.kind !== 'local') return;
    const isPlaying = (songId: string) => {
        const playing = usePlaybackStore.getState().currentSong;
        const playingRef = playing ? getPlaybackSourceRef(playing) : null;
        return currentKey === `local:${songId}`
            || (playingRef?.kind === 'local' && playingRef.mediaId === songId);
    };
    try {
        const fill = await import('./localMetadataFill');
        if (currentRef.kind === 'local') fill.unprioritizeLocalMetadataFill([currentRef.mediaId]);
        // A newer pass (signal aborted) places its own list: this one is dropped, even once the records are read.
        await fill.prioritizeLocalMetadataFill(songIds, { isPlaying, signal });
    } catch (error: unknown) {
        console.warn('[Prefetch] Putting the next songs first in the metadata fill failed:', error);
    }
};

/**
 * Prefetch a single song's resources
 */
const prefetchSong = async (
    song: SongResult,
    audioQuality: AudioQualityPreference,
    signal: AbortSignal,
    userId?: MediaId | null,
    options: { prematchLyrics?: boolean; fillPlaced?: Promise<void> } = {},
): Promise<void> => {
    const wasAborted = () => signal.aborted;
    if (wasAborted()) return;

    const sourceRef = getPlaybackSourceRef(song);
    if (sourceRef.kind === 'local' || sourceRef.kind === 'navidrome') {
        // Nothing light to fetch for a library song - its cover comes with the record - but
        // the automix analysis is owed to it like to any track. Skipping it here left every library
        // transition with no profile at either end, so each one came out a plain fade.
        analyseForAutomix(song, libraryAudioUrl(song));
        if (options.prematchLyrics) prematchLibraryLyrics(song, options.fillPlaced ?? Promise.resolve());
        return;
    }
    if (sourceRef.kind !== 'online') {
        console.log(`[Prefetch] Skipping non-online song: ${song.name}`);
        return;
    }
    if (!omni.canPlaySong(song)) {
        console.log(`[Prefetch] Skipping unavailable provider for song: ${song.name}`);
        return;
    }

    const songId = song.id;
    const songKey = getPrefetchSongKey(song);

    const existing = getPrefetchedData(song);
  const currentSettingsLyricSettings = useLyricSettingsStore.getState();
    const lyricPreferenceMatches = !currentSettingsLyricSettings.autoUseBestLyric
        || existing?.lyricPreferenceSource === currentSettingsLyricSettings.preferredAlternativeLyricSource;
    await prefetchOnlineAudio(song, audioQuality, existing, signal);
    if (wasAborted()) return;

    if (existing?.audioUrl && lyricPreferenceMatches && (existing.lyrics || existing.lyricRaw?.isPureMusic)) {
        console.log(`[Prefetch] Already cached: ${song.name}`);
        return;
    }

    console.log(`[Prefetch] Starting prefetch for: ${song.name} (quality: ${audioQuality})`);

    const data = {
        lyrics: existing?.lyrics || null,
        lyricRaw: existing?.lyricRaw || null,
        lyricPreferenceSource: existing?.lyricPreferenceSource || null,
        coverUrl: existing?.coverUrl || null,
    };

    // Prefetch lyrics (if not cached), for an item that has any (itemTraits, plan §4.4)
    if (!data.lyrics && itemTraits(song).lyrics !== 'none') {
        try {
            // Check IndexedDB cache first
            const cachedLyrics = await readCachedPlaybackLyrics(song);
            if (cachedLyrics) {
                console.log(`[Prefetch] Lyrics in IndexedDB for: ${song.name}`);
                data.lyrics = cachedLyrics;
                // The same stamp the fetched path leaves below. Without it a track whose lyrics came
                // from the cache can never satisfy the "already cached" test at the top of this
                // function, so every prefetch pass re-enters the whole thing for it.
                data.lyricPreferenceSource = currentSettingsLyricSettings.autoUseBestLyric
                    ? currentSettingsLyricSettings.preferredAlternativeLyricSource
                    : null;
            } else if (!signal.aborted) {
                const lyricResult = await omni.getLyrics(song, { userId });
                const processed = {
                    mainLrc: lyricResult.mainText ?? null,
                    yrcLrc: lyricResult.wordByWordText ?? null,
                    transLrc: lyricResult.translationText ?? null,
                    isPureMusic: lyricResult.isPureMusic,
                    lyrics: lyricResult.lyrics,
                    chorusRanges: lyricResult.chorusRanges || [],
                };
                data.lyricRaw = {
                    mainLrc: processed.mainLrc,
                    yrcLrc: processed.yrcLrc,
                    transLrc: processed.transLrc,
                    isPureMusic: processed.isPureMusic
                };

                let parsedLyrics = processed.lyrics;
                let finalLyrics = parsedLyrics;

                const onlineLyricsState = await loadOnlineLyricsState(song);
                const resolvedLyrics = resolveOnlineLyrics(onlineLyricsState, parsedLyrics);

  const settingsAudioSettings = useAudioSettingsStore.getState();
  const settingsAutomixSettings = useAutomixSettingsStore.getState();
  const settingsLyricSettings = useLyricSettingsStore.getState();
                const autoUseBest = settingsLyricSettings.autoUseBestLyric;
                const preferredSource = settingsLyricSettings.preferredAlternativeLyricSource;
                // A provider's own word-level timing is not searched for another source while it
                // is also the preferred one (the matcher enforces this too; skipping the search
                // here also avoids the requests). Any other preferred source is still asked.
                const keepsOwnWordTiming = settlesOnOwnWordTiming({
                    ownSource: getPlatformLyricSource(sourceRef.providerId)?.id,
                    prefersOwn: omni.prefersOwnWordByWordLyrics(song),
                    lyrics: parsedLyrics,
                    keepOwn: settingsLyricSettings.keepProviderWordTiming,
                }, preferredSource);
                const shouldAutoMatch = autoUseBest && itemTraits(song).lyrics === 'match' && !onlineLyricsState?.hasOnlineOverride && !keepsOwnWordTiming;

                if (shouldAutoMatch) {
                    try {
                        const metadata = getProviderSongMetadata(song);
                        const artistName = metadata.artists.map(a => a.name).join(', ');
                        const ownLyricSource = getPlatformLyricSource(sourceRef.providerId);
                        const bestMatch = await autoMatchBestLyric(song.name, artistName, metadata.durationMs, {
                            album: metadata.album?.name,
                            fallbackPriority: 'prefetch',
                            preferredSource: settingsLyricSettings.preferredAlternativeLyricSource,
                            keepOwnWordTiming: settingsLyricSettings.keepProviderWordTiming,
                            alternateArtist: () => omni.getAlternateArtistName(song),
                            searchAlias: () => omni.getLyricSearchAlias(song),
                            songHasLyrics: hasOwnLyricAnswer(resolvedLyrics, processed.isPureMusic),
                            ...(ownLyricSource
                                ? { providerCandidate: {
                                    providerId: ownLyricSource.id,
                                    song,
                                    lyricsResult: {
                                        lyrics: parsedLyrics,
                                        mainText: processed.mainLrc,
                                        wordByWordText: processed.yrcLrc,
                                        translationText: processed.transLrc,
                                        isPureMusic: processed.isPureMusic,
                                        chorusRanges: processed.chorusRanges,
                                    },
                                } }
                                : {})
                        });
                        if (bestMatch && 'lyrics' in bestMatch && bestMatch.source !== sourceRef.providerId) {
                            const overrideState: OnlineLyricsState = {
                                lyricsSource: 'online',
                                matchedSongId: bestMatch.id,
                                hasOnlineOverride: true,
                                onlineOverrideLyrics: bestMatch.lyrics,
                                matchedLyricsSource: bestMatch.source,
                                matchedLyricsProviderPlatform: bestMatch.matchedLyricsProviderPlatform,
                            };
                            await saveOnlineLyricsState(song, overrideState);
                            finalLyrics = bestMatch.lyrics;
                        } else if (bestMatch?.isPureMusic) {
                            // Same discriminator fix as in onlinePlayback: a MATCH object carries
                            // `isPureMusic: false`, so the old `'isPureMusic' in bestMatch` also
                            // caught a best match from the track's own provider and discarded it.
                            await saveOnlineLyricsState(song, markOnlineLyricsPureMusic(onlineLyricsState));
                            finalLyrics = null;
                            if (data.lyricRaw) data.lyricRaw.isPureMusic = true;
                        }
                    } catch (error) {
                        console.warn('[Prefetch] Failed to auto-match best lyric:', error);
                    }
                } else {
                    console.log(
                        `[Prefetch] Skipping autoMatchBestLyric for "${song.name}": ` +
                        `preferredSource=${preferredSource}, ` +
                        `autoUseBestLyric=${autoUseBest}`
                    );
                    if (resolvedLyrics) {
                        finalLyrics = resolvedLyrics;
                    }
                }

                data.lyrics = finalLyrics;
                data.lyricPreferenceSource = autoUseBest ? preferredSource : null;

                if (data.lyrics) {
                    console.log(`[Prefetch] Parsed and processed lyrics for: ${song.name}`);
                }
            }
        } catch (e) {
            console.warn(`[Prefetch] Failed to get lyrics for ${song.name}:`, e);
        }
    }

    // Prefetch cover URL (just store the URL, don't download)
    if (!data.coverUrl) {
        const coverUrl = getProviderSongMetadata(song).coverUrl;
        if (coverUrl) {
            data.coverUrl = coverUrl.startsWith('http:') ? coverUrl.replace('http:', 'https:') : coverUrl;
        }
    }

    if (wasAborted()) return;
    // A late lyric result merges with the live audio entry it no longer owns.
    const audio = prefetchCache.get(songKey);
    touchPrefetchCacheEntry(songKey, {
        songKey,
        songId,
        audioUrl: audio?.audioUrl ?? null,
        audioUrlFetchedAt: audio?.audioUrlFetchedAt ?? 0,
        audioUrlQuality: audio?.audioUrlQuality ?? null,
        playbackOnlyAudio: audio?.playbackOnlyAudio,
        replayGain: audio?.replayGain ?? song.replayGain,
        ...data,
    });
    if (data.lyrics) prefetchedLyricsListeners.forEach(listener => listener());
};

export const updatePrefetchedAudioUrl = (
    song: SongResult,
    audioUrl: string,
    audioQuality: string | null,
    replayGain?: ReplayGainInfo,
    playbackOnlyAudio = false,
): void => {
    const songKey = getPrefetchSongKey(song);
    const existing = prefetchCache.get(songKey);

    const nextData: PrefetchedSongData = {
        songKey,
        songId: song.id,
        audioUrl,
        audioUrlFetchedAt: Date.now(),
        audioUrlQuality: audioQuality,
        playbackOnlyAudio,
        replayGain: replayGain
            ? { ...song.replayGain, ...existing?.replayGain, ...replayGain }
            : existing?.replayGain ?? song.replayGain,
        lyrics: existing?.lyrics || null,
        lyricRaw: existing?.lyricRaw || null,
        lyricPreferenceSource: existing?.lyricPreferenceSource || null,
        coverUrl: existing?.coverUrl || null,
    };

    touchPrefetchCacheEntry(songKey, nextData);
};

/**
 * Prefetch nearby songs based on current song and queue
 */
export const prefetchNearbySongs = async (
    currentSong: SongResult,
    queue: SongResult[],
    audioQuality: AudioQualityPreference,
    userId?: MediaId | null
): Promise<void> => {
    if (currentPrefetchAbortController) {
        currentPrefetchAbortController.abort();
    }
    currentPrefetchAbortController = new AbortController();
    const signal = currentPrefetchAbortController.signal;
    if (omni.canPlayExternally(currentSong) && !(await waitForExternalPrefetch(currentSong, signal))) return;
    if (signal.aborted) return;

    const currentIndex = queueIndexOf(queue, currentSong);

    // A prefetch may have waited before getting here. Only live playback can set the analysis scope,
    // even when the metadata being prefetched still refers to an earlier queue.
    syncAnalysisScope();
    // The next half is the track automix would blend into, by the same function automix asks: in
    // repeat-all the last track's is the queue's first, and the last Personal FM track has none.
    const nextSong = nextTransitionSong(
        queue,
        currentSong,
        useAudioSettingsStore.getState().loopMode,
        usePlaybackStore.getState().isFmMode,
    );
    const lyricScopeSongs = nextSong ? [currentSong, nextSong] : [currentSong];
    // A lyric match made ahead of time is kept for the song playing (its play may not have taken it yet) and the next
    // one; a song skipped over or moved away has its match let go.
    retainLyricPrematches(lyricScopeSongs.map(getPlaybackSongKey));

    if (currentIndex === -1) {
        console.log('[Prefetch] Current song not in queue, skipping prefetch');
        return;
    }

    // Determine songs to prefetch.
    //
    // Forwards first, and the immediate next track before anything else. These run strictly one
    // after another, so whatever is first in this list is the only one guaranteed to be finished
    // soon - and the next track is the one every transition is planned against, while the previous
    // track only matters if the listener presses back. Fetching backwards first put a whole song's
    // URL resolve, lyric fetch and auto-match in front of the analysis a blend was waiting on, and
    // a track skipped through inside ten seconds reached its transition still unmeasured.
    const songsToPrefetch: SongResult[] = [];

    for (let i = 1; i <= PREFETCH_COUNT_NEXT; i++) {
        const idx = currentIndex + i;
        if (idx < queue.length) {
            songsToPrefetch.push(queue[idx]);
        }
    }
    const nextSongs = [...songsToPrefetch];

    for (let i = 1; i <= PREFETCH_COUNT_PREV; i++) {
        const idx = currentIndex - i;
        if (idx >= 0) {
            songsToPrefetch.push(queue[idx]);
        }
    }

    // The window above does not go round the queue, so on the last track in repeat-all the next
    // transition's other half (the queue's first track) is not in it. Being in the analysis scope
    // measures nothing by itself: a track is only analysed once it is prefetched. Compared by key:
    // a song queued twice is two objects, and its other entry may already be in the window.
    if (nextSong) {
        const nextSongKey = getPrefetchSongKey(nextSong);
        if (!songsToPrefetch.some(song => getPrefetchSongKey(song) === nextSongKey)) {
            songsToPrefetch.unshift(nextSong);
            nextSongs.unshift(nextSong);
        }
    }
    const fillPlaced = prioritizeNextLocalMetadata(currentSong, nextSongs.slice(0, PREFETCH_COUNT_NEXT), signal);
    // The next song's lyrics are matched as it comes up in the chain below (the first in it), not the others'.
    const lyricPrematchKey = nextSong && getPlaybackSongKey(nextSong) !== getPlaybackSongKey(currentSong)
        ? getPlaybackSongKey(nextSong)
        : null;

    console.log(`[Prefetch] Will prefetch ${songsToPrefetch.length} songs near index ${currentIndex}`);

    // The track playing right now is the other half of every transition it is about to be in, and
    // it is not in the prefetch set, so it would otherwise only ever be analysed on a second
    // listen. Its own prefetch entry usually still holds the URL it was resolved from.
    analysePrefetchedTrack(currentSong, audioQuality);

    const prefetchOptions = (song: SongResult) => ({ prematchLyrics: getPlaybackSongKey(song) === lyricPrematchKey, fillPlaced });

    // Prefetch using requestIdleCallback for non-blocking execution
    const prefetchWithIdle = (songs: SongResult[], index: number) => {
        if (signal.aborted || index >= songs.length) return;

        const song = songs[index];

        if ('requestIdleCallback' in window) {
            requestIdleCallback(
                async () => {
                    if (signal.aborted) return;
                    await prefetchSong(song, audioQuality, signal, userId, prefetchOptions(song));
                    prefetchWithIdle(songs, index + 1);
                },
                { timeout: 5000 }
            );
        } else {
            // Fallback for browsers without requestIdleCallback
            setTimeout(async () => {
                if (signal.aborted) return;
                await prefetchSong(song, audioQuality, signal, userId, prefetchOptions(song));
                prefetchWithIdle(songs, index + 1);
            }, 100);
        }
    };

    prefetchWithIdle(songsToPrefetch, 0);
};

/**
 * Clear prefetch cache for songs not in the current queue
 * Call this after queue shuffle to free memory
 */
export const cleanupPrefetchCache = (currentQueue: SongResult[]): void => {
    const queueIds = new Set(currentQueue.map((song) => getPrefetchSongKey(song)));

    for (const songKey of prefetchCache.keys()) {
        if (!queueIds.has(songKey)) {
            prefetchCache.delete(songKey);
        }
    }

    console.log(`[Prefetch] Cleanup complete, cache size: ${prefetchCache.size}`);
};

// Aborts provider-bound work and releases every in-memory prefetch entry.
export const clearPrefetchRuntime = (): void => {
    currentPrefetchAbortController?.abort();
    currentPrefetchAbortController = null;
    prefetchCache.clear();
    pendingAudio.clear();
    analysisScopeSongs = [];
    setAnalysisScope(analysisScopeSongs);
    clearLyricPrematches();
};

/**
 * 正在播放那首的预取窗口（前 PREFETCH_COUNT_PREV 首、它自己、后 PREFETCH_COUNT_NEXT 首）的身份串；
 * 当前歌不在队列里时是空串。队列被编辑（拖拽排序、下一首播放、移到末尾、移除）前后这个串变了，才需要重新预取。
 */
export const getPrefetchWindowKey = (currentSong: SongResult, queue: readonly SongResult[]): string => {
    const currentSongKey = getPrefetchSongKey(currentSong);
    const currentIndex = queue.findIndex(song => getPrefetchSongKey(song) === currentSongKey);
    if (currentIndex < 0) return '';
    return queue
        .slice(Math.max(0, currentIndex - PREFETCH_COUNT_PREV), currentIndex + PREFETCH_COUNT_NEXT + 1)
        .map(getPrefetchSongKey)
        .join('|');
};

/**
 * 队列被就地编辑（拖拽排序、下一首播放、移到末尾、移除、批量操作、Electron 舞台的 move / remove）之后要不要重新预取：
 * 正在播放那首前后的预取窗口变了才要。编辑后当前歌不在队列里（窗口键为空）时不要——prefetchNearbySongs 表达不了
 * 「当前歌不在队列里」：invalidateAndRefetch 会先按新队列清缓存（把当前歌自己的预取删掉）、中止进行中的邻近预取，
 * 然后因为找不到当前歌直接返回、不再重启。分析范围已随队列更新，这里仍保留旧窗口的轻量预取：
 * 下一次切歌（handleNextTrack 在当前歌不在队列里时回到队首）会照常按新队列预取。
 */
export const shouldRefreshPrefetchAfterQueueEdit = (
    currentSong: SongResult | null,
    previousQueue: readonly SongResult[],
    nextQueue: SongResult[],
): currentSong is SongResult => {
    if (!currentSong || nextQueue === previousQueue || nextQueue.length <= 1) return false;
    const nextWindowKey = getPrefetchWindowKey(currentSong, nextQueue);
    return nextWindowKey !== '' && nextWindowKey !== getPrefetchWindowKey(currentSong, previousQueue);
};

/**
 * 队列就地编辑之后：预取窗口变了就与洗牌一样重新预取。automix 与「下一首」提示每次都读 store 里最新的队列，能感知顺序
 * 变化；但下一首的地址与歌词只在切歌与洗牌时预取，不补这一步的话，刚挪到下一首的那首到交叉淡入时还没有预取数据
 * （混音只能盲排、不能预热）。所有就地编辑都经这里（createQueueMutations.updateQueueOrder 与舞台的队列请求）。
 */
export const refreshPrefetchAfterQueueEdit = (
    currentSong: SongResult | null,
    previousQueue: readonly SongResult[],
    nextQueue: SongResult[],
    audioQuality: AudioQualityPreference,
    userId?: MediaId | null,
): void => {
    if (!shouldRefreshPrefetchAfterQueueEdit(currentSong, previousQueue, nextQueue)) return;
    void invalidateAndRefetch(currentSong, nextQueue, audioQuality, userId);
};

/**
 * Force re-prefetch (e.g., after queue shuffle)
 */
export const invalidateAndRefetch = async (
    currentSong: SongResult,
    queue: SongResult[],
    audioQuality: AudioQualityPreference,
    userId?: MediaId | null
): Promise<void> => {
    console.log('[Prefetch] Queue changed, invalidating and re-prefetching');
    cleanupPrefetchCache(queue);
    await prefetchNearbySongs(currentSong, queue, audioQuality, userId);
};
