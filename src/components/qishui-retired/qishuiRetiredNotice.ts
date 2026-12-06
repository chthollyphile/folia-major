import { create } from 'zustand';
import { openSettings } from '../../stores/useSettingsModalStore';

// src/components/qishui-retired/qishuiRetiredNotice.ts
// The one-time notice that the built-in Qishui source was removed (its upstream library was archived). Asked of
// the main process at start (electron/qishuiRetiredNotice.cjs): owed only when a Qishui sign-in is saved on this
// computer and the notice was never shown. The start sequence opens it last; once it is up, the main process records
// it as shown and clears the saved sign-in and device id, so it is never shown again. Its two buttons open the mods
// window on the SMTC Bridge mod or on the Awesome-Folia entries.

/** The community mod that follows the official Qishui client through the system's media session. */
export const QISHUI_REPLACEMENT_MOD_ID = 'smtc-bridge';
/** The mods window's search filter for the Awesome-Folia entries (modsQuery.ts). */
const AWESOME_QUERY = '@awesome';

/** 'unknown' until the main process answered; 'owed' while the notice is to be shown. */
export type QishuiRetiredStatus = 'unknown' | 'owed' | 'none';

interface QishuiRetiredState {
    status: QishuiRetiredStatus;
    isOpen: boolean;
}

export const useQishuiRetiredStore = create<QishuiRetiredState>(() => ({
    status: 'unknown',
    isOpen: false,
}));

let checking: Promise<void> | null = null;

/** Asks the main process once per run whether the notice is owed (the web build: never). Never rejects. */
export const loadQishuiRetiredNotice = (): Promise<void> => {
    checking ??= (async () => {
        const check = typeof window === 'undefined' ? undefined : window.electron?.checkQishuiRetiredNotice;
        if (!check) {
            useQishuiRetiredStore.setState({ status: 'none' });
            return;
        }
        const { owed } = await check();
        useQishuiRetiredStore.setState({ status: owed ? 'owed' : 'none' });
        if (owed) console.info('[QishuiRetired] a Qishui sign-in is saved: the notice is owed');
    })().catch((error: unknown) => {
        console.warn('[QishuiRetired] asking whether the notice is owed failed', error);
        useQishuiRetiredStore.setState({ status: 'none' });
    });
    return checking;
};

/** Shows the notice and has the main process record it and clear the saved Qishui sign-in. */
export const openQishuiRetiredPrompt = () => {
    useQishuiRetiredStore.setState({ isOpen: true });
    void (async () => {
        try {
            const answer = await window.electron?.markQishuiRetiredNoticeShown?.();
            if (answer && !answer.ok) console.warn('[QishuiRetired] the main process could not clear the saved Qishui sign-in');
        } catch (error) {
            console.warn('[QishuiRetired] recording the notice as shown failed', error);
        }
    })();
};

export const closeQishuiRetiredPrompt = () => {
    useQishuiRetiredStore.setState({ isOpen: false, status: 'none' });
};

// Opens the mods window (over Settings → Mods) with this search in its box, as the palette's mods commands do.
const openModsWindowOn = (query: string) => {
    closeQishuiRetiredPrompt();
    void import('../../mods/market/useModMarketStore').then(({ useModMarketStore }) => {
        useModMarketStore.getState().requestQuery(query);
    });
    openSettings('options', 'modsWindow');
};

/** The mods window, on the SMTC Bridge mod. */
export const openQishuiReplacementMod = () => openModsWindowOn(QISHUI_REPLACEMENT_MOD_ID);

/** The mods window, on the Awesome-Folia entries. */
export const openAwesomeFoliaMods = () => openModsWindowOn(AWESOME_QUERY);
