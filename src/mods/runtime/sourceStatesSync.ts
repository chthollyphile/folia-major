import { getSourceStates, isModsBridgeAvailable, subscribeSourceStates } from '../ipc';
import { holdUntilSourceStatesArrive, setSourceStates } from '@/services/onlineMusic/sourceStates';

// src/mods/runtime/sourceStatesSync.ts
// Keeps the window's copy of the source states (services/onlineMusic/sourceStates.ts) in step with the main
// process's table (Folium 2.0 plan §5.3): read once at the start, then replaced on every change it pushes.

let installed: Promise<boolean> | null = null;

/**
 * Installs the sync once; resolves when the first table has arrived (at once without the bridge), with whether
 * the main process runs a source mod (whose client the first screen then waits for).
 */
export const installFoliumSourceStatesSync = (): Promise<boolean> => {
    if (installed) return installed;
    if (!isModsBridgeAvailable()) {
        installed = Promise.resolve(false);
        return installed;
    }
    // Until the first table says whether the start prompt's sources page is owed, it counts as owed.
    holdUntilSourceStatesArrive();
    subscribeSourceStates((payload) => setSourceStates(payload.states, { sourcesOnboarding: payload.sourcesOnboarding }));
    installed = getSourceStates()
        .then((payload) => {
            // A read that failed is no table: the window keeps what it has (every source enabled), and the start prompt's
            // sources page stays owed (the anonymous lyric fallback off) until the main process pushes a table.
            if (payload.failed) {
                console.warn('[Folium] the source states could not be read; every source counts as enabled, the fallback waits for the table');
                return false;
            }
            setSourceStates(payload.states, { sourcesOnboarding: payload.sourcesOnboarding });
            return payload.hasSourceMods;
        })
        .catch((error: unknown) => {
            console.warn('[Folium] the source states could not be read; every source counts as enabled', error);
            return false;
        });
    return installed;
};
