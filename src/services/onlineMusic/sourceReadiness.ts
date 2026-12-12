import { getOnlineMusicProvider, subscribeOnlineMusicProviderRegistry } from './providerRegistry';
import { getSourceState, subscribeSourceStates } from './sourceStates';

// src/services/onlineMusic/sourceReadiness.ts
// When the built-in online platforms have all had their chance to register. Startup steps that would lose data
// if a platform registered late (the session restore) wait for it first.
//
// Folium 2.0 (S2): the main window's mod runtime hands in what it waits for (src/mods/runtime/mainWindowStart.ts):
// the source mods' clients have started (or the first screen's 3 s for them ran out) and the source states have
// arrived. Until then, and where there is no mod runtime (the web build, tests), it is settled from the start.
// The web build has no mod runtime, but the deployer may configure external web sources that register only once
// their module is fetched (web/externalWebSources.ts): that load hands in a wait of its own (addSourcesSettledWait).

let settled: Promise<void> = Promise.resolve();
// The waits handed in besides the mod runtime's, all of them together; each is capped by whoever hands it in.
let alsoSettled: Promise<void> = Promise.resolve();
// The same, read at once (sourcesSettledNow): the latest wait set (each closes its own record, only the latest is
// read), and how many added ones are still open.
let mainWait = { open: false };
let addedWaitsOpen = 0;
const settledListeners = new Set<() => void>();
// What sourcesSettledNow answered when the listeners last heard, so that they hear each change and only a change.
let settledAsHeard = true;

const noteSettledChange = () => {
    const now = sourcesSettledNow();
    if (now === settledAsHeard) return;
    settledAsHeard = now;
    settledListeners.forEach((listener) => {
        try {
            listener();
        } catch (error) {
            console.warn('[sourceReadiness] a listener failed', error);
        }
    });
};

/** Resolves once the built-in platforms are registered, or have given up (it never rejects). */
export const builtinSourcesSettled = (): Promise<void> => Promise.all([settled, alsoSettled]).then(() => undefined);

/** Whether `builtinSourcesSettled` has resolved by now: a synchronous read, for a decision that cannot wait for it. */
export const sourcesSettledNow = (): boolean => !mainWait.open && addedWaitsOpen === 0;

/** Calls `listener` each time sourcesSettledNow changes (a wait begins, the last open one closes); returns the function that stops it. */
export const subscribeSourcesSettled = (listener: () => void): (() => void) => {
    settledListeners.add(listener);
    return () => {
        settledListeners.delete(listener);
    };
};

/** Replaces what `builtinSourcesSettled` waits for. A rejection counts as settled. */
export const setBuiltinSourcesSettled = (promise: Promise<unknown>): void => {
    const wait = { open: true };
    mainWait = wait;
    noteSettledChange();
    settled = promise.then(() => undefined, () => undefined);
    // Attached before anyone awaits `settled`, so that the record is closed by the time they go on.
    void settled.then(() => {
        wait.open = false;
        noteSettledChange();
    });
};

/**
 * Adds a wait to `builtinSourcesSettled`, beside what `setBuiltinSourcesSettled` sets (which does not replace it).
 * A rejection counts as settled. The caller caps it: an endless promise holds the session restore forever.
 */
export const addSourcesSettledWait = (promise: Promise<unknown>): void => {
    const before = alsoSettled;
    const next = promise.then(() => undefined, () => undefined);
    addedWaitsOpen += 1;
    noteSettledChange();
    void next.then(() => {
        addedWaitsOpen -= 1;
        noteSettledChange();
    });
    alsoSettled = Promise.all([before, next]).then(() => undefined);
};

/** The longest `sourceRegistered` waits: past the first screen's cap, for a client that starts slowly. */
export const SOURCE_REGISTER_WAIT_MS = 10_000;

/**
 * Resolves once `providerId` is registered, or once there is nothing to wait for: it is switched off (a disabled
 * source mod never registers), or `ms` ran out (a client that failed to start, a source that is not installed).
 * For a step that needs one platform in particular and can afford to wait for it past the first screen (the
 * window hand-off of its song); `builtinSourcesSettled` is the wait for all of them, capped with the first screen.
 * Never rejects.
 */
export const sourceRegistered = (providerId: string, ms = SOURCE_REGISTER_WAIT_MS): Promise<void> => {
    const done = () => Boolean(getOnlineMusicProvider(providerId)) || getSourceState(providerId) === 'disabled';
    if (done()) return Promise.resolve();
    return new Promise<void>((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            stopRegistry();
            stopStates();
            resolve();
        };
        const check = () => { if (done()) finish(); };
        const timer = setTimeout(finish, ms);
        const stopRegistry = subscribeOnlineMusicProviderRegistry(check);
        const stopStates = subscribeSourceStates(check);
    });
};

/**
 * Whether the platform `providerId` is enabled now: registered, and switched on (Folium 2.0 plan §5.3). A source
 * used only for matching is registered but counts as not enabled for playback and the interface; a disabled one
 * is not registered once it is a mod, and counts as not enabled either way.
 */
export const isSourceEnabled = (providerId: string): boolean => (
    Boolean(getOnlineMusicProvider(providerId)) && getSourceState(providerId) === 'enabled'
);

/**
 * Whether the user switched `providerId` off (plan §5.3), installed or not: what tells "turned off" from "not there"
 * (not installed, failed to start, not registered yet), which isSourceEnabled answers alike. The host's anonymous
 * fallback stands in for a platform that is not there, never for one switched off (crossSource.ts).
 */
export const sourceSwitchedOff = (providerId: string): boolean => getSourceState(providerId) === 'disabled';

/** Whether `providerId` is registered and used only for matching (plan §5.3): anonymous lyric and metadata matching only. */
export const isSourceMatchingOnly = (providerId: string): boolean => (
    Boolean(getOnlineMusicProvider(providerId)) && getSourceState(providerId) === 'matching'
);
