'use strict';

const { createSenderGuardedHandler } = require('./ipcAccessGuard.cjs');

// electron/qishuiRetiredNotice.cjs
// 内置汽水音源移除后的一次性说明（2026-12）：上游接口库 qishui-music-api 已清空归档，内置汽水音源随之删掉
// （builtinSources.cjs 里不再有它那一行）。本机登录过汽水的人升级后，启动时弹一次说明，告诉他们去模组市场找替代；
// 弹过之后清掉汽水留在主进程 electron-store 里的登录和设备 id，并记下已经说过，以后不再弹。没登录过的人不弹。
// 渲染进程那一半在 src/components/qishui-retired/。

// 汽水音源模组存登录和设备 id 的两个键（原来在 sources/qishui/main/session.cjs）。登录是加密后的整份会话，这里只看在不在、删掉，不读内容。
const QISHUI_SESSION_KEY = 'QISHUI_SESSION_V1';
const QISHUI_DEVICE_KEY = 'QISHUI_DEVICE_ID';
// 说明已经弹过：之后即使旧版本又存进汽水登录，也不再弹。
const NOTICE_SHOWN_KEY = 'QISHUI_RETIRED_NOTICE_SHOWN';

/** 还欠不欠这次说明：本机存着汽水登录，而且还没弹过。 */
const isQishuiRetiredNoticeOwed = (store) => (
    store.get(NOTICE_SHOWN_KEY) !== true && store.has(QISHUI_SESSION_KEY)
);

/** 说明弹出来了：记下已弹过，清掉汽水的登录和设备 id。 */
const markQishuiRetiredNoticeShown = (store) => {
    store.set(NOTICE_SHOWN_KEY, true);
    const hadSession = store.has(QISHUI_SESSION_KEY);
    store.delete(QISHUI_SESSION_KEY);
    store.delete(QISHUI_DEVICE_KEY);
    return { hadSession };
};

/**
 * 注册两条通道：查要不要弹，弹出来之后记下并清理。isTrustedSender(event) 由宿主注入（electron/main.cjs）：只答第一方窗口。
 */
function registerQishuiRetiredNoticeIpc({ ipcMain, store, isTrustedSender }) {
    const guarded = (channel, handler) => createSenderGuardedHandler({ channel, isTrusted: isTrustedSender, handler });

    ipcMain.handle('qishui-retired-notice-check', guarded('qishui-retired-notice-check', () => {
        try {
            return { owed: isQishuiRetiredNoticeOwed(store) };
        } catch (error) {
            console.warn('[QishuiRetired] Could not read whether the notice is owed', error);
            return { owed: false };
        }
    }));

    ipcMain.handle('qishui-retired-notice-shown', guarded('qishui-retired-notice-shown', () => {
        try {
            const { hadSession } = markQishuiRetiredNoticeShown(store);
            console.info(`[QishuiRetired] Notice shown; cleared the saved Qishui sign-in and device id (sign-in was ${hadSession ? 'present' : 'already gone'})`);
            return { ok: true };
        } catch (error) {
            console.warn('[QishuiRetired] Could not clear the saved Qishui sign-in', error);
            return { ok: false };
        }
    }));
}

module.exports = {
    QISHUI_SESSION_KEY,
    QISHUI_DEVICE_KEY,
    NOTICE_SHOWN_KEY,
    isQishuiRetiredNoticeOwed,
    markQishuiRetiredNoticeShown,
    registerQishuiRetiredNoticeIpc,
};
