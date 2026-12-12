'use strict';

const { createSenderGuardedHandler } = require('./ipcAccessGuard.cjs');

// electron/qishuiRetiredNotice.cjs
// 内置汽水音源移除后的一次性说明（2026-12）：上游接口库 qishui-music-api 已清空归档，内置汽水音源随之删掉
// （builtinSources.cjs 里那一行留着、标成 retired，只给模组市场里官方签名的存档版接管）。本机登录过汽水的人升级后，
// 启动时弹一次说明，让他们选：装存档版接着用（登录留着，存档版凭受信表那一行拿到它），或者去模组市场找替代。
// 用户作答后记下已经说过，以后不再弹；只有没选存档版时才清掉汽水留在主进程 electron-store 里的登录和设备 id。
// 没作答（弹窗开着就退出、存档版没装上）不记，下次启动再问。没登录过的人不弹。渲染进程那一半在 src/components/qishui-retired/。

// 汽水音源存登录和设备 id 的两个键（原来在 sources/qishui/main/session.cjs）。登录是加密后的整份会话，这里只看在不在、删掉，不读内容。
const QISHUI_SESSION_KEY = 'QISHUI_SESSION_V1';
const QISHUI_DEVICE_KEY = 'QISHUI_DEVICE_ID';
// 说明已经答过：之后即使旧版本又存进汽水登录，也不再弹。
const NOTICE_SHOWN_KEY = 'QISHUI_RETIRED_NOTICE_SHOWN';
// 模组系统记的「哪个短 id 由哪个模组接管」（modSystem.cjs 的 SOURCE_CLAIMS_KEY），这里只读。
const SOURCE_CLAIMS_KEY = 'mods.sourceClaims';

/**
 * 还欠不欠这次说明：本机存着汽水登录、还没答过，而且没有模组接管着 qishui。没走这个说明、直接从模组市场装上存档版并登录的人，
 * 那份登录是存档版在用的：不弹，免得关掉说明时把它删了。
 */
const isQishuiRetiredNoticeOwed = (store) => {
    if (store.get(NOTICE_SHOWN_KEY) === true || !store.has(QISHUI_SESSION_KEY)) return false;
    const claims = store.get(SOURCE_CLAIMS_KEY);
    const holder = claims && typeof claims === 'object' && !Array.isArray(claims) ? claims.qishui : null;
    return typeof holder !== 'string' || holder.length === 0;
};

/**
 * 用户答了：`keepSignIn` 为 true（装上了存档版）时登录和设备 id 都留着；否则先删掉它们，再记下已答过
 * （删的时候出错就不记，下次启动还会再问、再删）。
 */
const answerQishuiRetiredNotice = (store, { keepSignIn }) => {
    const hadSession = store.has(QISHUI_SESSION_KEY);
    if (!keepSignIn) {
        store.delete(QISHUI_SESSION_KEY);
        store.delete(QISHUI_DEVICE_KEY);
    }
    store.set(NOTICE_SHOWN_KEY, true);
    return { hadSession };
};

/**
 * 注册两条通道：查要不要弹；用户作答后记下，并按答案清理。isTrustedSender(event) 由宿主注入（electron/main.cjs）：只答第一方窗口。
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

    ipcMain.handle('qishui-retired-notice-answer', guarded('qishui-retired-notice-answer', (_event, answer) => {
        // 只有明明白白的 true 才算留着；别的一律按「清掉」处理。
        const keepSignIn = answer?.keepSignIn === true;
        try {
            const { hadSession } = answerQishuiRetiredNotice(store, { keepSignIn });
            console.info(keepSignIn
                ? '[QishuiRetired] Notice answered: the archived Qishui mod was installed; the saved sign-in is kept'
                : `[QishuiRetired] Notice answered; cleared the saved Qishui sign-in and device id (sign-in was ${hadSession ? 'present' : 'already gone'})`);
            return { ok: true };
        } catch (error) {
            console.warn('[QishuiRetired] Could not record the answer to the notice', error);
            return { ok: false };
        }
    }));
}

module.exports = {
    QISHUI_SESSION_KEY,
    QISHUI_DEVICE_KEY,
    NOTICE_SHOWN_KEY,
    isQishuiRetiredNoticeOwed,
    answerQishuiRetiredNotice,
    registerQishuiRetiredNoticeIpc,
};
