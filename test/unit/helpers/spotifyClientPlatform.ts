import { vi } from 'vitest';

// test/unit/helpers/spotifyClientPlatform.ts
// Spotify 客户端播放这套用例（sources/spotify/client/spotifyClientPlayback.ts）只在 Windows 桌面版上转控 Spotify 自己的窗口，
// 而它判断「这是哪个系统」读的是 navigator（platformOf，见那个文件的顶部注释）。jsdom 的 navigator 跟着跑测试的机器走：
// Windows 上 UA 里带 win32，Linux 的 CI 上带 linux。于是同一份用例在本机是「装着 Spotify 的 Windows」，在 CI 上是「Linux，
// 没有桌面侧」，playWith 随即以 client-missing 抛错（spotifyClientPlayback.ts:752 的探问分支）。用例要的是前一种世界，
// 所以这里把 navigator 直接钉成 Windows，跑在哪台机器上都一样。
//
// 用法：在用例文件最上面写一行 import './.../helpers/spotifyClientPlatform'，等所有用例都进到同一个系统之后，
// 个别用例要验非 Windows 的行为时用 stubSpotifyClientPlatform('linux')。
//
// 产品代码读的是 navigator 的三块：userAgentData.platform（Chromium 的 UA-CH）、platform、userAgent，三块都按同一个系统给，
// 免得哪天 platformOf 换成先读 UA-CH，用例又跟着机器走。

/** navigator 的三块，按 platformOf 认得的 Node 系统名给全。 */
const navigatorOf = (platform: string) => {
    const win = platform === 'win32';
    const mac = platform === 'darwin';
    const system = win ? 'Windows' : mac ? 'Macintosh' : 'Linux';
    return {
        userAgentData: { platform: win ? 'Windows' : mac ? 'macOS' : 'Linux' },
        platform: system,
        userAgent: `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36`,
    };
};

/**
 * 把渲染进程看到的系统换成 `platform`（Node 的叫法：`win32`、`darwin`、`linux`）。缺省 `win32`：这套用例讲的是
 * Windows 桌面版转控 Spotify 窗口，非 Windows 没有这条路。交回撤销它的函数。
 */
export const stubSpotifyClientPlatform = (platform: string = 'win32'): void => {
    vi.stubGlobal('navigator', navigatorOf(platform));
};

stubSpotifyClientPlatform('win32');
