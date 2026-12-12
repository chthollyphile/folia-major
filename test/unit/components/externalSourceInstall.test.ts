import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/components/externalSourceInstall.test.ts
// Installing the community-maintained third-party mod of a source Folia no longer ships (externalSourceInstall.ts):
// community mods first (the listener's "no" stops everything), then the mod market's Awesome-Folia release install,
// then switching it on, whose confirmation is the takeover's; with the mod system's master switch off, nothing is
// asked. What each outcome says, and that a switch that fails for another reason than the listener's "no" opens the
// mods window on the mod. A copy already on that runs the source
// under its own id gets the takeover confirmation instead, and counts as installed only once it holds the source.
// One install per source at a time, whoever asks: a second ask joins the first, and the shared state says which run
// and how the last one failed.

const desktop = vi.hoisted(() => ({ modSystemEnabled: true, handleToggleCommunityMods: vi.fn<(on: boolean) => Promise<boolean>>(async () => true) }));
vi.mock('@/stores/useDesktopSettingsStore', () => ({ useDesktopSettingsStore: { getState: () => desktop } }));

const openSettings = vi.hoisted(() => vi.fn());
vi.mock('@/stores/useSettingsModalStore', () => ({ openSettings }));

const market = vi.hoisted(() => ({
    install: vi.fn<(modId: string) => Promise<{ ok: boolean; error?: string }>>(async () => ({ ok: true })),
    requestQuery: vi.fn(),
}));
vi.mock('@/mods/market/useModMarketStore', () => ({ useModMarketStore: { getState: () => market } }));

type ListedMod = { id: string; enabled?: boolean; sources?: { id: string; claims: string | null }[] };
const mods = vi.hoisted(() => ({
    list: [] as ListedMod[],
    toggleMod: vi.fn(),
    refresh: vi.fn(async () => {}),
    switchModOn: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
}));
vi.mock('@/mods/useModsStore', () => ({ useModsStore: { getState: () => ({ mods: mods.list, toggleMod: mods.toggleMod, refresh: mods.refresh }) } }));
vi.mock('@/mods/market/modSwitch', () => ({ switchModOn: mods.switchModOn }));

const ipc = vi.hoisted(() => ({ assignSourceClaim: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })) }));
vi.mock('@/mods/ipc', () => ipc);

const { installExternalSourceMod: install, useExternalSourceInstalls } = await import('@/components/external-sources/externalSourceInstall');
const TARGET = { sourceId: 'gone', awesome: 'some-source' };
const installExternalSourceMod = (awesome: string, onDownload?: () => void) => install({ ...TARGET, awesome }, onDownload);

// The mods window's search box gets its text on a later turn (the market store loads on demand).
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
    desktop.modSystemEnabled = true;
    desktop.handleToggleCommunityMods.mockReset().mockResolvedValue(true);
    market.install.mockReset().mockResolvedValue({ ok: true });
    market.requestQuery.mockReset();
    mods.switchModOn.mockReset().mockResolvedValue({ ok: true });
    mods.list = [{ id: 'some-source' }];
    mods.refresh.mockClear();
    ipc.assignSourceClaim.mockReset().mockResolvedValue({ ok: true });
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

    it('with the master switch off fails at once: no community mods confirmation, no download', async () => {
        desktop.modSystemEnabled = false;
        const heard: string[] = [];
        expect(await installExternalSourceMod('some-source', () => heard.push('download'))).toEqual({ kind: 'failed', error: 'mod-system-disabled' });
        expect(desktop.handleToggleCommunityMods).not.toHaveBeenCalled();
        expect(market.install).not.toHaveBeenCalled();
        expect(heard).toEqual([]);
        expect(useExternalSourceInstalls.getState().running.has('gone')).toBe(false);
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

    describe('a copy that was on already', () => {
        // Switched on while Folia still carried the source: it runs under its own id and only claims the short one.
        const onWithoutTakeover = (): ListedMod => ({ id: 'some-source', enabled: true, sources: [{ id: 'folium.some-source.main', claims: 'gone' }] });

        it('gets the takeover confirmation, not the switch, and is installed once that is confirmed', async () => {
            mods.list = [onWithoutTakeover()];
            expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'installed', switchedOn: true });
            expect(ipc.assignSourceClaim).toHaveBeenCalledWith('gone', 'some-source');
            expect(mods.switchModOn).not.toHaveBeenCalled();
            expect(mods.refresh).toHaveBeenCalled();
        });

        it('is not installed when the listener declines the takeover, nor when it fails', async () => {
            mods.list = [onWithoutTakeover()];
            ipc.assignSourceClaim.mockResolvedValue({ ok: false, error: 'enable-declined' });
            expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'takeover-declined' });
            ipc.assignSourceClaim.mockResolvedValue({ ok: false, error: 'claim-not-official' });
            expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'failed', error: 'claim-not-official' });
            expect(mods.switchModOn).not.toHaveBeenCalled();
        });

        it('that already holds the source, or is off, goes through the switch as before', async () => {
            mods.list = [{ id: 'some-source', enabled: true, sources: [{ id: 'gone', claims: 'gone' }] }];
            expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'installed', switchedOn: true });
            mods.list = [{ ...onWithoutTakeover(), enabled: false }];
            expect(await installExternalSourceMod('some-source')).toEqual({ kind: 'installed', switchedOn: true });
            expect(mods.switchModOn).toHaveBeenCalledTimes(2);
            expect(ipc.assignSourceClaim).not.toHaveBeenCalled();
        });
    });
});

describe('one install per source at a time', () => {
    it('joins a second ask to the install under way, and says which source is being installed', async () => {
        let finish: (answer: { ok: boolean; error?: string }) => void = () => {};
        market.install.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
        const first = installExternalSourceMod('some-source');
        const second = installExternalSourceMod('some-source');
        expect(useExternalSourceInstalls.getState().running.has('gone')).toBe(true);
        await settle();
        finish({ ok: true });
        expect(await first).toEqual({ kind: 'installed', switchedOn: true });
        expect(await second).toEqual({ kind: 'installed', switchedOn: true });
        expect(market.install).toHaveBeenCalledTimes(1);
        expect(useExternalSourceInstalls.getState().running.has('gone')).toBe(false);
    });

    it('keeps the last failure of a source until it is tried again', async () => {
        market.install.mockResolvedValue({ ok: false, error: 'market-offline:ENOTFOUND' });
        await installExternalSourceMod('some-source');
        expect(useExternalSourceInstalls.getState().failed).toEqual({ gone: 'market-offline:ENOTFOUND' });
        market.install.mockResolvedValue({ ok: true });
        const again = installExternalSourceMod('some-source');
        expect(useExternalSourceInstalls.getState().failed).toEqual({});
        await again;
        expect(useExternalSourceInstalls.getState().failed).toEqual({});
    });
});
