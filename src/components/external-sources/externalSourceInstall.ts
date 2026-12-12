import { create } from 'zustand';
import type { TFunction } from 'i18next';
import { assignSourceClaim } from '../../mods/ipc';
import { translateModError } from '../../mods/manager/modErrors';
import type { ModRuntimeInfo } from '../../mods/types';
import { useDesktopSettingsStore } from '../../stores/useDesktopSettingsStore';
import { openSettings } from '../../stores/useSettingsModalStore';

// src/components/external-sources/externalSourceInstall.ts
// Installs the community-maintained third-party source mod that takes over a source Folia no longer ships (an external
// row of the trusted table, electron/modSystem/builtinSources.cjs), by its Awesome-Folia entry id. The same three steps
// the mods window takes, each confirmed by the main process in a native dialog:
//   1. the community mods switch (it is unsigned): turned on first if it is off; the listener's "no" stops here;
//   2. the mod market's Awesome-Folia Release install (electron/modSystem/market.cjs), which checks the catalog's size
//      and SHA-256;
//   3. switching it on: the enable confirmation names the takeover of the short source id and its old sign-in, and
//      confirming it gives the mod that id (modSystem.cjs setModEnabled). A copy already on that runs under its own
//      id (switched on while Folia still carried the source, so that confirmation named no takeover) gets the
//      takeover confirmation of "Settings → Sources" instead (modSystem.cjs assignSourceClaim).
// The mods modules load on demand, as the mods window does, so a start that never installs one does not load them.
// One install per source at a time, whoever asks (the notice, the start prompt, "Settings → Sources"): a second ask
// while one runs gets the same outcome, and useExternalSourceInstalls says which run and how the last one failed.
// With the mod system's master switch off it fails at once ('mod-system-disabled'), asking nothing.

export type ExternalSourceInstallOutcome =
    /** Installed. `switchedOn` is false when it was not switched on (the listener said no, or it failed: `error`). */
    | { kind: 'installed'; switchedOn: boolean; error?: string }
    /** The listener did not turn community mods on: nothing was installed. */
    | { kind: 'declined' }
    /** It was on already but does not hold the source, and the listener declined its takeover: it still does not. */
    | { kind: 'takeover-declined' }
    /** Not installed: a mod error code (mods.errors.*). */
    | { kind: 'failed'; error: string };

/** A failed install in words: the catalog not listing the mod yet gets a sentence of its own. */
export const installFailureText = (t: TFunction, error: string): string => (
    error === 'market-mod-not-found'
        ? t('externalSources.notListed')
        : t('externalSources.installFailed', { reason: translateModError(t, error, 'install-failed') })
);

/** The search filter of the mods view for source mods (modsQuery.ts). */
export const SOURCE_MODS_QUERY = '@source';

/** Puts `query` in the mods window's search box, now or when it opens next (the market store loads on demand). */
export const requestModsQuery = (query: string) => {
    void import('../../mods/market/useModMarketStore').then(({ useModMarketStore }) => {
        useModMarketStore.getState().requestQuery(query);
    });
};

/** Opens the mods window (over Settings → Mods) with `query` in its search box, as the palette's mods commands do. */
export const openModsWindowOn = (query: string) => {
    requestModsQuery(query);
    openSettings('options', 'modsWindow');
};

/** The external source a mod is installed for: its short id and its replacement's Awesome-Folia entry id. */
export interface ExternalSourceTarget {
    sourceId: string;
    awesome: string;
}

// On, and claiming `sourceId`, but running it under its own id: no confirmation ever named the takeover.
const runsWithoutTakeover = (mod: ModRuntimeInfo, sourceId: string): boolean => (
    mod.enabled && (mod.sources ?? []).some((source) => source.claims === sourceId && source.id !== sourceId)
);

// The takeover confirmation of "Settings → Sources" for a mod already on. Installed only once it holds the source.
const takeOver = async (mod: ModRuntimeInfo, sourceId: string, refresh: () => Promise<void>): Promise<ExternalSourceInstallOutcome> => {
    try {
        const answer = await assignSourceClaim(sourceId, mod.id);
        await refresh();
        if (answer.ok) return { kind: 'installed', switchedOn: true };
        console.warn(`[ExternalSources] ${mod.id} is on but did not take ${sourceId} over (${answer.error ?? 'unknown'})`);
        return answer.error === 'enable-declined' ? { kind: 'takeover-declined' } : { kind: 'failed', error: answer.error ?? 'enable-failed' };
    } catch (error) {
        console.warn(`[ExternalSources] ${mod.id} could not take ${sourceId} over`, error);
        return { kind: 'failed', error: 'enable-failed' };
    }
};

interface ExternalSourceInstallsState {
    /** The source ids whose mod is being installed. */
    running: ReadonlySet<string>;
    /** Why the last install of a source failed (a mod error code), by source id; gone once one is tried again. */
    failed: Readonly<Partial<Record<string, string>>>;
}

export const useExternalSourceInstalls = create<ExternalSourceInstallsState>(() => ({ running: new Set(), failed: {} }));

const inFlight = new Map<string, Promise<ExternalSourceInstallOutcome>>();

// Notes a source's install starting (`outcome` null) or ending.
const noteInstall = (sourceId: string, outcome: ExternalSourceInstallOutcome | null) => {
    useExternalSourceInstalls.setState((state) => {
        const running = new Set(state.running);
        const { [sourceId]: _previous, ...failed } = state.failed;
        if (outcome === null) running.add(sourceId);
        else running.delete(sourceId);
        return { running, failed: outcome?.kind === 'failed' ? { ...failed, [sourceId]: outcome.error } : failed };
    });
};

/**
 * Installs and switches on the mod of `target`'s Awesome-Folia entry, so that it holds `target.sourceId`. `onDownload`
 * hears when the download starts (community mods are on by then); an install of the source already under way is
 * joined, without it. Never rejects.
 */
export const installExternalSourceMod = (target: ExternalSourceTarget, onDownload?: () => void): Promise<ExternalSourceInstallOutcome> => {
    const running = inFlight.get(target.sourceId);
    if (running) return running;
    // With the master switch off the main process installs nothing (it answers 'mod-system-disabled' only after the
    // community mods confirmation and the whole download): say so before asking anything.
    if (!useDesktopSettingsStore.getState().modSystemEnabled) {
        console.info(`[ExternalSources] the mod system is off: ${target.awesome} is not installed`);
        return Promise.resolve({ kind: 'failed', error: 'mod-system-disabled' });
    }
    noteInstall(target.sourceId, null);
    const started = runInstall(target, onDownload).then((outcome) => {
        inFlight.delete(target.sourceId);
        noteInstall(target.sourceId, outcome);
        return outcome;
    });
    inFlight.set(target.sourceId, started);
    return started;
};

const runInstall = async (target: ExternalSourceTarget, onDownload?: () => void): Promise<ExternalSourceInstallOutcome> => {
    const { sourceId, awesome: awesomeId } = target;
    try {
        // Already on, this asks nothing (the main process answers at once).
        const communityOn = await useDesktopSettingsStore.getState().handleToggleCommunityMods(true);
        if (!communityOn) {
            console.info(`[ExternalSources] community mods stay off: ${awesomeId} is not installed`);
            return { kind: 'declined' };
        }
        onDownload?.();
        const { useModMarketStore } = await import('../../mods/market/useModMarketStore');
        const installed = await useModMarketStore.getState().install(awesomeId);
        if (!installed.ok) {
            console.warn(`[ExternalSources] ${awesomeId} was not installed (${installed.error ?? 'unknown'})`);
            return { kind: 'failed', error: installed.error ?? 'install-failed' };
        }
        console.info(`[ExternalSources] ${awesomeId} was installed from its Awesome-Folia release`);
    } catch (error) {
        console.warn(`[ExternalSources] installing ${awesomeId} failed`, error);
        return { kind: 'failed', error: 'install-failed' };
    }

    // New files land disabled: switch it on as the mods window does after an install. A refusal other than the
    // listener's own "no" opens the mods window on it, where the reason shows. A copy that was on already and runs
    // without the takeover (the install kept the same files, so it stays on) is asked for the takeover instead.
    try {
        const [{ useModsStore }, { switchModOn }] = await Promise.all([
            import('../../mods/useModsStore'),
            import('../../mods/market/modSwitch'),
        ]);
        const mod = useModsStore.getState().mods.find((entry) => entry.id === awesomeId);
        if (mod && runsWithoutTakeover(mod, sourceId)) return await takeOver(mod, sourceId, () => useModsStore.getState().refresh());
        const enabled = mod ? await switchModOn(mod, true, useModsStore.getState().toggleMod) : { ok: false, error: 'mod-not-found' };
        if (!enabled.ok && enabled.error !== 'enable-declined') {
            console.warn(`[ExternalSources] ${awesomeId} was installed but not switched on (${enabled.error ?? 'unknown'})`);
            openModsWindowOn(awesomeId);
        }
        return { kind: 'installed', switchedOn: enabled.ok, ...(enabled.ok ? {} : { error: enabled.error ?? 'enable-failed' }) };
    } catch (error) {
        console.warn(`[ExternalSources] switching ${awesomeId} on failed`, error);
        openModsWindowOn(awesomeId);
        return { kind: 'installed', switchedOn: false, error: 'enable-failed' };
    }
};
