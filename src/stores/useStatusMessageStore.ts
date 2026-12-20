import { create } from 'zustand';
import type React from 'react';
import type { StatusChannel, StatusMessage } from '../types';

// src/stores/useStatusMessageStore.ts
// The app's single toast/status channel.
//
// This used to be a round trip: App.tsx owned `statusMsg` as React state, handed `setStatusMsg`
// down to ~20 hooks, and separately registered it into useSettingsUiStore as `statusSetter` so
// that store's 61 `notify()` calls could reach it. Every emitter therefore had to be given the
// setter as a parameter. Owning it here lets any emitter — React or not — import one stable
// function instead, so the setter stops travelling through props and dependency arrays.
//
// The stack keeps at most one card per channel (StatusChannel in types.ts) and per activity: a message
// of either replaces that card where it stands, wherever it is in the stack, and its display time starts
// over (the entry's `revision`). A message with neither replaces one with neither that says the same.
// Loaders are found by their activity id, so one buried under later toasts still ends as its operation does.

export type StatusSetter = React.Dispatch<React.SetStateAction<StatusMessage | null>>;

/** A toast kept in the stack, with the key AnimatePresence and dismiss use. `revision` counts the times the
 *  card was replaced in place: its display time starts over with each one. */
export type StatusToastEntry = {
    key: string;
    message: StatusMessage;
    revision: number;
};

/** At most this many toasts are kept on screen. A newer one pushes the oldest off the bottom. */
const MAX_TOASTS = 5;

type StatusMessageState = {
    /** The newest message. Kept as the single channel's view so existing emitters and their tests
     *  still read one message; it is always `entries[entries.length - 1]?.message`. */
    message: StatusMessage | null;
    /** Every toast still on screen, oldest first. */
    entries: StatusToastEntry[];
    /** Places a message (see `placeMessage`); `null` clears the whole stack. The updater form is handed
     *  the newest message. */
    setMessage: StatusSetter;
    /** Changes the card of one activity wherever it is in the stack; `null` drops that card alone. */
    updateActivity: (activityId: number, update: (message: StatusMessage) => StatusMessage | null) => void;
    /** Changes the card of one channel wherever it is (`null` when the channel has none); `null` drops it alone. */
    updateChannel: (channel: StatusChannel, update: (message: StatusMessage | null) => StatusMessage | null) => void;
    /** Closes one toast by key instead of whichever is newest. */
    dismissToast: (key: string) => void;
};

let activitySequence = 0;
let toastSequence = 0;

const withEntries = (entries: StatusToastEntry[]) => ({
    entries,
    message: entries[entries.length - 1]?.message ?? null,
});

// A caller may reset the single channel with setState({ message: null }) (tests do this between cases).
// `message` is the view the emitters read, so when it says empty the stack must agree.
const liveEntries = (state: StatusMessageState): StatusToastEntry[] => (state.message === null ? [] : state.entries);

const isPlain = (message: StatusMessage) => message.channel === undefined && message.activity === undefined && message.activityId === undefined;

// A key is never given twice: a card closed a moment ago may still be animating out under it, and a new card
// with the same key would bring that one back (AnimatePresence keeps it, its clock already stopped) instead of
// entering. A card replaced in place keeps its key.
const newKey = (message: StatusMessage): string => {
    const sequence = ++toastSequence;
    if (message.channel !== undefined) return `channel:${message.channel}#${sequence}`;
    if (message.activityId !== undefined) return `activity:${message.activityId}#${sequence}`;
    return `toast:${sequence}`;
};

/** A loader is given its activity id here when the caller did not. */
const withActivityId = (message: StatusMessage): StatusMessage => (
    message.activity === 'loading' && message.activityId === undefined ? { ...message, activityId: ++activitySequence } : message
);

/**
 * The card a new message takes the place of: the one of its activity, else the one of its channel, else (for a
 * message with neither) one with neither that says the same (type, text, subtitle; the nonce does not count).
 */
const placeOf = (entries: StatusToastEntry[], message: StatusMessage): number => {
    if (message.activityId !== undefined) {
        const at = entries.findIndex(entry => entry.message.activityId === message.activityId);
        if (at >= 0) return at;
    }
    if (message.channel !== undefined) return entries.findIndex(entry => entry.message.channel === message.channel);
    if (!isPlain(message)) return -1;
    return entries.findIndex(({ message: shown }) => isPlain(shown) && shown.type === message.type
        && shown.text === message.text && shown.subtitle === message.subtitle);
};

/** Replaces the card at `at` where it stands; its display time starts over. Another card of the same channel
 *  or activity goes, so each stays one card. */
const replaceAt = (entries: StatusToastEntry[], at: number, message: StatusMessage): StatusToastEntry[] => {
    const replaced = entries[at];
    const next: StatusToastEntry = { key: replaced.key, message, revision: replaced.revision + 1 };
    return entries.flatMap((entry, index) => {
        if (index === at) return [next];
        const clash = (message.channel !== undefined && entry.message.channel === message.channel)
            || (message.activityId !== undefined && entry.message.activityId === message.activityId);
        return clash ? [] : [entry];
    });
};

/** Replaces the card the message belongs to, or stacks a new one on top. */
const placeMessage = (entries: StatusToastEntry[], message: StatusMessage): StatusToastEntry[] => {
    const at = placeOf(entries, message);
    return at >= 0
        ? replaceAt(entries, at, message)
        : [...entries, { key: newKey(message), message, revision: 0 }].slice(-MAX_TOASTS);
};

export const useStatusMessageStore = create<StatusMessageState>((set) => ({
    message: null,
    entries: [],
    setMessage: (next) => set(state => {
        const entries = liveEntries(state);
        const newest = entries.at(-1)?.message ?? null;
        const message = typeof next === 'function'
            ? (next as (prev: StatusMessage | null) => StatusMessage | null)(newest)
            : next;
        // An updater that returns the message unchanged (a still-valid guard) is not a new toast.
        if (message === newest) return entries === state.entries ? state : withEntries(entries);
        // The single-channel clear: the whole stack goes. One card alone goes by dismissToast,
        // updateChannel or updateActivity.
        if (message === null) return withEntries([]);
        return withEntries(placeMessage(entries, withActivityId(message)));
    }),
    updateActivity: (activityId, update) => set(state => {
        const entries = liveEntries(state);
        const at = entries.findIndex(entry => entry.message.activityId === activityId);
        if (at < 0) return entries === state.entries ? state : withEntries(entries);
        const current = entries[at].message;
        const next = update(current);
        if (next === current) return entries === state.entries ? state : withEntries(entries);
        return withEntries(next === null ? entries.filter((_, index) => index !== at) : replaceAt(entries, at, withActivityId(next)));
    }),
    updateChannel: (channel, update) => set(state => {
        const entries = liveEntries(state);
        const at = entries.findIndex(entry => entry.message.channel === channel);
        const current = at >= 0 ? entries[at].message : null;
        const next = update(current);
        if (next === current) return entries === state.entries ? state : withEntries(entries);
        if (next === null) return withEntries(entries.filter((_, index) => index !== at));
        const message = withActivityId(next.channel === channel ? next : { ...next, channel });
        return withEntries(at >= 0 ? replaceAt(entries, at, message) : placeMessage(entries, message));
    }),
    dismissToast: (key) => set(state => {
        const entries = state.entries.filter(entry => entry.key !== key);
        return entries.length === state.entries.length ? state : withEntries(entries);
    }),
}));

/**
 * Module-level emitter for everything that is not a React component: stores, services, and the
 * hooks that used to receive `setStatusMsg` as a parameter. Its identity is stable, so it never
 * needs to appear in a dependency array.
 */
export const setStatusMessage: StatusSetter = (next) => {
    useStatusMessageStore.getState().setMessage(next);
};

/** Subscribe to the current toast. Only the component that renders it should call this. */
export const useStatusMessage = () => useStatusMessageStore(state => state.message);

/** Subscribe to the whole toast stack, oldest first. */
export const useStatusToasts = () => useStatusMessageStore(state => state.entries);

/** Closes one toast by key, leaving the others in the stack. */
export const dismissToast = (key: string) => {
    useStatusMessageStore.getState().dismissToast(key);
};

/** Changes one channel's card wherever it is in the stack: `update` gets that card (null when there is none)
 *  and returns it unchanged, a message to put in its place, or null to close it. */
export const updateStatusChannel = (channel: StatusChannel, update: (message: StatusMessage | null) => StatusMessage | null) => {
    useStatusMessageStore.getState().updateChannel(channel, update);
};

/** Closes one channel's card, leaving the others in the stack. */
export const dismissStatusChannel = (channel: StatusChannel) => {
    updateStatusChannel(channel, () => null);
};

/** Closes this very message's card (by identity), leaving the others: for a toast's own button. */
export const dismissStatusMessage = (message: StatusMessage) => {
    const entry = useStatusMessageStore.getState().entries.find(candidate => candidate.message === message);
    if (entry) dismissToast(entry.key);
};

/**
 * How long an operation's loader waits before it shows. A load that ends sooner shows nothing at all,
 * neither the loader nor its result: a toast that flashes up and away for a quick answer only distracts.
 */
export const STATUS_LOADING_DELAY_MS = 300;

/** Loaders begun but not shown yet: activity id → the timer that shows it, and the channel it shows in. */
const pendingLoaders = new Map<number, { timer: ReturnType<typeof setTimeout>; channel: StatusChannel }>();

/** Shows a loader in its channel's place, unless an error holds that place. */
const showLoader = (message: StatusMessage & { channel: StatusChannel }) => {
    updateStatusChannel(message.channel, shown => (shown?.type === 'error' ? shown : message));
};

/** Takes a loader out of waiting; says whether it was still waiting (so it never showed). */
const settlePending = (loading: StatusMessage): boolean => {
    const id = loading.activityId;
    const pending = id === undefined ? undefined : pendingLoaders.get(id);
    if (id === undefined || pending === undefined) return false;
    clearTimeout(pending.timer);
    pendingLoaders.delete(id);
    return true;
};

/** Takes every loader still waiting to show in `channel` out of waiting: none of them shows any more. */
export const settleWaitingStatusLoaders = (channel: StatusChannel) => {
    pendingLoaders.forEach((pending, id) => {
        if (pending.channel !== channel) return;
        clearTimeout(pending.timer);
        pendingLoaders.delete(id);
    });
};

/** Forgets every loader still waiting to show. For tests: a play one case left in flight must not show its loader in the next. */
export const dropWaitingStatusLoaders = (): void => {
    pendingLoaders.forEach(pending => clearTimeout(pending.timer));
    pendingLoaders.clear();
};

/** Changes this operation's own card wherever it is, only while it is still a loader. */
const updateOwnLoader = (loading: StatusMessage, update: (shown: StatusMessage) => StatusMessage | null) => {
    if (loading.activityId === undefined) return;
    useStatusMessageStore.getState().updateActivity(loading.activityId, shown => (shown.activity === 'loading' ? update(shown) : shown));
};

/**
 * Starts one owned loading toast in `channel`, shown after `STATUS_LOADING_DELAY_MS` in that channel's place;
 * an error there keeps its place. `isCurrent` says whether the operation is still wanted when the delay ends:
 * one overtaken meanwhile (a newer play) shows nothing, even if it has not yet found out and cancelled its loader.
 */
export const beginStatusLoading = (text: string, { channel, isCurrent }: { channel: StatusChannel; isCurrent?: () => boolean }): StatusMessage => {
    const id = ++activitySequence;
    const message = { type: 'info', activity: 'loading', activityId: id, text, persistent: true, channel } satisfies StatusMessage;
    const timer = setTimeout(() => {
        pendingLoaders.delete(id);
        if (!isCurrent || isCurrent()) showLoader(message);
    }, STATUS_LOADING_DELAY_MS);
    pendingLoaders.set(id, { timer, channel });
    return message;
};

/** Only this operation's still-visible loader becomes its result; one that never showed ends silently. */
export const completeStatusLoading = (loading: StatusMessage | null, text: string): void => {
    if (!loading || settlePending(loading)) return;
    updateOwnLoader(loading, shown => ({ type: 'success', activity: 'success', activityId: shown.activityId, channel: shown.channel, text, durationMs: 850 }));
};

/** A failed operation turns its own shown loader into the failure; one that never showed ends silently. */
export const failStatusLoading = (loading: StatusMessage | null, text: string): void => {
    if (!loading || settlePending(loading)) return;
    updateOwnLoader(loading, shown => ({ type: 'error', activity: 'error', activityId: shown.activityId, channel: shown.channel, text }));
};

/** Drops only the cancelled operation's own loader, shown or still waiting; the other cards stay. */
export const cancelStatusLoading = (loading: StatusMessage | null): void => {
    if (!loading || settlePending(loading)) return;
    updateOwnLoader(loading, () => null);
};

/** Changes what this operation's loader says (a retry); one still waiting shows at once with the new words. */
export const reviseStatusLoading = (loading: StatusMessage | null, patch: Partial<StatusMessage>): void => {
    if (!loading) return;
    if (settlePending(loading)) {
        if (loading.channel !== undefined) showLoader({ ...loading, ...patch, channel: loading.channel });
        return;
    }
    updateOwnLoader(loading, shown => ({ ...shown, ...patch }));
};

/** `message` as the result of the loader `shown`, when it is one: it keeps the loader's activity id. */
const asResultOf = (shown: StatusMessage | null, message: StatusMessage): StatusMessage => (
    (message.type === 'success' || message.type === 'error') && shown?.activity === 'loading' && shown.activityId !== undefined
        ? { ...message, activity: message.type, activityId: shown.activityId }
        : message
);

/** A result told in a channel whose card is still a loader becomes that loader's result (the loader's strokes
 *  morph into it). Decorate before callers retain a toast by identity (for example a skip countdown). */
export const withStatusLoadingResult = (message: StatusMessage): StatusMessage => {
    if (message.channel === undefined) return message;
    const shown = liveEntries(useStatusMessageStore.getState()).find(entry => entry.message.channel === message.channel)?.message;
    return asResultOf(shown ?? null, message);
};

/**
 * Says an operation's result (or what it waits on, such as a click to play) in its channel. The operation's
 * loader still waiting to show (`loading`; without it, every loader waiting in that channel) no longer shows,
 * so it cannot cover the result later, nor stay up once the result was closed. A loader shown there morphs
 * into the result. A countdown whose timer still runs there keeps its place: its cancel button and its timer
 * go together. One that stopped does not keep a result off the screen.
 */
export const sayStatusResult = (message: StatusMessage & { channel: StatusChannel }, loading?: StatusMessage | null): void => {
    if (loading) settlePending(loading);
    else settleWaitingStatusLoaders(message.channel);
    updateStatusChannel(message.channel, shown => (shown?.countdown?.isRunning?.() ? shown : asResultOf(shown, message)));
};

/**
 * The channel's card once `loading`'s operation has loaded: its own loader's result, morphed in place, stays;
 * anything else there (the song before's failure, a result that took this loader's card) goes.
 */
export const keepOwnLoadedCard = (loading: StatusMessage | null) => (card: StatusMessage | null): StatusMessage | null => (
    loading && card?.activityId === loading.activityId && card?.activity === 'success' ? card : null
);
