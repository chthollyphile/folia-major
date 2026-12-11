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
//      confirming it gives the mod that id (modSystem.cjs setModEnabled).
// The mods modules load on demand, as the mods window does, so a start that never installs one does not load them.

export type ExternalSourceInstallOutcome =
    /** Installed. `switchedOn` is false when it was not switched on (the listener said no, or it failed: `error`). */
    | { kind: 'installed'; switchedOn: boolean; error?: string }
    /** The listener did not turn community mods on: nothing was installed. */
    | { kind: 'declined' }
    /** Not installed: a mod error code (mods.errors.*). */
    | { kind: 'failed'; error: string };

/** The search filter of the mods view for source mods (modsQuery.ts). */
export const SOURCE_MODS_QUERY = '@source';

/** Opens the mods window (over Settings → Mods) with `query` in its search box, as the palette's mods commands do. */
export const openModsWindowOn = (query: string) => {
    void import('../../mods/market/useModMarketStore').then(({ useModMarketStore }) => {
        useModMarketStore.getState().requestQuery(query);
    });
    openSettings('options', 'modsWindow');
};

/**
 * Installs and switches on the mod of Awesome-Folia entry `awesomeId`. `onDownload` hears when the download starts
 * (community mods are on by then). Never rejects.
 */
export const installExternalSourceMod = async (awesomeId: string, onDownload?: () => void): Promise<ExternalSourceInstallOutcome> => {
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
    // listener's own "no" opens the mods window on it, where the reason shows.
    try {
        const [{ useModsStore }, { switchModOn }] = await Promise.all([
            import('../../mods/useModsStore'),
            import('../../mods/market/modSwitch'),
        ]);
        const mod = useModsStore.getState().mods.find((entry) => entry.id === awesomeId);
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
