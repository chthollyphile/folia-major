import { create } from 'zustand';
import i18n from '../../i18n/config';
import { getSourceStates, listMods } from '../../mods/ipc';
import { translateModError } from '../../mods/manager/modErrors';
import type { ModRuntimeInfo } from '../../mods/types';
import { getStoredString, setStoredString } from '../../stores/storagePrimitives';
import { useDesktopSettingsStore } from '../../stores/useDesktopSettingsStore';
import { useOnlineProviderAccountStore } from '../../stores/useOnlineProviderAccountStore';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { heldByRow, replacementInstalled } from './externalSourceHolders';
import { installExternalSourceMod, openModsWindowOn, SOURCE_MODS_QUERY, useExternalSourceInstalls } from './externalSourceInstall';
import { externalSourceName } from './externalSourceName';
import { hasUsedExternalSource, readExternalSourceTraces } from './externalSourceUsage';

// src/components/external-sources/externalSourcesNotice.ts
// The notice for a source Folia no longer ships whose replacement is a community-maintained third-party source mod
// (the trusted table's external rows: `externalSources` of the source states answer, electron/modSystem/builtinSources.cjs).
// Driven by that table, not by any platform's name. It is owed for a source when
//   - this computer used it before (externalSourceUsage.ts), and
//   - no mod holds it now (externalSourceHolders.ts), and
//   - the notice for it was never answered (ANSWERS_KEY), and the mod system is on (else nothing could be installed).
// The start sequence opens it last (useStartupExperienceGate.ts). It offers three ways on, as the Qishui notice does:
//   - Remove (only to one who used it): "clear data" of the source (sourceSwitches.ts clearSourceData, the path of
//     "Settings → Sources"): the main process lists what goes and asks, then removes what the copy Folia shipped left
//     there (its old data and mod folders, modSystem.cjs describeSourceData), and this window's keys of it go
//     (`online_provider:<id>:*`, `online_provider_<id>_*`, in localStorage and the cache tables). Its songs in lists
//     stay; the platform chosen last, if it was this one, is chosen no more. Cleared, even in part, the answer is
//     recorded; declined, the notice stays as it was; failed, it stays with the reason and nothing is recorded for the
//     rest of this run. Who holds the source is read again first: a mod that took it meanwhile (installed from the
//     mods window or "Settings → Sources") keeps its data, and the notice for it is done. Not while its mod installs.
//   - Download the recommended mod: externalSourceInstall.ts (community mods switch, the Awesome-Folia release, the
//     takeover confirmation). Installed, the answer is recorded. Not installed, the notice says why and stays open;
//     nothing is recorded for the rest of this run, so it is asked again next start. Closed while it installs, the
//     install goes on: its result is recorded the same way and said in a toast.
//   - Find more in the mod market: closes the notice (recorded as closed) and opens the mods window on the source mods.
// Closing it otherwise ("got it", the X) counts as answered too, unless an install or a removal failed this run, or an
// install is under way; "Settings → Sources" keeps offering the install of a source nothing holds.
// The start prompt's sources page uses the same notice to report a source ticked there that could not be installed
// (reportExternalSourceInstallFailure).

/** Where the answers are kept: source id -> how its notice was answered. */
export const EXTERNAL_SOURCE_NOTICE_ANSWERS_KEY = 'folia_external_source_notices';

type NoticeAnswer = 'installed' | 'removed' | 'closed';

/** One source the notice is about. */
export interface ExternalSourceNoticeItem {
    sourceId: string;
    /** Its replacement's Awesome-Folia entry id. */
    awesome: string;
    /** 'used': this computer used it before; 'onboarding': ticked on the start prompt, and the install failed. */
    reason: 'used' | 'onboarding';
}

/**
 * The i18n key of the line under the notice. After a failure only an item from use comes back on the next launch (it
 * records no answer and is still used); one the start prompt could not install does not, since nothing on this
 * computer says it was used, so that one points at Settings → Sources like an untouched notice does.
 */
export const externalSourcesFooterHint = (
    { installing, failed, reason }: { installing: boolean; failed: boolean; reason: ExternalSourceNoticeItem['reason'] | null },
): string => {
    if (installing) return 'externalSources.closeWhileInstallingHint';
    if (failed && reason === 'used') return 'externalSources.askAgainHint';
    return 'externalSources.laterHint';
};

/** 'unknown' until checked; 'owed' while a source waits for the notice. */
export type ExternalSourcesNoticeStatus = 'unknown' | 'owed' | 'none';

interface ExternalSourcesNoticeState {
    status: ExternalSourcesNoticeStatus;
    /** The sources the notice is owed for; the first is the one shown. */
    items: readonly ExternalSourceNoticeItem[];
    isOpen: boolean;
    /** The first item's mod is being installed. */
    installing: boolean;
    /** Why the first item's install did not work this run (a mod error code); null when it was not tried or worked. */
    error: string | null;
    /** The first item's data is being cleared ("remove"): nothing else may be answered, and it cannot be closed. */
    removing: boolean;
    /** Why clearing the first item's data did not work this run (a source error code); null when not tried or done. */
    removeError: string | null;
}

export const useExternalSourcesNoticeStore = create<ExternalSourcesNoticeState>(() => ({
    status: 'unknown',
    items: [],
    isOpen: false,
    installing: false,
    error: null,
    removing: false,
    removeError: null,
}));

const readAnswers = (): Record<string, NoticeAnswer> => {
    try {
        const parsed: unknown = JSON.parse(getStoredString(EXTERNAL_SOURCE_NOTICE_ANSWERS_KEY, '{}'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, NoticeAnswer> : {};
    } catch {
        return {};
    }
};

const recordAnswer = (sourceId: string, answer: NoticeAnswer) => {
    setStoredString(EXTERNAL_SOURCE_NOTICE_ANSWERS_KEY, JSON.stringify({ ...readAnswers(), [sourceId]: answer }));
    console.info(`[ExternalSources] the notice for ${sourceId} was answered: ${answer}`);
};

/** Puts `item` in the queue unless one for its source is there already. */
const enqueue = (item: ExternalSourceNoticeItem) => {
    const { items } = useExternalSourcesNoticeStore.getState();
    if (items.some((known) => known.sourceId === item.sourceId)) return;
    useExternalSourcesNoticeStore.setState({ items: [...items, item], status: 'owed' });
};

let checking: Promise<void> | null = null;

/** Works out once per run which sources the notice is owed for (the web build: none). Never rejects. */
export const loadExternalSourcesNotice = (): Promise<void> => {
    checking ??= (async () => {
        // The web build has no main process: getSourceStates answers no external source there.
        if (!useDesktopSettingsStore.getState().modSystemEnabled) {
            if (useExternalSourcesNoticeStore.getState().items.length === 0) useExternalSourcesNoticeStore.setState({ status: 'none' });
            return;
        }
        const answer = await getSourceStates();
        const answered = readAnswers();
        // Asked only when a source is not held by a row (the list waits for the start question).
        let installed: Promise<readonly ModRuntimeInfo[]> | null = null;
        for (const [sourceId, external] of Object.entries(answer.externalSources)) {
            if (!external.awesome || heldByRow(answer.sources, sourceId) || Object.hasOwn(answered, sourceId)) continue;
            installed ??= listMods().then((payload) => payload.mods);
            if (replacementInstalled(await installed, sourceId, external.awesome)) continue;
            const traces = await readExternalSourceTraces(sourceId, answer.states[sourceId] ?? null);
            if (!hasUsedExternalSource(traces)) continue;
            console.info(`[ExternalSources] ${sourceId} was used on this computer and no mod holds it: the notice is owed`, traces);
            enqueue({ sourceId, awesome: external.awesome, reason: 'used' });
        }
        if (useExternalSourcesNoticeStore.getState().items.length === 0) useExternalSourcesNoticeStore.setState({ status: 'none' });
    })().catch((error: unknown) => {
        console.warn('[ExternalSources] working out whether the notice is owed failed', error);
        if (useExternalSourcesNoticeStore.getState().items.length === 0) useExternalSourcesNoticeStore.setState({ status: 'none' });
    });
    return checking;
};

/**
 * The start prompt's sources page could not install a source ticked there: the notice says so after the start
 * sequence, with the reason, and the same ways on.
 */
export const reportExternalSourceInstallFailure = (sourceId: string, awesome: string, error: string) => {
    enqueue({ sourceId, awesome, reason: 'onboarding' });
    if (useExternalSourcesNoticeStore.getState().items.at(0)?.sourceId === sourceId) useExternalSourcesNoticeStore.setState({ error });
};

export const openExternalSourcesPrompt = () => {
    useExternalSourcesNoticeStore.setState({ isOpen: true });
};

// The first item is done with: the next one, if any, is shown (it opens again through the start sequence).
const advance = () => {
    const rest = useExternalSourcesNoticeStore.getState().items.slice(1);
    useExternalSourcesNoticeStore.setState({
        items: rest,
        isOpen: false,
        installing: false,
        error: null,
        removing: false,
        removeError: null,
        status: rest.length > 0 ? 'owed' : 'none',
    });
};

// The first item, unless an install or a removal is under way (then nothing else may be answered).
const current = (): ExternalSourceNoticeItem | null => {
    const { items, installing, removing } = useExternalSourcesNoticeStore.getState();
    return installing || removing ? null : items.at(0) ?? null;
};

// Whether the source's mod is being installed, whoever started it (this notice, "Settings → Sources", the start prompt).
const isExternalSourceInstallRunning = (sourceId: string): boolean => useExternalSourceInstalls.getState().running.has(sourceId);

// Whether a mod holds the source now (read again: one may have been installed since the notice was worked out).
const heldNow = async (item: ExternalSourceNoticeItem): Promise<boolean> => {
    const answer = await getSourceStates();
    if (heldByRow(answer.sources, item.sourceId)) return true;
    return replacementInstalled((await listMods()).mods, item.sourceId, item.awesome);
};

// The removed source is no longer the platform chosen: as with no choice made, the first shown one is in effect.
const forgetChosenPlatform = (sourceId: string) => {
    const accounts = useOnlineProviderAccountStore.getState();
    if (accounts.chosenProviderId !== sourceId) return;
    accounts.setActiveProviderId('');
    console.info(`[ExternalSources] ${sourceId} was the platform chosen last: no platform is chosen now`);
};

// Sources whose notice was closed while their install went on: the install's result is theirs to record and say.
const installingUnseen = new Set<string>();

/**
 * Closes the notice (the X, Escape, the backdrop, "got it"): answered, unless an install or a removal failed this run.
 * While an install is under way it only goes out of sight: nothing is recorded now, and the install says how it
 * ended. While a removal is under way it stays (the main process is asking).
 */
export const closeExternalSourcesPrompt = () => {
    const { items, installing, error, removing, removeError } = useExternalSourcesNoticeStore.getState();
    const item = items.at(0);
    if (!item || removing) return;
    if (installing) {
        installingUnseen.add(item.sourceId);
        advance();
        return;
    }
    if (error === null && removeError === null) recordAnswer(item.sourceId, 'closed');
    advance();
};

/** "Find more in the mod market": the notice closes (as closing it does) and the mods window opens on the source mods. */
export const openExternalSourceMarket = () => {
    if (!current()) return;
    closeExternalSourcesPrompt();
    openModsWindowOn(SOURCE_MODS_QUERY);
};

/**
 * "Remove": clears what the source left on this computer through "clear data" (the main process lists it and asks).
 * Cleared, even in part, the answer is recorded and a toast says so; declined, the notice stays as it was; failed, it
 * stays open with the reason. Nothing while its mod installs; a mod that holds it by now keeps it, and the item is done.
 */
export const removeFromExternalSourcesPrompt = async (): Promise<void> => {
    const item = current();
    if (!item || isExternalSourceInstallRunning(item.sourceId)) return;
    useExternalSourcesNoticeStore.setState({ removing: true, removeError: null });
    let answer: { ok: boolean; error?: string };
    try {
        if (await heldNow(item)) {
            console.info(`[ExternalSources] a mod holds ${item.sourceId} now: nothing of it is cleared, and its notice is done`);
            advance();
            return;
        }
        const { clearSourceData } = await import('../../mods/runtime/sourceSwitches');
        answer = await clearSourceData(item.sourceId);
    } catch (error) {
        console.warn(`[ExternalSources] clearing what ${item.sourceId} left behind failed`, error);
        answer = { ok: false, error: 'clear-failed' };
    }
    const name = externalSourceName(i18n.t, item.sourceId);
    if (answer.ok || answer.error === 'clear-partial') {
        forgetChosenPlatform(item.sourceId);
        recordAnswer(item.sourceId, 'removed');
        advance();
        setStatusMessage({
            type: answer.ok ? 'success' : 'info',
            text: i18n.t(answer.ok ? 'externalSources.removedToast' : 'externalSources.removedPartlyToast', { name }),
        });
        return;
    }
    const removeError = answer.error === 'clear-declined' ? null : answer.error ?? 'clear-failed';
    if (removeError) console.warn(`[ExternalSources] ${item.sourceId} was not removed (${removeError})`);
    useExternalSourcesNoticeStore.setState({ removing: false, removeError });
};

/**
 * Installs the mod and switches it on (externalSourceInstall.ts). Installed: answered, whatever the switch then says.
 * The listener kept community mods off, or declined the takeover of a copy already on: the notice stays as it was.
 * Failed: it stays open with the reason. Closed meanwhile: the same answers are recorded (a failure records none, so
 * the next start asks again), and a toast says how it ended.
 */
export const installFromExternalSourcesPrompt = async (): Promise<void> => {
    const item = current();
    if (!item) return;
    useExternalSourcesNoticeStore.setState({ installing: true, error: null });
    const outcome = await installExternalSourceMod(item);
    if (outcome.kind === 'installed') recordAnswer(item.sourceId, 'installed');
    if (installingUnseen.delete(item.sourceId)) {
        const name = externalSourceName(i18n.t, item.sourceId);
        if (outcome.kind === 'installed' && outcome.switchedOn) {
            setStatusMessage({ type: 'success', text: i18n.t('externalSources.installedToast', { name }) });
        } else if (outcome.kind === 'failed') {
            const reason = translateModError(i18n.t, outcome.error, 'install-failed');
            setStatusMessage({ type: 'error', text: i18n.t('externalSources.installFailedToast', { name, reason }) });
        }
        return;
    }
    if (outcome.kind === 'installed') {
        advance();
        return;
    }
    useExternalSourcesNoticeStore.setState({ installing: false, error: outcome.kind === 'failed' ? outcome.error : null });
};
