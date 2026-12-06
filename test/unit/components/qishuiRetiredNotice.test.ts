// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/components/qishuiRetiredNotice.test.ts
// The renderer half of the one-time notice that the built-in Qishui source was removed: whether it is owed comes from
// the main process (the web build: never); opening it has the main process record it and clear the sign-in; its two
// buttons open the mods window with the search that shows SMTC Bridge or the Awesome-Folia entries.

const openSettings = vi.hoisted(() => vi.fn());
vi.mock('@/stores/useSettingsModalStore', () => ({ openSettings }));

type ElectronStub = {
    checkQishuiRetiredNotice?: () => Promise<{ owed: boolean }>;
    markQishuiRetiredNoticeShown?: () => Promise<{ ok: boolean }>;
};
const setElectron = (stub: ElectronStub | undefined) => {
    (window as unknown as { electron?: ElectronStub }).electron = stub;
};

const load = async () => {
    vi.resetModules();
    return import('@/components/qishui-retired/qishuiRetiredNotice');
};

beforeEach(() => { openSettings.mockReset(); });
afterEach(() => { setElectron(undefined); vi.restoreAllMocks(); });

describe('the Qishui removal notice (renderer)', () => {
    it('is not owed without the desktop bridge', async () => {
        setElectron(undefined);
        const notice = await load();
        await notice.loadQishuiRetiredNotice();
        expect(notice.useQishuiRetiredStore.getState().status).toBe('none');
    });

    it('takes the main process\'s answer, and a failed question as not owed', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        setElectron({ checkQishuiRetiredNotice: async () => ({ owed: true }) });
        let notice = await load();
        await notice.loadQishuiRetiredNotice();
        expect(notice.useQishuiRetiredStore.getState().status).toBe('owed');

        vi.spyOn(console, 'warn').mockImplementation(() => {});
        setElectron({ checkQishuiRetiredNotice: async () => { throw new Error('ipc gone'); } });
        notice = await load();
        await notice.loadQishuiRetiredNotice();
        expect(notice.useQishuiRetiredStore.getState().status).toBe('none');
    });

    it('records the notice as shown when it opens, and is done once closed', async () => {
        const markQishuiRetiredNoticeShown = vi.fn(async () => ({ ok: true }));
        setElectron({ checkQishuiRetiredNotice: async () => ({ owed: true }), markQishuiRetiredNoticeShown });
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const notice = await load();
        await notice.loadQishuiRetiredNotice();
        notice.openQishuiRetiredPrompt();
        expect(notice.useQishuiRetiredStore.getState().isOpen).toBe(true);
        expect(markQishuiRetiredNoticeShown).toHaveBeenCalledTimes(1);
        notice.closeQishuiRetiredPrompt();
        expect(notice.useQishuiRetiredStore.getState()).toMatchObject({ isOpen: false, status: 'none' });
    });

    it.each([
        ['openQishuiReplacementMod', 'smtc-bridge'],
        ['openAwesomeFoliaMods', '@awesome'],
    ] as const)('%s closes the notice and opens the mods window searching %s', async (action, query) => {
        setElectron({ markQishuiRetiredNoticeShown: async () => ({ ok: true }) });
        const notice = await load();
        const { useModMarketStore } = await import('@/mods/market/useModMarketStore');
        notice.openQishuiRetiredPrompt();
        notice[action]();
        expect(notice.useQishuiRetiredStore.getState().isOpen).toBe(false);
        expect(openSettings).toHaveBeenCalledWith('options', 'modsWindow');
        await vi.waitFor(() => expect(useModMarketStore.getState().requestedQuery).toBe(query));
    });
});
