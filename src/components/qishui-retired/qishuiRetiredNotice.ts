import { create } from 'zustand';
import { openSettings } from '../../stores/useSettingsModalStore';

// src/components/qishui-retired/qishuiRetiredNotice.ts
// The one-time notice that the built-in Qishui source was removed (its upstream library was archived). Asked of
// the main process at start (electron/qishuiRetiredNotice.cjs): owed only when a Qishui sign-in is saved on this
// computer and the notice was never answered. The start sequence opens it last. It offers three ways on:
//   - keep the old Qishui: install the archived, officially signed `qishui` mod from the mod market and switch it on.
//     The saved sign-in stays; the archived copy reaches it through the retired row of the trusted table
//     (electron/modSystem/builtinSources.cjs). If the market does not have it or the install fails, the notice says
//     so and stays open; nothing is cleared or recorded for the rest of this run, so it is asked again next start.
//   - SMTC Bridge (Windows only: elsewhere it cannot follow the official Qishui client) or the Awesome-Folia
//     entries: the mods window opens on them.
// Every answer but the first (and closing it) has the main process clear the saved sign-in and device id; any
// answer records the notice as answered, so it is not shown again.

/** The archived, officially signed Qishui source mod in the mod market. */
export const ARCHIVED_QISHUI_MOD_ID = 'qishui';
/** The community mod that follows the official Qishui client through the system's media session (Windows). */
export const QISHUI_REPLACEMENT_MOD_ID = 'smtc-bridge';
/** The mods window's search filter for the Awesome-Folia entries (modsQuery.ts). */
const AWESOME_QUERY = '@awesome';

/** 'unknown' until the main process answered; 'owed' while the notice is to be shown. */
export type QishuiRetiredStatus = 'unknown' | 'owed' | 'none';

interface QishuiRetiredState {
    status: QishuiRetiredStatus;
    isOpen: boolean;
    /** The archived copy is being installed and switched on. */
    keeping: boolean;
    /** Why keeping the old Qishui did not work this run (a mod error code); the sign-in is then left alone. */
    keepError: string | null;
}

export const useQishuiRetiredStore = create<QishuiRetiredState>(() => ({
    status: 'unknown',
    isOpen: false,
    keeping: false,
    keepError: null,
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

/** Whether this system can use SMTC Bridge with the official Qishui client (it reads the Windows media session). */
export const canUseQishuiReplacementMod = (): boolean => (
    typeof window !== 'undefined' && window.electron?.platform === 'win32'
);

export const openQishuiRetiredPrompt = () => {
    useQishuiRetiredStore.setState({ isOpen: true });
};

// Tells the main process the answer: kept (nothing cleared) or not (the saved sign-in and device id go).
const recordAnswer = async (keepSignIn: boolean) => {
    try {
        const answer = await window.electron?.answerQishuiRetiredNotice?.(keepSignIn);
        if (answer && !answer.ok) console.warn('[QishuiRetired] the main process could not record the answer');
    } catch (error) {
        console.warn('[QishuiRetired] recording the answer failed', error);
    }
};

// Closes the notice for this run. Unless keeping the old Qishui failed this run (then the notice is asked again next
// start and nothing is cleared), closing counts as the answer "not kept".
const finish = () => {
    const { keeping, keepError } = useQishuiRetiredStore.getState();
    if (keeping) return false;
    useQishuiRetiredStore.setState({ isOpen: false, status: 'none' });
    if (keepError === null) void recordAnswer(false);
    return true;
};

/** Closes the notice (the X, Escape, the backdrop, the close button). */
export const closeQishuiRetiredPrompt = () => {
    finish();
};

// Opens the mods window (over Settings → Mods) with this search in its box, as the palette's mods commands do.
const openModsWindowOn = (query: string) => {
    void import('../../mods/market/useModMarketStore').then(({ useModMarketStore }) => {
        useModMarketStore.getState().requestQuery(query);
    });
    openSettings('options', 'modsWindow');
};

/** The mods window, on the SMTC Bridge mod. */
export const openQishuiReplacementMod = () => {
    if (finish()) openModsWindowOn(QISHUI_REPLACEMENT_MOD_ID);
};

/** The mods window, on the Awesome-Folia entries. */
export const openAwesomeFoliaMods = () => {
    if (finish()) openModsWindowOn(AWESOME_QUERY);
};

/**
 * Keeps the old Qishui: installs the archived copy from the mod market and switches it on (the main process asks
 * the user to confirm, and the confirmation names the takeover of Qishui's sign-in). Installed, the answer is
 * recorded as kept, whatever the switch then says. Not installed, the notice stays open with the reason.
 */
export const keepOldQishui = async (): Promise<void> => {
    if (useQishuiRetiredStore.getState().keeping) return;
    useQishuiRetiredStore.setState({ keeping: true, keepError: null });
    let installed: { ok: boolean; error?: string };
    try {
        const { useModMarketStore } = await import('../../mods/market/useModMarketStore');
        installed = await useModMarketStore.getState().install(ARCHIVED_QISHUI_MOD_ID);
    } catch (error) {
        console.warn('[QishuiRetired] installing the archived Qishui mod failed', error);
        installed = { ok: false, error: 'install-failed' };
    }
    if (!installed.ok) {
        console.warn(`[QishuiRetired] the archived Qishui mod was not installed (${installed.error ?? 'unknown'}); the sign-in is kept for now`);
        useQishuiRetiredStore.setState({ keeping: false, keepError: installed.error ?? 'install-failed' });
        return;
    }
    console.info('[QishuiRetired] the archived Qishui mod was installed; the sign-in is kept');
    await recordAnswer(true);
    useQishuiRetiredStore.setState({ keeping: false, isOpen: false, status: 'none' });

    // New files land disabled: switch it on as the mods window does after an install. A refusal other than the
    // user's own "no" opens the mods window on it, where the reason shows.
    try {
        const [{ useModsStore }, { switchModOn }] = await Promise.all([
            import('../../mods/useModsStore'),
            import('../../mods/market/modSwitch'),
        ]);
        const mod = useModsStore.getState().mods.find((entry) => entry.id === ARCHIVED_QISHUI_MOD_ID);
        const enabled = mod ? await switchModOn(mod, true, useModsStore.getState().toggleMod) : { ok: false, error: 'mod-not-found' };
        if (!enabled.ok && enabled.error !== 'enable-declined') {
            console.warn(`[QishuiRetired] the archived Qishui mod was not switched on (${enabled.error ?? 'unknown'})`);
            openModsWindowOn(ARCHIVED_QISHUI_MOD_ID);
        }
    } catch (error) {
        console.warn('[QishuiRetired] switching the archived Qishui mod on failed', error);
        openModsWindowOn(ARCHIVED_QISHUI_MOD_ID);
    }
};
