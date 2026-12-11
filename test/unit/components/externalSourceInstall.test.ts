import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/components/externalSourceInstall.test.ts
// Installing the community-maintained third-party mod of a source Folia no longer ships (externalSourceInstall.ts):
// community mods first (the listener's "no" stops everything), then the mod market's Awesome-Folia release install,
// then switching it on, whose confirmation is the takeover's. What each outcome says, and that a switch that fails for
// another reason than the listener's "no" opens the mods window on the mod.

const desktop = vi.hoisted(() => ({ handleToggleCommunityMods: vi.fn<(on: boolean) => Promise<boolean>>(async () => true) }));
vi.mock('@/stores/useDesktopSettingsStore', () => ({ useDesktopSettingsStore: { getState: () => desktop } }));

const openSettings = vi.hoisted(() => vi.fn());
vi.mock('@/stores/useSettingsModalStore', () => ({ openSettings }));

const market = vi.hoisted(() => ({
    install: vi.fn<(modId: string) => Promise<{ ok: boolean; error?: string }>>(async () => ({ ok: true })),
    requestQuery: vi.fn(),
}));
vi.mock('@/mods/market/useModMarketStore', () => ({ useModMarketStore: { getState: () => market } }));

const mods = vi.hoisted(() => ({
    list: [] as { id: string }[],
    toggleMod: vi.fn(),
    switchModOn: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
}));
vi.mock('@/mods/useModsStore', () => ({ useModsStore: { getState: () => ({ mods: mods.list, toggleMod: mods.toggleMod }) } }));
vi.mock('@/mods/market/modSwitch', () => ({ switchModOn: mods.switchModOn }));

const { installExternalSourceMod } = await import('@/components/external-sources/externalSourceInstall');

// The mods window's search box gets its text on a later turn (the market store loads on demand).
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
    desktop.handleToggleCommunityMods.mockReset().mockResolvedValue(true);
    market.install.mockReset().mockResolvedValue({ ok: true });
    market.requestQuery.mockReset();
    mods.switchModOn.mockReset().mockResolvedValue({ ok: true });
    mods.list = [{ id: 'some-source' }];
    openSettings.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('installing an external source\'s mod', () => {
    it('turns community mods on, installs the release, then switches the mod on', async () => {
        const heard: string[] = [];
        const outcome = await installExternalSourceMod('some-source', () => heard.push('download'));
        expect(outcome).toEqual({ kind: 'installed', switchedOn: true });
        expect(desktop.handleToggleCommunityMods).toHaveBeenCalledWith(true);
        expect(market.install).toHaveBeenCalledWith('some-source');
        expect(mods.switchModOn).toHaveBeenCalledWith(mods.list[0], true, mods.toggleMod);
        expect(heard).toEqual(['download']);
        expect(openSettings).not.toHaveBeenCalled();
    });

    it('stops before anything is downloaded when community mods stay off', async () => {
        desktop.handleToggleCommunityMods.mockResolvedValue(false);
        const heard: string[] = [];
        expect(await installExternalSourceMod('some-source', () => heard.push('download'))).toEqual({ kind: 'declined' });
        expect(market.install).not.toHaveBeenCalled();
        expect(heard).toEqual([]);
    });

    it('says why the install failed, and switches nothing on', async () => {
        market.install.mockResolvedValue({ ok: false, error: 'market-mod-not-found' });
        expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'failed', error: 'market-mod-not-found' });
        expect(mods.switchModOn).not.toHaveBeenCalled();
    });

    it('is installed all the same when the listener does not switch it on, and says nothing more', async () => {
        mods.switchModOn.mockResolvedValue({ ok: false, error: 'enable-declined' });
        expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'installed', switchedOn: false, error: 'enable-declined' });
        expect(openSettings).not.toHaveBeenCalled();
    });

    it('opens the mods window on the mod when switching it on fails otherwise', async () => {
        mods.switchModOn.mockResolvedValue({ ok: false, error: 'mod-load-failed' });
        expect(await installExternalSourceMod('some-source')).toMatchObject({ kind: 'installed', switchedOn: false });
        await settle();
        expect(openSettings).toHaveBeenCalledWith('options', 'modsWindow');
        expect(market.requestQuery).toHaveBeenCalledWith('some-source');
    });
});
