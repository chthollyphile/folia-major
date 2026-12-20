'use strict';

const { createSenderGuardedHandler } = require('../ipcAccessGuard.cjs');
const { validateMprisState } = require('../hifi/mpris/mprisIpc.cjs');
const { validateSmtcArtwork, downloadSmtcArtwork, createNativeImageNormalizer } = require('./smtcArtwork.cjs');

// electron/systemMediaControls/smtcIpc.cjs
// Windows「由 Folia 自己登记系统媒体控制」（#1506）的接入点：照 Linux 的 MPRIS（electron/hifi/mpris/mprisIpc.cjs）那套形状，
// 渲染端推当前曲目、播放状态、位置和封面字节，主进程用 WinRT 登记 SMTC（winrtSmtc.cjs，挂在自己的隐藏窗口上），
// 按键经 smtc:command 推回主窗口。和 MPRIS 不同：Web 和 HiFi 两条路线都走这里，封面直接放在内存流里交给 SMTC，
// 不落成文件。状态沿用 MPRIS 的校验（validateMprisState，同一种状态形状）再加播放速度；封面用自己的
// （smtcArtwork.cjs：按文件头认图、safeNetFetch 下载、按挡位缩）。页面没了（崩溃、重载、导航）时由 main.cjs 调
// suspend() 收起会话，等新页面推了状态再出来。

const MIN_RATE = 0.25;
const MAX_RATE = 4;

/** 一次推送的状态：MPRIS 的形状（不要 seeked）加播放速度 rate（自动混音变速时不是 1）。 */
const validateSmtcState = (value) => {
    const state = validateMprisState(value);
    if (!state.active) return state;
    const { seeked: _seeked, ...rest } = state;
    const rate = Number(value.rate);
    return { ...rest, rate: Number.isFinite(rate) && rate >= MIN_RATE && rate <= MAX_RATE ? rate : 1 };
};

/** 此刻的位置：在放时从推来的那一刻按速度往后推，不超过时长。 */
const positionNow = (state, nowMs) => {
    const elapsed = state.status === 'Playing' ? (Math.max(0, nowMs - state.atMs) / 1000) * (state.rate ?? 1) : 0;
    const position = state.positionSec + elapsed;
    return state.durationSec === null ? position : Math.min(position, state.durationSec);
};

/**
 * SMTC 的状态和封面。createBinding(onButton) 登记一份 SMTC（winrtSmtc.cjs 的形状），失败时抛错；登记推迟到第一次有
 * 活动状态时，登记不上就不再试（老系统、组件坏了时每次推送都重试只会刷日志）。
 * 封面靠 artworkSeq 认“还是不是最后那次”：同一首歌先后来两次封面（换了挡位），晚到的旧下载不盖掉新的；
 * 换了歌，上一首的封面不再写。被取代的下载当场中止（快速连切时不同时开多路，每路最多 48MB）；登记失败后封面一概不理，
 * 不下载也不解码。
 */
const createSmtcController = ({
    createBinding,
    onCommand,
    onRegistered,
    fetchArtwork = async () => null,
    normalizeArtwork = bytes => bytes,
    now = Date.now,
}) => {
    let binding = null;
    let failed = false;
    let registered = null;
    let state = { active: false };
    let thumbnail = null;
    let artworkSeq = 0;
    /** 正在进行的那次原址下载；新的封面请求、换歌、收起、退出时中止。 */
    let download = null;
    let shownMetadataKey = null;
    let enabled = false;

    const report = (value) => {
        if (registered === value) return;
        registered = value;
        onRegistered(value);
    };

    const ensureBinding = () => {
        if (binding) return binding;
        if (failed) return null;
        try {
            binding = createBinding(command => onCommand(command));
            shownMetadataKey = null;
            enabled = false;
            console.info('[SMTC] registered the system media controls');
            report(true);
            return binding;
        } catch (error) {
            failed = true;
            console.warn('[SMTC] could not register the system media controls', error);
            report(false);
            return null;
        }
    };

    const guarded = (what, task) => {
        try {
            task();
        } catch (error) {
            console.warn(`[SMTC] could not ${what}`, error);
        }
    };

    const apply = () => {
        if (!state.active) {
            if (!binding || !enabled) return;
            enabled = false;
            shownMetadataKey = null;
            guarded('take the session down', () => {
                binding.setPlaybackStatus('Closed');
                binding.setEnabled(false);
            });
            return;
        }
        const target = ensureBinding();
        if (!target) return;
        const art = thumbnail && thumbnail.trackKey === state.trackKey ? thumbnail : null;
        const metadataKey = JSON.stringify([state.trackKey, state.title, state.artists, state.album, art?.seq ?? 0]);
        if (!enabled) {
            guarded('show the session', () => target.setEnabled(true));
            enabled = true;
        }
        if (metadataKey !== shownMetadataKey) {
            // 先记下：写失败（缩略图交不进去）时不在每次推送里重试同一份。
            shownMetadataKey = metadataKey;
            guarded('update the track', () => target.setMetadata({
                title: state.title,
                artist: state.artists.join(', '),
                album: state.album,
                thumbnail: art?.bytes ?? null,
            }));
        }
        guarded('update the playback status', () => target.setPlaybackStatus(state.status));
        guarded('update the timeline', () => target.setTimeline({
            positionSec: positionNow(state, now()),
            durationSec: state.durationSec,
            rate: state.status === 'Playing' ? state.rate : 1,
        }));
    };

    const abortDownload = () => {
        download?.abort();
        download = null;
    };

    const update = (value) => {
        const next = validateSmtcState(value);
        if (!next.active || next.trackKey !== state.trackKey) {
            thumbnail = null;
            abortDownload();
        }
        state = next;
        apply();
    };

    return {
        update,
        /** 页面没了（崩溃、重载、导航）：收起会话，新页面推了状态再出来。 */
        suspend: () => update({ active: false }),
        setArtwork: async (trackKey, value) => {
            // 登记失败：系统里没有这份会话，封面交了也没处放。
            if (failed || !state.active || state.trackKey !== trackKey) return;
            artworkSeq += 1;
            const seq = artworkSeq;
            abortDownload();
            const valid = validateSmtcArtwork(value);
            let bytes = valid?.bytes ?? null;
            if (valid?.url) {
                const controller = new AbortController();
                download = controller;
                const downloaded = await fetchArtwork(valid.url, controller.signal);
                if (download === controller) download = null;
                if (seq !== artworkSeq || !state.active || state.trackKey !== trackKey) return;
                try {
                    bytes = downloaded ? normalizeArtwork(downloaded, valid.maxSize) : null;
                } catch (error) {
                    console.warn('[SMTC] could not prepare the downloaded cover', error);
                    bytes = null;
                }
            }
            if (seq !== artworkSeq || !state.active || state.trackKey !== trackKey) return;
            thumbnail = bytes ? { trackKey, bytes, seq } : null;
            apply();
        },
        currentTrackKey: () => (state.active ? state.trackKey : null),
        registered: () => registered,
        dispose: () => {
            abortDownload();
            state = { active: false };
            thumbnail = null;
            binding?.dispose();
            binding = null;
            enabled = false;
        },
    };
};

/**
 * 注册 smtc:* 通道。status 是 nativeSmtcSetting.cjs 的 applyNativeSmtcSetting 交回的这次运行的状态：不活动时只答
 * smtc:get-status，推来的状态和封面都不理。fetch 是主进程下载原址封面用的（main.cjs 给 safeNetFetch）。
 * 返回 suspend()（页面没了时收起会话）和 dispose()（退出时从系统里拿掉会话）。
 */
const registerSmtcIpc = ({
    ipcMain,
    isTrustedSender,
    getMainWindow,
    status,
    nativeImage,
    fetch: fetchImpl,
    loadKoffi = () => require('koffi'),
    createBinding = onButton => require('./winrtSmtc.cjs').createWinrtSmtc({ onButton, koffi: loadKoffi() }),
}) => {
    const sendToMainWindow = (channel, payload) => {
        const window = getMainWindow();
        if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send(channel, payload);
    };

    const controller = status.active
        ? createSmtcController({
            createBinding,
            onCommand: (command) => {
                console.info('[SMTC] system media control', { command });
                sendToMainWindow('smtc:command', command);
            },
            onRegistered: registered => sendToMainWindow('smtc:status', { registered }),
            fetchArtwork: fetchImpl ? (url, signal) => downloadSmtcArtwork(url, fetchImpl, signal) : undefined,
            normalizeArtwork: nativeImage ? createNativeImageNormalizer(nativeImage) : undefined,
        })
        : null;

    // 这次运行用的是哪一份系统媒体控制；设置页据此提示要不要重启、这台电脑用不用得了。
    ipcMain.handle('smtc:get-status', createSenderGuardedHandler({
        channel: 'smtc:get-status',
        isTrusted: isTrustedSender,
        onUntrusted: () => null,
        handler: () => ({
            supported: status.supported,
            requested: status.requested,
            active: status.active,
            registered: controller?.registered() ?? null,
        }),
    }));
    ipcMain.handle('smtc:state', createSenderGuardedHandler({
        channel: 'smtc:state',
        isTrusted: isTrustedSender,
        handler: (_event, state) => {
            controller?.update(state);
        },
    }));
    ipcMain.handle('smtc:artwork', createSenderGuardedHandler({
        channel: 'smtc:artwork',
        isTrusted: isTrustedSender,
        handler: async (_event, trackKey, artwork) => {
            await controller?.setArtwork(trackKey, artwork);
        },
    }));

    return {
        suspend: () => controller?.suspend(),
        dispose: () => controller?.dispose(),
    };
};

module.exports = {
    validateSmtcState,
    positionNow,
    createSmtcController,
    registerSmtcIpc,
};
