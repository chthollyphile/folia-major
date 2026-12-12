import { LYRIC_FALLBACK_PLATFORMS, lyricFallbackDefaultsFor } from '../../shared/lyricRelay.mjs';

// dev/build/lyricFallbackPlatforms.mjs
// 构建参数 FOLIA_LYRIC_FALLBACK_PLATFORMS：这份构建的匿名歌词保底能顶替哪几家（src/services/lyricFallback/）。vite.config.ts
// 把结果注入成 __LYRIC_FALLBACK_PLATFORMS__；桌面安装包另把它写进包里的 package.json（foliaLyricFallbackPlatforms，
// build/bundledSources.mjs），主进程的中转照它放行（electron/lyricFallbackRelay.cjs）。设了就按它（逗号隔开的短 id，空是一家都
// 不带，拼错的报错）；没设时按构建的去处取 shared/lyricFallbackHosts.mjs 的 defaults（shared/lyricRelay.mjs 的
// lyricFallbackDefaultsFor）：桌面版（ELECTRON / ELECTRON_DEV）与 Docker 镜像（APP_RELEASE_CHANNEL=docker，
// deploy/docker/images/gateway.Dockerfile）是自托管的那几家，其余网页构建（Vercel、Cloudflare 的公共站点）是公共站点的那几家。
// 网页中转放行哪几家是服务端自己的运行时环境（同一个变量，没设时同样按 APP_RELEASE_CHANNEL），见 shared/lyricRelay.mjs。

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export const resolveLyricFallbackPlatforms = (env) => {
    const given = env.FOLIA_LYRIC_FALLBACK_PLATFORMS;
    if (given !== undefined) {
        const wanted = given.split(',').map(id => id.trim()).filter(Boolean);
        const unknown = wanted.filter(id => !LYRIC_FALLBACK_PLATFORMS.includes(id));
        if (unknown.length > 0) {
            throw new Error(`FOLIA_LYRIC_FALLBACK_PLATFORMS 里的 ${unknown.join('、')} 不是保底认识的平台（有的是：${LYRIC_FALLBACK_PLATFORMS.join('、')}）`);
        }
        return LYRIC_FALLBACK_PLATFORMS.filter(id => wanted.includes(id));
    }
    return [...lyricFallbackDefaultsFor(env)];
};
