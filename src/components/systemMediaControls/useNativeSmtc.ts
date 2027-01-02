import { useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import { PlayerState } from '../../types';
import type { SongResult } from '../../types';
import type { UseMediaSessionBridgeOptions } from '../../hooks/useMediaSessionBridge';
import { getProviderSongMetadata, getSongAlbumLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getObservedMedia } from '../../services/hifi/hifiMediaShim';
import { useHifiTrackStore } from '../../services/hifi/hifiTrackStore';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useDesktopSettingsStore } from '../../stores/useDesktopSettingsStore';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { isMediaSessionSourceReady, resolveMediaSessionDuration, toMediaSessionDurationSec } from '../../utils/mediaSessionSync';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import i18n from '../../i18n/config';
import { readSmtcArtwork, smtcCoverCandidates } from './smtcArtwork';
import type { NativeSmtcArtwork, NativeSmtcCommand, NativeSmtcState, NativeSmtcStatus } from './nativeSmtcTypes';

// src/components/systemMediaControls/useNativeSmtc.ts
// Windows「由 Folia 自己登记系统媒体控制」（#1506）的渲染端：这次启动时开着这个选项时，把当前曲目、播放状态、位置和
// 按挡位缩好的封面推给主进程登记的 SMTC（electron/systemMediaControls/），收它转来的按键，照页面 Media Session 的处理走。
// Web 和 HiFi 两条路线都走这里（位置取 getObservedMedia 给的那一个）；开着时 Chromium 自己的 SMTC 已经关了，
// 页面的 Media Session 不再通到系统，HiFi 也不必放静音保活（useHifiMediaSessionKeepAlive 看 useNativeSmtcActive）。

type NativeSmtcApi = NonNullable<NonNullable<Window['electron']>['systemMediaControls']>;

/** 主进程那份 SMTC 的接口；不是 Windows 桌面版时为 null。 */
export const getNativeSmtcApi = (): NativeSmtcApi | null => {
    if (typeof window === 'undefined' || window.electron?.platform !== 'win32') return null;
    return window.electron.systemMediaControls ?? null;
};

/** 这次运行的状态（主进程报来）；还没问到时为 null。 */
export const useNativeSmtcStatusStore = create<{ status: NativeSmtcStatus | null }>(() => ({ status: null }));

/** 系统媒体控制是不是由主进程的 SMTC 给（这次启动时开着选项，而且没报过登记不上）。 */
export const isNativeSmtcActive = (status: NativeSmtcStatus | null): boolean => (
    status?.active === true && status.registered !== false
);

/** isNativeSmtcActive 的 hook 版。 */
export const useNativeSmtcActive = (): boolean => isNativeSmtcActive(useNativeSmtcStatusStore(state => state.status));

/** 问一次主进程这次运行的状态，之后跟着它报来的登记结果改。设置页和 App 都可能先问，同一份接口只问一次。 */
const statusRequests = new WeakMap<NativeSmtcApi, Promise<void>>();
export const loadNativeSmtcStatus = (api: NativeSmtcApi | null = getNativeSmtcApi()): Promise<void> => {
    if (!api) return Promise.resolve();
    const pending = statusRequests.get(api);
    if (pending) return pending;
    const request = api.getStatus()
        .then((status) => {
            if (status) useNativeSmtcStatusStore.setState(state => ({ status: { ...status, registered: state.status?.registered ?? status.registered } }));
        })
        .catch((error: unknown) => {
            statusRequests.delete(api);
            console.warn('[SMTC] could not read the system media controls status', error);
        });
    statusRequests.set(api, request);
    return request;
};

export const smtcStatusOf = (playerState: PlayerState, isNowPlayingStageActive: boolean): 'Playing' | 'Paused' | 'Stopped' => {
    if (isNowPlayingStageActive) return 'Stopped';
    return playerState === PlayerState.PLAYING ? 'Playing' : 'Paused';
};

type ObservedClock = { currentTime: number; duration: number; playbackRate?: number } | null;

/**
 * 一次推送的状态：位置、时长和速度取正在观察的媒体的，配上取它的时刻。media 为 null（换歌瞬间媒体还是上一首的，
 * 或者还没读到时长）时只推曲目，不带时钟：不把新标题配上旧曲目的时长和位置。
 */
export const buildNativeSmtcState = ({ song, status, unknownArtistLabel, media, nowMs }: {
    song: SongResult;
    status: 'Playing' | 'Paused' | 'Stopped';
    unknownArtistLabel: string;
    media: ObservedClock;
    nowMs: number;
}): NativeSmtcState => {
    const metadata = getProviderSongMetadata(song);
    const artists = metadata.artists.map(artist => artist.name).filter(Boolean);
    const fallbackDurationSec = toMediaSessionDurationSec(metadata.durationMs);
    // media 为 null（换歌尚未就绪）时只推曲目、不带时钟，也不拿元数据时长充数。
    const durationSec = media
        ? resolveMediaSessionDuration(media.duration, fallbackDurationSec)
        : null;
    const rawPosition = media?.currentTime ?? 0;
    const position = Number.isFinite(rawPosition) && rawPosition > 0 ? rawPosition : 0;
    const positionSec = durationSec !== null ? Math.min(position, durationSec) : position;
    const rate = media?.playbackRate ?? 1;
    return {
        active: true,
        trackKey: getPlaybackSongKey(song),
        title: song.name,
        artists: artists.length > 0 ? artists : [unknownArtistLabel],
        album: getSongAlbumLabel(song),
        durationSec,
        status,
        positionSec,
        atMs: nowMs,
        rate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    };
};

// 位置、时长和速度只在这几个时刻重报：在放时读的一方按速度自己往后推。
const CLOCK_EVENTS = ['loadedmetadata', 'durationchange', 'playing', 'pause', 'seeked', 'ratechange'] as const;

// 挂在 App 里一次，挨着 useMediaSessionBridge，选项也和它的一样。
export function useNativeSmtc({
    audioRef,
    getDisplayAudioElement,
    audioSrc,
    currentSong,
    cachedCoverUrl,
    playerState,
    isNowPlayingStageActive,
    unknownArtistLabel,
    mediaSessionPlayRef,
    mediaSessionPauseRef,
    mediaSessionPrevRef,
    mediaSessionNextRef,
    isNowPlayingControlDisabledRef,
}: UseMediaSessionBridgeOptions) {
    const api = useMemo(getNativeSmtcApi, []);
    const enabled = useNativeSmtcStatusStore(state => state.status?.active === true);
    // 主进程登记失败：系统里没有这份会话，封面不读不缩也不发。
    const registrationFailed = useNativeSmtcStatusStore(state => state.status?.registered === false);
    const coverSize = useDesktopSettingsStore(state => state.nativeSmtcCoverSize);
    const playbackRoute = usePlaybackStore(state => state.playbackRoute);
    const hifiTrack = useHifiTrackStore(state => state.current);
    const hifiTrackKey = hifiTrack?.trackKey ?? null;
    // HiFi 无缝换曲时 trackKey 先换、显示的歌后到（同 useHifiMpris）：那一下用 HiFi 这首自己的歌，
    // 曲名、封面和 shim 的时钟总是同一首的。
    const hifiSong = playbackRoute === 'hifi' && hifiTrack !== null
        && (currentSong === null || getPlaybackSongKey(currentSong) !== hifiTrack.songKey)
        ? hifiTrack.song
        : null;
    const song = hifiSong ?? currentSong;
    const status = smtcStatusOf(playerState, isNowPlayingStageActive);
    const active = api !== null && enabled && song !== null;
    const trackKey = song ? getPlaybackSongKey(song) : null;
    // 推过活动状态之后才需要推一次不活动。
    const sentActiveRef = useRef(false);

    useEffect(() => {
        void loadNativeSmtcStatus(api);
        if (!api) return;
        return api.onStatus(({ registered }) => {
            const current = useNativeSmtcStatusStore.getState().status;
            if (!current || current.registered === registered) return;
            useNativeSmtcStatusStore.setState({ status: { ...current, registered } });
            if (registered) return;
            // Chromium 的已经关了，这次运行系统里没有媒体控制：除了设置页，当场说一声怎么恢复。
            console.warn('[SMTC] main could not register the system media controls');
            setStatusMessage({ type: 'error', text: i18n.t('notifications.nativeSmtcFailed'), channel: 'setting:native_smtc' });
        });
    }, [api]);

    useEffect(() => {
        if (!api) return;
        if (!active) {
            if (!sentActiveRef.current) return;
            sentActiveRef.current = false;
            api.setState({ active: false }).catch((error: unknown) => console.warn('[SMTC] could not clear the system media controls', error));
            return;
        }
        sentActiveRef.current = true;
        // 显示的那首歌所在的 deck（混音过渡时是放出去的那首），HiFi 和外部播放器时是它们的 shim。
        const media = getObservedMedia(getDisplayAudioElement?.() ?? audioRef.current);
        // 和页面 Media Session 一样认源（useMediaSessionBridge）：Web 路线上是 audioSrc，别的路线是 shim 自己的源。
        // 认不上（换歌瞬间元素还是上一首的、还没读到时长）时只推曲目，等 loadedmetadata / durationchange 再带时钟。
        const expectedSource = playbackRoute === 'web' ? audioSrc : getObservedMedia(null)?.currentSrc;
        const fallbackDurationSec = toMediaSessionDurationSec(getProviderSongMetadata(song).durationMs);
        const push = () => {
            const ready = media !== null && !!expectedSource
                && isMediaSessionSourceReady(media, expectedSource, document.baseURI, fallbackDurationSec);
            const state = buildNativeSmtcState({ song, status, unknownArtistLabel, media: ready ? media : null, nowMs: Date.now() });
            api.setState(state).catch((error: unknown) => console.warn('[SMTC] could not update the system media controls', error));
        };
        push();
        CLOCK_EVENTS.forEach(type => media?.addEventListener(type, push));
        return () => CLOCK_EVENTS.forEach(type => media?.removeEventListener(type, push));
    }, [active, api, audioRef, audioSrc, song, getDisplayAudioElement, hifiTrackKey, playbackRoute, status, unknownArtistLabel]);

    const songCoverUrl = song ? getSongCoverUrl(song) || '' : '';
    // 页面正显示的那张只在显示的就是这首时才算（HiFi 无缝换曲那一下显示的还是上一首）。
    const fallbackCoverUrl = song === currentSong ? cachedCoverUrl || '' : '';
    // 页面已经交出字节的那张（这首、这个挡位、这个封面地址）：cachedCoverUrl 后到（null → 缓存地址）时不再读再交一次。
    // 只有页面自己交出了字节才算：交原址让主进程下载的不算（主进程可能下载失败、解不开），之后读得到的地址来了照样读。
    // 封面地址是歌自己的那个，没有时才是页面正显示的那张；地址变了（播放中改封面、在线补全给本地歌填了封面）就重交。
    const deliveredRef = useRef<string | null>(null);
    useEffect(() => {
        if (!api || !active || registrationFailed || trackKey === null) {
            deliveredRef.current = null;
            return;
        }
        const deliveryKey = JSON.stringify([trackKey, coverSize, songCoverUrl || fallbackCoverUrl]);
        if (deliveredRef.current === deliveryKey) return;
        // 要另交一张时先作废：主进程换歌就丢掉缩略图，这一轮在交出前被换掉（A → B → A，B 还没读完）时，
        // 回到 A 不能还当作交过。
        deliveredRef.current = null;
        let disposed = false;
        const send = (artwork: NativeSmtcArtwork | null) => {
            // 交出去的不是字节（null 清掉缩略图、原址让主进程下载）时，下次照样读：换回这个挡位、读得到的地址来了。
            deliveredRef.current = artwork !== null && 'bytes' in artwork ? deliveryKey : null;
            api.setArtwork(trackKey, artwork).catch((error: unknown) => console.warn('[SMTC] could not send the cover', error));
        };
        const candidates = smtcCoverCandidates(songCoverUrl, fallbackCoverUrl, coverSize);
        if (candidates.length === 0) {
            send(null);
            return;
        }
        void readSmtcArtwork(candidates, coverSize).then((artwork) => {
            if (!disposed) send(artwork);
        });
        return () => {
            disposed = true;
        };
    }, [active, api, coverSize, fallbackCoverUrl, registrationFailed, songCoverUrl, trackKey]);

    useEffect(() => {
        if (!api) return;
        // 和页面的 Media Session 处理一样：被禁用（Stage 接管）时不动。
        return api.onCommand((command: NativeSmtcCommand) => {
            if (isNowPlayingControlDisabledRef.current) return;
            switch (command) {
                case 'play':
                    if (!audioRef.current) return;
                    mediaSessionPlayRef.current().catch((error: unknown) => console.error('[SMTC] play failed', error));
                    break;
                case 'pause':
                case 'stop':
                    if (!audioRef.current) return;
                    mediaSessionPauseRef.current();
                    break;
                case 'next': void mediaSessionNextRef.current(); break;
                case 'previous': mediaSessionPrevRef.current(); break;
                default: break;
            }
        });
    }, [api, audioRef, isNowPlayingControlDisabledRef, mediaSessionNextRef, mediaSessionPauseRef, mediaSessionPlayRef, mediaSessionPrevRef]);

    useEffect(() => () => {
        if (!sentActiveRef.current) return;
        sentActiveRef.current = false;
        getNativeSmtcApi()?.setState({ active: false }).catch(() => {});
    }, []);
}
