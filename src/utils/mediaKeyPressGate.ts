// src/utils/mediaKeyPressGate.ts
// One physical press can reach two paths: the three keys the main process holds on globalShortcut
// (useMediaKeyTakeoverBridge), and the app's own media session, navigator.mediaSession
// (useMediaSessionBridge). Both share this record, so one press runs once - and only that one press:
// two presses of the listener's own, however quickly they follow each other, are two.

/** What one press is called on Folia's side: the taskbar buttons, the shortcuts and the media session. */
export type MediaKeyPressAction = 'previous' | 'play-pause' | 'next';

/**
 * One press, as the main process names it. It numbers every key the system hands it (electron/mediaKeys.cjs),
 * so the same physical press arriving on both paths carries the same number and a second press of the
 * listener's carries another. A press read on the media session's path alone carries none: nothing there
 * numbers it, and the fallback window below is the only thing that path has.
 */
export type MediaKeyPressId = number;

/**
 * How long a press the media session reports alone is still taken for a repeat of one the main process
 * has just reported. That path names no press of its own, so the one thing it can be compared by is the
 * action and the moment: this window only ever covers a press no key of Folia's took, since a press with
 * a number is settled by the number.
 */
export const SAME_PRESS_MS = 120;

/** A press with a number was already run, or one without a number is that press arriving again. */
export type MediaKeyPressRecord = {
    action: MediaKeyPressAction;
    atMs: number;
    /** The main process's number for that press: null for one heard on the media session's path alone. */
    pressId: MediaKeyPressId | null;
};

/** The last press run, as the record above keeps it. */
export type MediaKeyPressGate = {
    /** True and recorded when this press may run; false for the same press arriving on the other path. */
    claim: (action: MediaKeyPressAction, pressId?: MediaKeyPressId | null) => boolean;
};

/**
 * Whether this press is one that already ran: the same number, or - for a press the media session names
 * without a number - the same action inside the fallback window, which is that path's only way to say
 * "this is the press the main process just ran".
 */
export const isRepeatedMediaKeyPress = (
    previous: MediaKeyPressRecord | null,
    action: MediaKeyPressAction,
    pressId: MediaKeyPressId | null,
    nowMs: number,
): boolean => {
    if (previous === null) return false;
    // Two numbered presses are one press only by their number: the listener's own second tap carries
    // another number, however soon it comes, and must run.
    if (previous.pressId !== null && pressId !== null) return previous.pressId === pressId;
    // One of the two carries no number: that is the media session's path, which cannot say which press
    // it heard. The action and the moment are all it has, and they only reach a moment back.
    if (previous.action !== action) return false;
    return nowMs - previous.atMs < SAME_PRESS_MS;
};

export const createMediaKeyPressGate = (now: () => number = () => performance.now()): MediaKeyPressGate => {
    let last: MediaKeyPressRecord | null = null;
    return {
        claim(action, pressId = null) {
            const atMs = now();
            if (isRepeatedMediaKeyPress(last, action, pressId, atMs)) return false;
            last = { action, atMs, pressId };
            return true;
        },
    };
};

/** The one both paths share (see the file header): a press runs from one of them only. */
export const mediaKeyPressGate = createMediaKeyPressGate();
