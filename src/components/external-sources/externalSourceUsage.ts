import { listStoredKeysStartingWith } from '../../stores/storagePrimitives';
import { useOnlineProviderAccountStore } from '../../stores/useOnlineProviderAccountStore';
import type { ModSourceState } from '../../mods/types';
import type { SongResult } from '../../types';

// src/components/external-sources/externalSourceUsage.ts
// Whether this computer used a source before Folia stopped shipping it, judged from what that source left behind. A
// fresh install of a Folia without the source has none of these, so it is never told about it (better to miss someone
// than to bother a fresh install); a takeover mod writes the same traces, but the notice is not asked while one holds
// the source (externalSourcesNotice.ts).

/** What a source left on this computer. */
export interface ExternalSourceTraces {
    /**
     * The names of its page store's keys (`online_provider:<id>:<name>`): its sign-in, or the session it opened while
     * it ran. A name starting with `anonymous` is a session it opened by itself, without the listener signing in.
     */
    pageStore: readonly string[];
    /** The main process's record of its state ('enabled' only when someone chose it: the start prompt, Settings → Sources). */
    recordedState: ModSourceState | null;
    /** The platform the listener chose last (`active_online_provider_id`). */
    chosen: boolean;
    /** Songs of it in the queue kept from the last run. */
    queued: boolean;
}

// A source used only for matching (an unticked start prompt leaves 'matching') still opens an anonymous session of its
// own to search: those keys are not use. Without a recorded state (an upgrade from a Folia that had none, where every
// built-in source ran) every key counts.
const usedPageStore = (traces: ExternalSourceTraces): boolean => (
    traces.recordedState === 'matching'
        ? traces.pageStore.some((name) => !name.startsWith('anonymous'))
        : traces.pageStore.length > 0
);

/** Used before: any trace but a recorded state other than 'enabled', and only the sign-in of one used only for matching. */
export const hasUsedExternalSource = (traces: ExternalSourceTraces): boolean => (
    usedPageStore(traces) || traces.recordedState === 'enabled' || traces.chosen || traces.queued
);

// The queue the last run kept (persistPlaybackCache.ts): whether a song of `sourceId` is in it. Never rejects. The
// database and the song guards load only here, when the cheaper checks found nothing, so the start sequence that
// imports this module does not carry them.
const queueHasSongOf = async (sourceId: string): Promise<boolean> => {
    try {
        const [{ getFromCache }, { getOnlineProviderIdForSong }] = await Promise.all([
            import('../../services/db'),
            import('../../utils/appPlaybackGuards'),
        ]);
        const queue = await getFromCache<SongResult[]>('last_queue');
        return Array.isArray(queue) && queue.some((song) => Boolean(song) && getOnlineProviderIdForSong(song) === sourceId);
    } catch {
        return false;
    }
};

/** Reads what `sourceId` left behind; `recordedState` is the main process's record of it (getSourceStates). */
export const readExternalSourceTraces = async (sourceId: string, recordedState: ModSourceState | null): Promise<ExternalSourceTraces> => {
    const prefix = `online_provider:${sourceId}:`;
    const pageStore = listStoredKeysStartingWith([prefix]).map((key) => key.slice(prefix.length));
    const chosen = useOnlineProviderAccountStore.getState().chosenProviderId === sourceId;
    const cheaper = { pageStore, recordedState, chosen, queued: false };
    // The queue is read only when nothing cheaper already answered.
    const queued = hasUsedExternalSource(cheaper) ? false : await queueHasSongOf(sourceId);
    return { ...cheaper, queued };
};
