import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/utils/appSurface.test.ts
// The root surface is chosen from location at import time, so each case gets a fresh module.

const loadSurface = async (pathname: string, search = '') => {
    vi.resetModules();
    vi.stubGlobal('window', { location: new URL(`https://example.com${pathname}${search}`) });
    return import('@/utils/appSurface');
};

describe('appSurface', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it.each(['/obs', '/obs/', '/obs/index.html'])('recognizes the OBS entry %s', async pathname => {
        const surface = await loadSurface(pathname);

        expect(surface.isObsBrowserSourceSurface).toBe(true);
        expect(surface.isMainAppSurface).toBe(false);
    });

    it('recognizes the obs query parameter', async () => {
        const surface = await loadSurface('/', '?obs=1');

        expect(surface.isObsBrowserSourceSurface).toBe(true);
    });

    it('keeps the root and other paths in the main app', async () => {
        const home = await loadSurface('/');
        expect(home.isMainAppSurface).toBe(true);

        const stage = await loadSurface('/stage-client.html');
        expect(stage.isMainAppSurface).toBe(true);
        expect(stage.isObsBrowserSourceSurface).toBe(false);
    });
});
