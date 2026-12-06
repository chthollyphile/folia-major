// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/components/qishuiRetiredNotice.test.ts
// The renderer half of the one-time notice that the built-in Qishui source was removed: whether it is owed comes from
// the main process (the web build: never). "Keep the old Qishui" installs the archived `qishui` mod from the market
// and switches it on, and records the answer as kept; when the install fails nothing is recorded or cleared and the
// notice stays open with the reason. Every other way out (SMTC Bridge, Awesome-Folia, closing) records the answer
// as not kept, which clears the sign-in; the first two open the mods window on their search.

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

type ElectronStub = {
    platform?: string;
    checkQishuiRetiredNotice?: () => Promise<{ owed: boolean }>;
    answerQishuiRetiredNotice?: (keepSignIn: boolean) => Promise<{ ok: boolean }>;
};
const setElectron = (stub: ElectronStub | undefined) => {
    (window as unknown as { electron?: ElectronStub }).electron = stub;
};

const load = async () => {
    vi.resetModules();
    return import('@/components/qishui-retired/qishuiRetiredNotice');
};

const answerQishuiRetiredNotice = vi.fn<(keepSignIn: boolean) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));

beforeEach(() => {
    openSettings.mockReset();
    market.install.mockReset().mockResolvedValue({ ok: true });
    market.requestQuery.mockReset();
    mods.switchModOn.mockReset().mockResolvedValue({ ok: true });
    mods.list = [{ id: 'qishui' }];
    answerQishuiRetiredNotice.mockClear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { setElectron(undefined); vi.restoreAllMocks(); });

describe('the Qishui removal notice (renderer)', () => {
    it('is not owed without the desktop bridge', async () => {
        setElectron(undefined);
        const notice = await load();
        await notice.loadQishuiRetiredNotice();
        expect(notice.useQishuiRetiredStore.getState().status).toBe('none');
    });

    it('takes the main process\'s answer, and a failed question as not owed', async () => {
        setElectron({ checkQishuiRetiredNotice: async () => ({ owed: true }) });
        let notice = await load();
        await notice.loadQishuiRetiredNotice();
        expect(notice.useQishuiRetiredStore.getState().status).toBe('owed');

        setElectron({ checkQishuiRetiredNotice: async () => { throw new Error('ipc gone'); } });
        notice = await load();
        await notice.loadQishuiRetiredNotice();
        expect(notice.useQishuiRetiredStore.getState().status).toBe('none');
    });

    it('records nothing when it opens; closing it is the answer "not kept"', async () => {
        setElectron({ answerQishuiRetiredNotice });
        const notice = await load();
        notice.openQishuiRetiredPrompt();
        expect(notice.useQishuiRetiredStore.getState().isOpen).toBe(true);
        expect(answerQishuiRetiredNotice).not.toHaveBeenCalled();
        notice.closeQishuiRetiredPrompt();
        expect(notice.useQishuiRetiredStore.getState()).toMatchObject({ isOpen: false, status: 'none' });
        expect(answerQishuiRetiredNotice).toHaveBeenCalledWith(false);
    });

    it.each([
        ['openQishuiReplacementMod', 'smtc-bridge'],
        ['openAwesomeFoliaMods', '@awesome'],
    ] as const)('%s answers "not kept", closes the notice and opens the mods window searching %s', async (action, query) => {
        setElectron({ answerQishuiRetiredNotice });
        const notice = await load();
        notice.openQishuiRetiredPrompt();
        notice[action]();
        expect(notice.useQishuiRetiredStore.getState().isOpen).toBe(false);
        expect(answerQishuiRetiredNotice).toHaveBeenCalledWith(false);
        expect(openSettings).toHaveBeenCalledWith('options', 'modsWindow');
        await vi.waitFor(() => expect(market.requestQuery).toHaveBeenCalledWith(query));
    });

    it('offers SMTC Bridge on Windows only', async () => {
        const notice = await load();
        setElectron({ platform: 'win32' });
        expect(notice.canUseQishuiReplacementMod()).toBe(true);
        setElectron({ platform: 'darwin' });
        expect(notice.canUseQishuiReplacementMod()).toBe(false);
        setElectron({ platform: 'linux' });
        expect(notice.canUseQishuiReplacementMod()).toBe(false);
    });

    it('keeping the old Qishui installs the archived mod, keeps the sign-in and switches it on', async () => {
        setElectron({ answerQishuiRetiredNotice });
        const notice = await load();
        notice.openQishuiRetiredPrompt();
        await notice.keepOldQishui();
        expect(market.install).toHaveBeenCalledWith('qishui');
        expect(answerQishuiRetiredNotice).toHaveBeenCalledTimes(1);
        expect(answerQishuiRetiredNotice).toHaveBeenCalledWith(true);
        expect(notice.useQishuiRetiredStore.getState()).toMatchObject({ isOpen: false, keeping: false, keepError: null });
        expect(mods.switchModOn).toHaveBeenCalledWith({ id: 'qishui' }, true, mods.toggleMod);
        expect(openSettings).not.toHaveBeenCalled();
    });

    it('a switch-on refused for another reason than the user\'s "no" opens the mods window on it; the sign-in stays', async () => {
        setElectron({ answerQishuiRetiredNotice });
        mods.switchModOn.mockResolvedValueOnce({ ok: false, error: 'enable-declined' });
        let notice = await load();
        await notice.keepOldQishui();
        expect(openSettings).not.toHaveBeenCalled();

        mods.switchModOn.mockResolvedValueOnce({ ok: false, error: 'community-off' });
        notice = await load();
        await notice.keepOldQishui();
        expect(openSettings).toHaveBeenCalledWith('options', 'modsWindow');
        await vi.waitFor(() => expect(market.requestQuery).toHaveBeenCalledWith('qishui'));
        expect(answerQishuiRetiredNotice.mock.calls.every(([keep]) => keep === true)).toBe(true);
    });

    it('when the market does not have it (or the install fails), says why and clears nothing, even when closed after', async () => {
        setElectron({ answerQishuiRetiredNotice });
        market.install.mockResolvedValueOnce({ ok: false, error: 'market-mod-not-found' });
        const notice = await load();
        notice.openQishuiRetiredPrompt();
        await notice.keepOldQishui();
        expect(notice.useQishuiRetiredStore.getState()).toMatchObject({ isOpen: true, keeping: false, keepError: 'market-mod-not-found' });
        expect(mods.switchModOn).not.toHaveBeenCalled();

        notice.closeQishuiRetiredPrompt();
        expect(notice.useQishuiRetiredStore.getState().isOpen).toBe(false);
        notice.openQishuiRetiredPrompt();
        notice.openAwesomeFoliaMods();
        expect(answerQishuiRetiredNotice).not.toHaveBeenCalled();
        expect(openSettings).toHaveBeenCalledWith('options', 'modsWindow');
    });

    it('cannot be closed while the archived mod is being installed', async () => {
        setElectron({ answerQishuiRetiredNotice });
        let finishInstall: (answer: { ok: boolean }) => void = () => {};
        market.install.mockImplementationOnce(() => new Promise((resolve) => { finishInstall = resolve; }));
        const notice = await load();
        notice.openQishuiRetiredPrompt();
        const keeping = notice.keepOldQishui();
        await vi.waitFor(() => expect(market.install).toHaveBeenCalled());
        expect(notice.useQishuiRetiredStore.getState().keeping).toBe(true);
        notice.closeQishuiRetiredPrompt();
        notice.openAwesomeFoliaMods();
        expect(notice.useQishuiRetiredStore.getState().isOpen).toBe(true);
        expect(openSettings).not.toHaveBeenCalled();
        finishInstall({ ok: true });
        await keeping;
        expect(answerQishuiRetiredNotice).toHaveBeenCalledWith(true);
        expect(answerQishuiRetiredNotice).not.toHaveBeenCalledWith(false);
    });
});
