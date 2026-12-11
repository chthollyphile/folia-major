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
    /** Keys of its page store (`online_provider:<id>:*`): its sign-in, or the session it opened while it ran. */
    pageStore: boolean;
    /** The main process's record of its state ('enabled' only when someone chose it: the start prompt, Settings → Sources). */
    recordedState: ModSourceState | null;
    /** The platform the listener chose last (`active_online_provider_id`). */
    chosen: boolean;
    /** Songs of it in the queue kept from the last run. */
    queued: boolean;
}

/** Used before: any trace but a recorded state other than 'enabled' (an unticked start prompt leaves 'matching'). */
export const hasUsedExternalSource = (traces: ExternalSourceTraces): boolean => (
    traces.pageStore || traces.recordedState === 'enabled' || traces.chosen || traces.queued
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
    const pageStore = listStoredKeysStartingWith([`online_provider:${sourceId}:`]).length > 0;
    const chosen = useOnlineProviderAccountStore.getState().chosenProviderId === sourceId;
    // The queue is read only when nothing cheaper already answered.
    const queued = pageStore || chosen || recordedState === 'enabled' ? false : await queueHasSongOf(sourceId);
    return { pageStore, recordedState, chosen, queued };
};
