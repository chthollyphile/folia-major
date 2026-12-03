// 当前文件：读取 Docker 注入的 Web 运行时配置，并兼容既有 Vite 构建变量。

export type WebAiProvider = 'gemini' | 'openai';

const normalizeAiProvider = (value: unknown): WebAiProvider => (
    value === 'openai' ? 'openai' : 'gemini'
);

const trimTrailingSlash = (value: string): string => value.replace(/\/+$/, '');

/**
 * 后端接口的部署地址，空串表示同源。
 *
 * CloudBase 的静态托管默认域名不能挂函数路由，而网关默认域名在浏览器导航时会被平台的
 * 访问提示中间页拦下，所以页面留在静态域名、接口走网关的绝对地址。地址由
 * runtime-config.js 的 apiBase 注入，构建变量只作为 Docker 与其他 Web 部署的回退。
 */
export const getWebApiBase = (): string => {
    if (typeof window !== 'undefined') {
        const runtimeValue = window.__FOLIA_RUNTIME_CONFIG__?.apiBase;
        if (typeof runtimeValue === 'string') return trimTrailingSlash(runtimeValue.trim());
    }

    return trimTrailingSlash(String(import.meta.env.VITE_API_BASE || '').trim());
};

/** 把同源路径接到接口地址上；apiBase 为空时保持相对路径。 */
export const resolveWebApiUrl = (path: string): string => {
    const base = getWebApiBase();
    return base ? `${base}${path.startsWith('/') ? path : `/${path}`}` : path;
};

/** 平台接口地址：同源路径（`/kugou`）在配置了 apiBase 时改走该网关。 */
export const resolveWebApiBase = (configured: string): string => {
    const base = configured.trim().replace(/\/+$/, '');
    if (!base) return '';
    return base.startsWith('/') ? `${getWebApiBase()}${base}` : base;
};

export const getWebAiProvider = (): WebAiProvider => {
    if (typeof window !== 'undefined') {
        const runtimeValue = window.__FOLIA_RUNTIME_CONFIG__?.aiProvider;
        if (runtimeValue) return normalizeAiProvider(runtimeValue);
    }

    return normalizeAiProvider(import.meta.env.VITE_AI_PROVIDER);
};
