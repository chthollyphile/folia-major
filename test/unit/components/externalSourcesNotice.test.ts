// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/components/externalSourcesNotice.test.ts
// The notice for a source Folia no longer ships (externalSourcesNotice.ts, externalSourceUsage.ts): owed only for an
// external row that names an Awesome-Folia entry, that no mod holds and no installed mod replaces, that this computer
// used before (its page store, beyond an anonymous session when it was used only for matching; a recorded 'enabled',
// the platform chosen last, songs in the kept queue) and whose notice was never answered; never with the mod system
// off. Three ways on: remove clears what the source left through "clear data" and records the answer once anything was
// cleared (declined: as it was; failed: open with the reason), forgets the platform chosen last when it was this one,
// does nothing while its mod installs, and clears nothing when a mod holds the source by now; download the recommended
// mod records the answer when it installs and keeps the notice open with the reason when it does not; find more closes
// it (recorded as closed) and opens the mods window on the source mods. Closing ("got it") records it unless an install or a removal failed this
// run or an install is under way (then the install records its own result and says it in a toast). A failure reported
// by the start prompt opens the same notice.

const ipc = vi.hoisted(() => ({ getSourceStates: vi.fn(), listMods: vi.fn() }));
vi.mock('@/mods/ipc', () => ipc);

const db = vi.hoisted(() => ({ getFromCache: vi.fn<(key: string) => Promise<unknown>>(async () => null) }));
vi.mock('@/services/db', () => db);

const install = vi.hoisted(() => ({
    installExternalSourceMod: vi.fn<(target: { sourceId: string; awesome: string }) => Promise<{ kind: string; error?: string; switchedOn?: boolean }>>(async () => ({ kind: 'installed', switchedOn: true })),
    openModsWindowOn: vi.fn(),
    SOURCE_MODS_QUERY: '@source',
    // The sources whose mod is being installed, whoever started it (here: "Settings → Sources").
    running: new Set<string>(),
    useExternalSourceInstalls: { getState: () => ({ running: install.running, failed: {} }) },
}));
vi.mock('@/components/external-sources/externalSourceInstall', () => install);

const switches = vi.hoisted(() => ({
    clearSourceData: vi.fn<(sourceId: string) => Promise<{ ok: boolean; error?: string }>>(async () => ({ ok: true })),
}));
vi.mock('@/mods/runtime/sourceSwitches', () => switches);

const ANSWERS_KEY = 'folia_external_source_notices';

const statesAnswer = (more: Record<string, unknown> = {}) => ({
    states: {},
    sources: [],
    hasSourceMods: false,
    sourcesOnboarding: false,
    externalSources: { gone: { awesome: 'gone-mod' } },
    ...more,
});

const load = async () => {
    vi.resetModules();
    const notice = await import('@/components/external-sources/externalSourcesNotice');
    const usage = await import('@/components/external-sources/externalSourceUsage');
    const { useDesktopSettingsStore } = await import('@/stores/useDesktopSettingsStore');
    const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');
    return { notice, usage, useDesktopSettingsStore, useStatusMessageStore };
};

const owedFor = async (answer = statesAnswer()) => {
    ipc.getSourceStates.mockResolvedValue(answer);
    const loaded = await load();
    await loaded.notice.loadExternalSourcesNotice();
    return loaded;
};

beforeEach(() => {
    localStorage.clear();
    ipc.getSourceStates.mockReset();
    ipc.listMods.mockReset().mockResolvedValue({ mods: [], startSkipped: false });
    db.getFromCache.mockReset().mockResolvedValue(null);
    install.installExternalSourceMod.mockReset().mockResolvedValue({ kind: 'installed', switchedOn: true });
    install.openModsWindowOn.mockReset();
    install.running.clear();
    switches.clearSourceData.mockReset().mockResolvedValue({ ok: true });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('who is told', () => {
    it('nobody on a computer the source never ran on (a fresh install)', async () => {
        const { notice } = await owedFor();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ status: 'none', items: [] });
        expect(db.getFromCache).toHaveBeenCalledWith('last_queue');
    });

    it('someone whose page store has the source\'s keys, its sign-in or the session it opened', async () => {
        localStorage.setItem('online_provider:gone:cookie', 'x');
        const { notice } = await owedFor();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({
            status: 'owed', items: [{ sourceId: 'gone', awesome: 'gone-mod', reason: 'used' }],
        });
    });

    it('someone who switched it on, chose it, or had its songs in the queue; a recorded "matching" alone is not use', async () => {
        let loaded = await owedFor(statesAnswer({ states: { gone: 'enabled' } }));
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('owed');

        loaded = await owedFor(statesAnswer({ states: { gone: 'matching' } }));
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('none');

        localStorage.setItem('active_online_provider_id', 'gone');
        loaded = await owedFor();
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('owed');
        localStorage.removeItem('active_online_provider_id');

        db.getFromCache.mockResolvedValue([{ id: 1, providerId: 'kept' }, { id: 2, providerId: 'gone' }]);
        loaded = await owedFor();
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('owed');
    });

    it('someone who used it only for matching when it was signed in; its anonymous session alone is not use', async () => {
        localStorage.setItem('online_provider:gone:anonymous_cookie', 'x');
        let loaded = await owedFor(statesAnswer({ states: { gone: 'matching' } }));
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('none');

        localStorage.setItem('online_provider:gone:cookie', 'x');
        loaded = await owedFor(statesAnswer({ states: { gone: 'matching' } }));
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('owed');
    });

    it('someone upgraded from a Folia that recorded no state: every key of the page store counts', async () => {
        localStorage.setItem('online_provider:gone:anonymous_cookie', 'x');
        const { notice } = await owedFor();
        expect(notice.useExternalSourcesNoticeStore.getState().status).toBe('owed');
    });

    it('nobody while a mod holds the source, or waits to take it over', async () => {
        localStorage.setItem('online_provider:gone:cookie', 'x');
        const { notice } = await owedFor(statesAnswer({ sources: [{ sourceId: 'gone', modId: 'gone-mod', tier: 'user', takeover: true }] }));
        expect(notice.useExternalSourcesNoticeStore.getState().status).toBe('none');
    });

    it('nobody with its replacement installed but holding no row: on without the takeover, kept off by the community mods switch, or skipped this start', async () => {
        localStorage.setItem('online_provider:gone:cookie', 'x');
        const installed = async (mod: Record<string, unknown>) => {
            ipc.listMods.mockResolvedValue({ mods: [{ id: 'other', enabled: true, sources: [] }, mod], startSkipped: false });
            return (await owedFor()).notice.useExternalSourcesNoticeStore.getState().status;
        };
        // On, under its own id: its claim is listed.
        expect(await installed({ id: 'gone-mod', enabled: true, status: 'loaded', sources: [{ id: 'folium.gone-mod.main', claims: 'gone' }] })).toBe('none');
        // Another mod of the same claim.
        expect(await installed({ id: 'fork', enabled: true, status: 'loaded', sources: [{ id: 'folium.fork.main', claims: 'gone' }] })).toBe('none');
        // Not run (community mods off, a start without mods): no sources listed, found by the entry's id.
        expect(await installed({ id: 'gone-mod', enabled: true, status: 'error', error: 'community-off', sources: [] })).toBe('none');
        expect(await installed({ id: 'gone-mod', enabled: true, status: 'skipped', sources: [] })).toBe('none');
        // An unrelated mod is no replacement.
        ipc.listMods.mockResolvedValue({ mods: [{ id: 'other', enabled: true, sources: [{ id: 'folium.other.x', claims: 'else' }] }], startSkipped: false });
        expect((await owedFor()).notice.useExternalSourcesNoticeStore.getState().status).toBe('owed');
    });

    it('nobody for a row that names no Awesome-Folia entry, once answered, or with the mod system off', async () => {
        localStorage.setItem('online_provider:gone:cookie', 'x');
        let loaded = await owedFor(statesAnswer({ externalSources: { gone: { awesome: null } } }));
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('none');

        localStorage.setItem(ANSWERS_KEY, JSON.stringify({ gone: 'closed' }));
        loaded = await owedFor();
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('none');
        localStorage.removeItem(ANSWERS_KEY);

        ipc.getSourceStates.mockClear().mockResolvedValue(statesAnswer());
        loaded = await load();
        loaded.useDesktopSettingsStore.setState({ modSystemEnabled: false });
        await loaded.notice.loadExternalSourcesNotice();
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().status).toBe('none');
        expect(ipc.getSourceStates).not.toHaveBeenCalled();
    });

    it('nobody when the main process cannot be asked', async () => {
        ipc.getSourceStates.mockRejectedValue(new Error('ipc gone'));
        const { notice } = await load();
        await notice.loadExternalSourcesNotice();
        expect(notice.useExternalSourcesNoticeStore.getState().status).toBe('none');
    });
});

describe('the answers', () => {
    const answers = () => JSON.parse(localStorage.getItem(ANSWERS_KEY) ?? '{}');
    const owedNotice = async () => {
        localStorage.setItem('online_provider:gone:cookie', 'x');
        const { notice } = await owedFor();
        notice.openExternalSourcesPrompt();
        return notice;
    };

    it('installing records it and closes the notice', async () => {
        const notice = await owedNotice();
        await notice.installFromExternalSourcesPrompt();
        expect(install.installExternalSourceMod).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'gone', awesome: 'gone-mod' }));
        expect(answers()).toEqual({ gone: 'installed' });
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [] });
    });

    it('a failed install keeps it open with the reason; closing it then records nothing, so the next start asks again', async () => {
        install.installExternalSourceMod.mockResolvedValue({ kind: 'failed', error: 'market-release-unreachable:market-timeout' });
        const notice = await owedNotice();
        await notice.installFromExternalSourcesPrompt();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, installing: false, error: 'market-release-unreachable:market-timeout' });
        notice.closeExternalSourcesPrompt();
        expect(answers()).toEqual({});
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none' });
    });

    it('community mods left off: nothing installed, the notice as it was', async () => {
        install.installExternalSourceMod.mockResolvedValue({ kind: 'declined' });
        const notice = await owedNotice();
        await notice.installFromExternalSourcesPrompt();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, installing: false, error: null });
        expect(answers()).toEqual({});
    });

    it('a declined takeover of a copy already on: nothing recorded, the notice as it was', async () => {
        install.installExternalSourceMod.mockResolvedValue({ kind: 'takeover-declined' });
        const notice = await owedNotice();
        await notice.installFromExternalSourcesPrompt();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, installing: false, error: null });
        expect(answers()).toEqual({});
    });

    it('closed while it installs: it goes out of sight, the install records its own result and says it in a toast', async () => {
        let finish: (outcome: { kind: string; error?: string; switchedOn?: boolean }) => void = () => {};
        install.installExternalSourceMod.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
        localStorage.setItem('online_provider:gone:cookie', 'x');
        let loaded = await owedFor();
        loaded.notice.openExternalSourcesPrompt();
        let installing = loaded.notice.installFromExternalSourcesPrompt();
        expect(loaded.notice.useExternalSourcesNoticeStore.getState().installing).toBe(true);
        loaded.notice.closeExternalSourcesPrompt();
        expect(loaded.notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [] });
        expect(answers()).toEqual({});
        finish({ kind: 'installed', switchedOn: true });
        await installing;
        expect(answers()).toEqual({ gone: 'installed' });
        expect(loaded.useStatusMessageStore.getState().message).toMatchObject({ type: 'success' });

        // A failure records nothing, so the next start asks again; the toast says why.
        localStorage.removeItem(ANSWERS_KEY);
        loaded = await owedFor();
        loaded.notice.openExternalSourcesPrompt();
        installing = loaded.notice.installFromExternalSourcesPrompt();
        loaded.notice.closeExternalSourcesPrompt();
        finish({ kind: 'failed', error: 'market-release-unreachable:market-timeout' });
        await installing;
        expect(answers()).toEqual({});
        expect(loaded.useStatusMessageStore.getState().message).toMatchObject({ type: 'error' });
        expect(loaded.notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [] });
    });

    it('closing without trying records it', async () => {
        const notice = await owedNotice();
        notice.closeExternalSourcesPrompt();
        expect(answers()).toEqual({ gone: 'closed' });
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [] });
    });

    it('find more: closes it as closing does and opens the mods window on the source mods', async () => {
        let notice = await owedNotice();
        notice.openExternalSourceMarket();
        expect(install.openModsWindowOn).toHaveBeenLastCalledWith('@source');
        expect(answers()).toEqual({ gone: 'closed' });
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [] });

        // After a failed install it still closes and opens the source mods, but records nothing.
        localStorage.removeItem(ANSWERS_KEY);
        install.installExternalSourceMod.mockResolvedValue({ kind: 'failed', error: 'market-mod-not-found' });
        notice = await owedNotice();
        await notice.installFromExternalSourcesPrompt();
        notice.openExternalSourceMarket();
        expect(install.openModsWindowOn).toHaveBeenLastCalledWith('@source');
        expect(answers()).toEqual({});
        expect(notice.useExternalSourcesNoticeStore.getState().isOpen).toBe(false);
    });

    it('remove: clears the source\'s data, records it and says so', async () => {
        const notice = await owedNotice();
        const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');
        await notice.removeFromExternalSourcesPrompt();
        expect(switches.clearSourceData).toHaveBeenCalledWith('gone');
        expect(answers()).toEqual({ gone: 'removed' });
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [], removing: false });
        expect(useStatusMessageStore.getState().message).toMatchObject({ type: 'success' });
    });

    it('remove: a partial clear still counts, and says it was partial', async () => {
        switches.clearSourceData.mockResolvedValue({ ok: false, error: 'clear-partial' });
        const notice = await owedNotice();
        const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');
        await notice.removeFromExternalSourcesPrompt();
        expect(answers()).toEqual({ gone: 'removed' });
        expect(useStatusMessageStore.getState().message).toMatchObject({ type: 'info' });
    });

    it('remove: declined in the main process leaves the notice as it was', async () => {
        switches.clearSourceData.mockResolvedValue({ ok: false, error: 'clear-declined' });
        const notice = await owedNotice();
        await notice.removeFromExternalSourcesPrompt();
        expect(answers()).toEqual({});
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, removing: false, removeError: null });
        // Closing then records it as closed, as before.
        notice.closeExternalSourcesPrompt();
        expect(answers()).toEqual({ gone: 'closed' });
    });

    it('remove: a failure keeps it open with the reason; closing then records nothing', async () => {
        switches.clearSourceData.mockResolvedValue({ ok: false, error: 'source-not-found' });
        let notice = await owedNotice();
        await notice.removeFromExternalSourcesPrompt();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, removing: false, removeError: 'source-not-found' });
        notice.closeExternalSourcesPrompt();
        expect(answers()).toEqual({});

        // A throw is a failure too.
        switches.clearSourceData.mockRejectedValue(new Error('ipc gone'));
        notice = await owedNotice();
        await notice.removeFromExternalSourcesPrompt();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, removeError: 'clear-failed' });
    });

    it('while it removes, nothing else is answered and it cannot be closed', async () => {
        let finish: (answer: { ok: boolean; error?: string }) => void = () => {};
        switches.clearSourceData.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
        const notice = await owedNotice();
        const removing = notice.removeFromExternalSourcesPrompt();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(notice.useExternalSourcesNoticeStore.getState().removing).toBe(true);
        notice.closeExternalSourcesPrompt();
        notice.openExternalSourceMarket();
        await notice.installFromExternalSourcesPrompt();
        expect(notice.useExternalSourcesNoticeStore.getState().isOpen).toBe(true);
        expect(install.installExternalSourceMod).not.toHaveBeenCalled();
        expect(install.openModsWindowOn).not.toHaveBeenCalled();
        finish({ ok: true });
        await removing;
        expect(answers()).toEqual({ gone: 'removed' });
    });

    it('remove: the platform chosen last, if it was this one, is chosen no more; another choice stays', async () => {
        localStorage.setItem('active_online_provider_id', 'gone');
        let notice = await owedNotice();
        let { useOnlineProviderAccountStore } = await import('@/stores/useOnlineProviderAccountStore');
        expect(useOnlineProviderAccountStore.getState().chosenProviderId).toBe('gone');
        await notice.removeFromExternalSourcesPrompt();
        expect(useOnlineProviderAccountStore.getState().chosenProviderId).toBe('');
        expect(localStorage.getItem('active_online_provider_id') ?? '').toBe('');

        localStorage.removeItem(ANSWERS_KEY);
        localStorage.setItem('active_online_provider_id', 'kept');
        notice = await owedNotice();
        ({ useOnlineProviderAccountStore } = await import('@/stores/useOnlineProviderAccountStore'));
        await notice.removeFromExternalSourcesPrompt();
        expect(answers()).toEqual({ gone: 'removed' });
        expect(useOnlineProviderAccountStore.getState().chosenProviderId).toBe('kept');
        expect(localStorage.getItem('active_online_provider_id')).toBe('kept');

        // Declined: the choice stays.
        localStorage.removeItem(ANSWERS_KEY);
        localStorage.setItem('active_online_provider_id', 'gone');
        switches.clearSourceData.mockResolvedValue({ ok: false, error: 'clear-declined' });
        notice = await owedNotice();
        ({ useOnlineProviderAccountStore } = await import('@/stores/useOnlineProviderAccountStore'));
        await notice.removeFromExternalSourcesPrompt();
        expect(useOnlineProviderAccountStore.getState().chosenProviderId).toBe('gone');
    });

    it('remove: nothing while the source\'s mod is being installed from elsewhere', async () => {
        const notice = await owedNotice();
        install.running.add('gone');
        await notice.removeFromExternalSourcesPrompt();
        expect(switches.clearSourceData).not.toHaveBeenCalled();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, removing: false, removeError: null });
        expect(answers()).toEqual({});
        // Once it is done (and still nothing holds the source), it can be removed.
        install.running.delete('gone');
        await notice.removeFromExternalSourcesPrompt();
        expect(switches.clearSourceData).toHaveBeenCalledWith('gone');
    });

    it('remove: a mod that holds the source by now keeps it; nothing is cleared and the notice for it is done', async () => {
        const notice = await owedNotice();
        // Installed meanwhile (the mods window): a row has the id now.
        ipc.getSourceStates.mockResolvedValue(statesAnswer({ sources: [{ sourceId: 'gone', modId: 'gone-mod', tier: 'user', takeover: true }] }));
        await notice.removeFromExternalSourcesPrompt();
        expect(switches.clearSourceData).not.toHaveBeenCalled();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: false, status: 'none', items: [], removing: false });
        expect(answers()).toEqual({});

        // Installed but not running (community mods off): found in the mod list.
        ipc.getSourceStates.mockResolvedValue(statesAnswer());
        const again = await owedNotice();
        ipc.listMods.mockResolvedValue({ mods: [{ id: 'gone-mod', enabled: false, sources: [] }], startSkipped: false });
        await again.removeFromExternalSourcesPrompt();
        expect(switches.clearSourceData).not.toHaveBeenCalled();
        expect(again.useExternalSourcesNoticeStore.getState().items).toEqual([]);
    });

    it('remove: when who holds the source cannot be read again, nothing is cleared and it stays open with a reason', async () => {
        const notice = await owedNotice();
        ipc.getSourceStates.mockRejectedValue(new Error('ipc gone'));
        await notice.removeFromExternalSourcesPrompt();
        expect(switches.clearSourceData).not.toHaveBeenCalled();
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({ isOpen: true, removing: false, removeError: 'clear-failed' });
    });
});

describe('a failure reported by the start prompt', () => {
    it('owes the notice with the reason, on a computer that never used the source', async () => {
        const { notice } = await owedFor();
        notice.reportExternalSourceInstallFailure('gone', 'gone-mod', 'market-offline:ENOTFOUND');
        expect(notice.useExternalSourcesNoticeStore.getState()).toMatchObject({
            status: 'owed', error: 'market-offline:ENOTFOUND', items: [{ sourceId: 'gone', awesome: 'gone-mod', reason: 'onboarding' }],
        });
    });
});

describe('externalSourcesFooterHint', () => {
    it('promises another reminder only for an item from use that failed', async () => {
        const { externalSourcesFooterHint } = await import('../../../src/components/external-sources/externalSourcesNotice');
        expect(externalSourcesFooterHint({ installing: true, failed: false, reason: 'used' })).toBe('externalSources.closeWhileInstallingHint');
        expect(externalSourcesFooterHint({ installing: false, failed: true, reason: 'used' })).toBe('externalSources.askAgainHint');
        expect(externalSourcesFooterHint({ installing: false, failed: true, reason: 'onboarding' })).toBe('externalSources.laterHint');
        expect(externalSourcesFooterHint({ installing: false, failed: false, reason: 'used' })).toBe('externalSources.laterHint');
    });
});
