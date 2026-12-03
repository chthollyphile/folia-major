import { afterEach, describe, expect, it, vi } from 'vitest';
import { getWebAiProvider, resolveWebApiBase, resolveWebApiUrl } from '../../../src/services/runtimeConfig';

// 当前文件：验证 Docker Web 运行时配置优先级和 provider 归一化。

describe('getWebAiProvider', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('prefers the Docker runtime provider', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { aiProvider: 'openai' },
        });

        expect(getWebAiProvider()).toBe('openai');
    });

    it('accepts the Docker gemini provider', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { aiProvider: 'gemini' },
        });

        expect(getWebAiProvider()).toBe('gemini');
    });

    it('defaults to gemini without runtime configuration', () => {
        vi.stubGlobal('window', {});

        expect(getWebAiProvider()).toBe('gemini');
    });

    it('keeps relative paths when no apiBase is configured', () => {
        vi.stubGlobal('window', { __FOLIA_RUNTIME_CONFIG__: {} });

        expect(resolveWebApiUrl('/api/health')).toBe('/api/health');
        expect(resolveWebApiBase('/kugou')).toBe('/kugou');
    });

    it('sends same-origin paths to the configured gateway', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { apiBase: 'https://gateway.example.com/' },
        });

        expect(resolveWebApiUrl('/api/health')).toBe('https://gateway.example.com/api/health');
        expect(resolveWebApiBase('/kugou')).toBe('https://gateway.example.com/kugou');
    });

    it('leaves an absolute platform address alone', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { apiBase: 'https://gateway.example.com' },
        });

        expect(resolveWebApiBase('https://kugou.example.com/')).toBe('https://kugou.example.com');
    });
});
