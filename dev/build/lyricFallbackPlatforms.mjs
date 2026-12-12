import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

/**
 * 桌面版构建在 dist/ 里留的戳：窗口构建时注入的那份列表。打包时 build/bundledSources.mjs 拿它和写进安装包 package.json 的那份
 * 比对（lyricFallbackStampMismatch），对不上就停：页面的 __LYRIC_FALLBACK_PLATFORMS__ 和主进程中转放行的不会悄悄不一致。
 */
export const LYRIC_FALLBACK_STAMP = 'lyric-fallback-platforms.json';

/**
 * vite 插件：`vite build` 时把 `platforms` 写成 dist/ 里的戳。
 * @param {readonly string[]} platforms
 */
export const lyricFallbackStampPlugin = (platforms) => ({
    name: 'folia-lyric-fallback-stamp',
    apply: 'build',
    generateBundle() {
        this.emitFile({ type: 'asset', fileName: LYRIC_FALLBACK_STAMP, source: `${JSON.stringify(platforms)}\n` });
    },
});

/**
 * dist/ 的戳和打包要写的列表对不上时的说明，对得上时是 null。
 * @param {readonly string[]} platforms
 * @param {string} distDir
 * @returns {string | null}
 */
export const lyricFallbackStampMismatch = (platforms, distDir) => {
    const file = path.join(distDir, LYRIC_FALLBACK_STAMP);
    let stamped;
    try {
        stamped = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return `dist/${LYRIC_FALLBACK_STAMP} 读不到：先用同一个 FOLIA_LYRIC_FALLBACK_PLATFORMS 跑 ELECTRON=true vite build`;
    }
    if (Array.isArray(stamped) && JSON.stringify(stamped) === JSON.stringify(platforms)) return null;
    return `页面构建时带的保底平台是 ${JSON.stringify(stamped)}，打包要写的是 ${JSON.stringify(platforms)}：两步要用同一个 FOLIA_LYRIC_FALLBACK_PLATFORMS`;
};

// 虚拟模块 `virtual:folia-lyric-fallback-platforms`：这份构建带的保底平台的工厂（src/services/lyricFallback/register.ts 取）。
// 只 import 构建带着、包里也有目录的那几家的 packages/lyric-fallback/src/<id>/index.ts（各自导出 createFallback），构建没带的
// 那一家连同它的目录都不进包（规格 §5）。仿网页版音源的 `virtual:folia-web-sources`（dev/sources/webSourcePlugin.mjs）。
// 包的入口不列平台：平台清单是构建的事，包里不 import 宿主。清单里有、包里还没有目录的平台（还没写的那几家）不进模块。
export const LYRIC_FALLBACK_PLATFORMS_MODULE = 'virtual:folia-lyric-fallback-platforms';
const RESOLVED_PLATFORMS_MODULE = `\0${LYRIC_FALLBACK_PLATFORMS_MODULE}`;
export const LYRIC_FALLBACK_PACKAGE_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/lyric-fallback/src');

/**
 * 包里的平台目录（`src/<id>/`，有 index.ts 的），按名字排。
 * @param {string} [root]
 * @returns {string[]}
 */
export const lyricFallbackPlatformDirs = (root = LYRIC_FALLBACK_PACKAGE_SRC) => fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'index.ts')))
    .map(entry => entry.name)
    .sort();

/**
 * `virtual:folia-lyric-fallback-platforms` 的代码：`platforms` 里包里有目录的每一家一行，按 `platforms` 的顺序。
 * @param {readonly string[]} platforms
 * @param {string} [root]
 * @returns {string}
 */
export const lyricFallbackPlatformsModuleCode = (platforms, root = LYRIC_FALLBACK_PACKAGE_SRC) => {
    const dirs = lyricFallbackPlatformDirs(root);
    const carried = platforms.filter(id => dirs.includes(id));
    const imports = carried.map((id, index) => (
        `import { createFallback as create${index} } from ${JSON.stringify(path.join(root, id, 'index.ts').replace(/\\/g, '/'))};`
    ));
    const entries = carried.map((id, index) => `    { id: ${JSON.stringify(id)}, create: create${index} },`);
    return [...imports, 'export default [', ...entries, '];', ''].join('\n');
};

/**
 * 提供 `virtual:folia-lyric-fallback-platforms` 的插件：vite.config.ts 传这份构建的列表，vitest.config.ts 不传（单测带全部）。
 * @param {{ platforms?: readonly string[], root?: string }} [options]
 */
export const lyricFallbackPlatformsPlugin = ({ platforms = LYRIC_FALLBACK_PLATFORMS, root = LYRIC_FALLBACK_PACKAGE_SRC } = {}) => ({
    name: 'folia-lyric-fallback-platforms',
    enforce: 'pre',
    resolveId(id) {
        return id === LYRIC_FALLBACK_PLATFORMS_MODULE ? RESOLVED_PLATFORMS_MODULE : null;
    },
    load(id) {
        return id === RESOLVED_PLATFORMS_MODULE ? lyricFallbackPlatformsModuleCode(platforms, root) : null;
    },
});
