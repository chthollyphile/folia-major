import { create } from 'zustand';
import { getSourceStates } from '../../mods/ipc';
import { getStoredString, setStoredString } from '../../stores/storagePrimitives';
import { useDesktopSettingsStore } from '../../stores/useDesktopSettingsStore';
import { installExternalSourceMod, openModsWindowOn, SOURCE_MODS_QUERY } from './externalSourceInstall';
import { hasUsedExternalSource, readExternalSourceTraces } from './externalSourceUsage';

// src/components/external-sources/externalSourcesNotice.ts
// The notice for a source Folia no longer ships whose replacement is a community-maintained third-party source mod
// (the trusted table's external rows: `externalSources` of the source states answer, electron/modSystem/builtinSources.cjs).
// Driven by that table, not by any platform's name. It is owed for a source when
//   - this computer used it before (externalSourceUsage.ts), and
//   - no mod holds it now (no source row has its id: neither a mod that took it over nor one installed and waiting
//     for its confirmation), and
//   - the notice for it was never answered (ANSWERS_KEY), and the mod system is on (else nothing could be installed).
// The start sequence opens it last (useStartupExperienceGate.ts). It offers:
//   - Install: externalSourceInstall.ts (community mods switch, the Awesome-Folia release, the takeover confirmation).
//     Installed, the answer is recorded. Not installed, the notice says why and stays open; nothing is recorded for
//     the rest of this run, so it is asked again next start (as the Qishui notice does).
//   - Open the mod market: the mods window on that entry (on the source mods when the catalog does not list it).
//   - Do not remind me: recorded for good.
// Closing it otherwise counts as answered too, unless an install failed this run.
// The start prompt's sources page uses the same notice to report a source ticked there that could not be installed
// (reportExternalSourceInstallFailure).

/** Where the answers are kept: source id -> how its notice was answered. */
export const EXTERNAL_SOURCE_NOTICE_ANSWERS_KEY = 'folia_external_source_notices';

type NoticeAnswer = 'installed' | 'dismissed' | 'closed';

/** One source the notice is about. */
export interface ExternalSourceNoticeItem {
    sourceId: string;
    /** Its replacement's Awesome-Folia entry id. */
    awesome: string;
    /** 'used': this computer used it before; 'onboarding': ticked on the start prompt, and the install failed. */
    reason: 'used' | 'onboarding';
}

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
}

export const useExternalSourcesNoticeStore = create<ExternalSourcesNoticeState>(() => ({
    status: 'unknown',
    items: [],
    isOpen: false,
    installing: false,
    error: null,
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
        const held = new Set(answer.sources.map((row) => row.sourceId));
        for (const [sourceId, external] of Object.entries(answer.externalSources)) {
            if (!external.awesome || held.has(sourceId) || Object.hasOwn(answered, sourceId)) continue;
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
        status: rest.length > 0 ? 'owed' : 'none',
    });
};

// The first item, unless an install is under way (then nothing else may be answered).
const current = (): ExternalSourceNoticeItem | null => {
    const { items, installing } = useExternalSourcesNoticeStore.getState();
    return installing ? null : items.at(0) ?? null;
};

/** Closes the notice (the X, Escape, the backdrop): answered, unless an install failed this run. */
export const closeExternalSourcesPrompt = () => {
    const item = current();
    if (!item) return;
    if (useExternalSourcesNoticeStore.getState().error === null) recordAnswer(item.sourceId, 'closed');
    advance();
};

/** "Do not remind me": answered for good, whatever happened this run. */
export const dismissExternalSourcesPrompt = () => {
    const item = current();
    if (!item) return;
    recordAnswer(item.sourceId, 'dismissed');
    advance();
};

/** The mods window on the mod (on the source mods when the catalog has no entry for it). */
export const openExternalSourceMarket = () => {
    const item = current();
    if (!item) return;
    const notListed = useExternalSourcesNoticeStore.getState().error === 'market-mod-not-found';
    closeExternalSourcesPrompt();
    openModsWindowOn(notListed ? SOURCE_MODS_QUERY : item.awesome);
};

/**
 * Installs the mod and switches it on (externalSourceInstall.ts). Installed: answered, whatever the switch then says.
 * The listener kept community mods off: the notice stays as it was. Failed: it stays open with the reason.
 */
export const installFromExternalSourcesPrompt = async (): Promise<void> => {
    const item = current();
    if (!item) return;
    useExternalSourcesNoticeStore.setState({ installing: true, error: null });
    const outcome = await installExternalSourceMod(item.awesome);
    if (outcome.kind === 'installed') {
        recordAnswer(item.sourceId, 'installed');
        advance();
        return;
    }
    useExternalSourcesNoticeStore.setState({ installing: false, error: outcome.kind === 'failed' ? outcome.error : null });
};
