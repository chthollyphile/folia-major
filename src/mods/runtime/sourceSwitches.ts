import type { ModClearSourceDataResult, ModSourceState, ModSourceStatesPayload } from '../types';
import { invokeClearSourceData, invokeSetSourceState, subscribeSourcesStopping } from '../ipc';
import { canSourceMatchOnly, getSourceStates, setSourceStates } from '@/services/onlineMusic/sourceStates';
import { PlayerState } from '@/types';
import { selectDisplaySong, usePlaybackStore } from '@/stores/usePlaybackStore';
import { getPlaybackSourceRef } from '@/utils/appPlaybackGuards';
import { pauseFoliumHostPlayback } from '../folium/services';
import { listStoredKeysStartingWith, removeStoredKey } from '@/stores/storagePrimitives';
import { getCacheKeysByPrefix, removeCacheEntries } from '@/services/db';
import { forgetOldPageKeys } from '../folium/registries/sourcePageStore';

// src/mods/runtime/sourceSwitches.ts
// The window's half of switching a source and of clearing its data (Folium 2.0 plan §5.2, §5.3). Before the main
// process unloads a source, the host stops what of it is playing (an external player or a surface is handed
// back first): whoever owns playback registers that step here (`registerSourcePlaybackStop`). Then the main
// process switches it: only its own mod reloads. "Clear data" also removes what the source keeps in this
// window's storage (its page store and cache keys, in localStorage and in the IndexedDB cache tables). "Settings →
// Sources" (S8) calls these; S2 has no button.

type SourcePlaybackStop = (sourceIds: readonly string[]) => void | Promise<void>;

let stopPlayback: SourcePlaybackStop | null = null;

/** Who stops the playback of a source that is about to be unloaded; null takes the registration away. */
export const registerSourcePlaybackStop = (stop: SourcePlaybackStop | null): void => {
    stopPlayback = stop;
};

/**
 * The main window's default: when the displayed song is one of `sourceIds` and is playing, it is paused (an
 * external player pauses with it). Installed by mainWindowStart.ts; S6 adds handing a surface back.
 */
export const installDefaultSourcePlaybackStop = (): void => {
    registerSourcePlaybackStop((sourceIds) => {
        const state = usePlaybackStore.getState();
        const song = selectDisplaySong(state);
        if (!song || state.playerState !== PlayerState.PLAYING) return;
        const sourceRef = getPlaybackSourceRef(song);
        if (sourceRef.kind === 'online' && sourceIds.includes(sourceRef.providerId)) {
            console.info(`[Folium] pausing a song of ${sourceRef.providerId}: its source is about to stop`);
            pauseFoliumHostPlayback();
        }
    });
};

/**
 * Listens for the main process's notice that sources are about to be unloaded (whatever asked for it: the master
 * switch, an install over a running copy, a switch) and stops their playback. Returns the function that stops it.
 */
export const installSourcesStoppingListener = (): (() => void) => subscribeSourcesStopping(({ sourceIds }) => {
    if (Array.isArray(sourceIds) && sourceIds.length > 0) void stopPlaybackOf(sourceIds);
});

/** Stops what of `sourceIds` is playing (the registered step), before they are unloaded; never rejects. */
export const stopPlaybackOfSources = (sourceIds: readonly string[]): Promise<void> => stopPlaybackOf(sourceIds);

const stopPlaybackOf = async (sourceIds: readonly string[]) => {
    if (!stopPlayback) return;
    try {
        await stopPlayback(sourceIds);
    } catch (error) {
        console.warn('[Folium] stopping the playback of a source before its unload failed', error);
    }
};

/**
 * Switches `sourceId` to `state`. 'matching' is refused for a source that cannot match anonymously
 * (canSourceMatchOnly). Leaving 'enabled' stops its playback first. Resolves the main process's answer.
 *
 * Switching off is written into this window's table before the main process is asked, and put back if it refuses or
 * fails: the main process unloads the source before it answers, and in between the source would read as not there
 * but not switched off, which the anonymous lyric fallback stands in for (crossSource.ts) when it must not.
 */
export const switchSourceState = async (
    sourceId: string,
    state: ModSourceState,
): Promise<{ ok: boolean; error?: string } & Partial<ModSourceStatesPayload>> => {
    if (state === 'matching' && !canSourceMatchOnly(sourceId)) {
        return { ok: false, error: 'source-cannot-match-only' };
    }
    if (state !== 'enabled') await stopPlaybackOf([sourceId]);
    const undoOff = state === 'disabled' ? markSwitchedOff(sourceId) : null;
    let answer: Awaited<ReturnType<typeof invokeSetSourceState>>;
    try {
        answer = await invokeSetSourceState(sourceId, state);
    } catch (error) {
        undoOff?.();
        throw error;
    }
    if (answer.ok && answer.states) setSourceStates(answer.states, { sourcesOnboarding: answer.sourcesOnboarding });
    else if (!answer.ok) undoOff?.();
    console.info(`[Folium] source ${sourceId} → ${state}: ${answer.ok ? 'done' : answer.error ?? 'refused'}`);
    return answer;
};

/*
 * Writes `sourceId` as switched off into this window's table ahead of the main process's answer. The function it returns
 * puts back what was there, unless another table has been set since (the main process's own arrived): that one stands.
 */
const markSwitchedOff = (sourceId: string): (() => void) | null => {
    const before = getSourceStates();
    if (before[sourceId] === 'disabled') return null;
    setSourceStates({ ...before, [sourceId]: 'disabled' });
    const written = getSourceStates();
    return () => {
        // Any table set since (the main process's own, which may already say switched off) replaces this object.
        const now = getSourceStates();
        if (now !== written) return;
        const restored = Object.fromEntries(Object.entries(now).filter(([id]) => id !== sourceId));
        if (Object.hasOwn(before, sourceId)) restored[sourceId] = before[sourceId];
        setSourceStates(restored);
    };
};

/* Removes every stored key that starts with one of `prefixes`; the count it removed. */
const removeStoredKeys = (prefixes: readonly string[]): number => {
    try {
        const keys = listStoredKeysStartingWith(prefixes);
        keys.forEach(removeStoredKey);
        return keys.length;
    } catch (error) {
        console.warn('[Folium] clearing the keys a source keeps in this window failed', error);
        return 0;
    }
};

/*
 * Removes the cache entries (services/db, every cache table) whose keys start with one of `prefixes`: a source's
 * account snapshot, user data and playlists are kept there under `online_provider_<id>_` (providerStorage.ts,
 * providerAccountCache.ts), not in localStorage. The count it removed.
 */
const removeCachedEntries = async (prefixes: readonly string[]): Promise<number> => {
    try {
        const keys = await getCacheKeysByPrefix([...prefixes]);
        await removeCacheEntries(keys);
        return keys.length;
    } catch (error) {
        console.warn('[Folium] clearing the cache entries a source keeps in this window failed', error);
        return 0;
    }
};

/**
 * "Clear data" of `sourceId` (plan §5.3): its playback stops, the main process removes its sign-in, secrets, data
 * and cache (it restarts signed out), and this window's keys of it go (localStorage and the IndexedDB cache). The
 * caller has asked the user first.
 */
export const clearSourceData = async (sourceId: string): Promise<ModClearSourceDataResult & { removedKeys?: number }> => {
    await stopPlaybackOf([sourceId]);
    const answer = await invokeClearSourceData(sourceId);
    // Its keys under the prefixes, and the old names the store would move over once (never moved, if the store was not
    // made since the upgrade).
    const removedKeys = answer.pageStorePrefixes
        ? removeStoredKeys(answer.pageStorePrefixes) + forgetOldPageKeys(sourceId) + await removeCachedEntries(answer.pageStorePrefixes)
        : 0;
    console.info(`[Folium] data of source ${sourceId} cleared: ${answer.ok ? 'done' : answer.error ?? 'refused'}, ${removedKeys} window keys`);
    return { ...answer, removedKeys };
};
