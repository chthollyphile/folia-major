'use strict';

// electron/systemMediaControls/nativeSmtcSetting.cjs
// Windows 的「由 Folia 自己登记系统媒体控制」开关（#1506），默认关。开着时主进程用 WinRT 自己登记 SMTC
// （winrtSmtc.cjs），Chromium 自己那份要在启动前关掉，不然系统里会有两个 Folia 会话：Chromium 的 SMTC 由
// MediaKeysListenerManagerImpl 建，它整个挂在 HardwareMediaKeyHandling 这个 feature 下面（content/browser/media/
// media_keys_listener_manager_impl.cc），关了它，Chromium 既不登记 SMTC 也不听媒体键；媒体键由 Windows 按会话
// 送进我们自己的 SMTC 的 ButtonPressed。feature 只在启动时读，所以改了开关要重启才生效。

const NATIVE_SMTC_SETTING_KEY = 'NATIVE_SMTC';
const CHROMIUM_MEDIA_KEYS_FEATURE = 'HardwareMediaKeyHandling';

/** 这个平台给不给这个选项：只有 Windows（Linux 的 HiFi 已经有主进程的 MPRIS，macOS 没做）。 */
const isNativeSmtcSupported = (platform = process.platform) => platform === 'win32';

/**
 * 读存着的开关，开着就先探一次 WinRT（probe：koffi 能加载、拿得到 SMTC 的工厂），探得过才关掉 Chromium 的 SMTC。
 * 必须在 ready 之前调。交回这次运行的状态：requested 是启动时存着的值；active 为真时主进程负责系统媒体控制，
 * 页面的 Media Session 不再通到系统。开着却探不过时 active 为假：Chromium 的 SMTC 留着，系统媒体控制照旧由它给。
 */
function applyNativeSmtcSetting({ store, appendFeature, probe, platform = process.platform }) {
    if (!isNativeSmtcSupported(platform)) return { supported: false, requested: false, active: false };
    const requested = store.get(NATIVE_SMTC_SETTING_KEY) === true;
    if (!requested) return { supported: true, requested, active: false };
    try {
        probe();
    } catch (error) {
        console.warn('[SMTC] WinRT is not available; Chromium keeps the system media controls for this run', error);
        return { supported: true, requested, active: false };
    }
    appendFeature(CHROMIUM_MEDIA_KEYS_FEATURE, 'disable-features');
    return { supported: true, requested, active: true };
}

/** 默认的探测：加载 koffi，拿一次 SMTC interop 和 RandomAccessStreamReference 的工厂（winrtSmtc.cjs）。 */
const probeWinrt = () => require('./winrtSmtc.cjs').probeWinrtSmtc(require('koffi'));

module.exports = {
    NATIVE_SMTC_SETTING_KEY,
    CHROMIUM_MEDIA_KEYS_FEATURE,
    isNativeSmtcSupported,
    applyNativeSmtcSetting,
    probeWinrt,
};
