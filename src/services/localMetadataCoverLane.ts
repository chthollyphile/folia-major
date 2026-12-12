// src/services/localMetadataCoverLane.ts
// The scheduler the covers an automatic metadata match switched songs to are downloaded in, apart from the searches, so
// a search slot is free again as soon as the match is written. At most `concurrency` downloads at once, one per song at
// a time; the last cover asked for a song wins (one still waiting is replaced, one running is aborted and the new one
// waits until it has ended, so the old download never writes after the new one). Dropping some songs or cancelling
// aborts their downloads and forgets the waiting ones; an aborted download keeps its song and its slot until it ends.
// Every submit ends once: 'done', 'failed', or 'dropped' when replaced, dropped or cancelled, told to its `onEnd`
// before the lane's listeners hear of the change. Knows nothing of covers: the download is `deps.download`. Model: test/formal/localMetadataCoverLane.model.test.ts.

export type LocalMetadataCoverResult = 'done' | 'failed' | 'dropped';

export interface LocalMetadataCoverLaneDeps {
    /**
     * Downloads one cover and writes it where it goes. Must write nothing once `signal` is aborted. False or a throw is
     * 'failed', unless the signal was aborted ('dropped' either way).
     */
    download: (songId: string, coverUrl: string, signal: AbortSignal) => Promise<boolean>;
    concurrency?: number;
}

export interface LocalMetadataCoverProgress {
    /** A download waiting or running. */
    active: boolean;
    pending: number;
    running: number;
}

export interface LocalMetadataCoverLaneState {
    pendingSongIds: readonly string[];
    runningSongIds: readonly string[];
}

export interface LocalMetadataCoverLane {
    /**
     * Asks for this song's cover; replaces what was asked for the song before. `onEnd` hears once how it ended, before
     * the progress listeners do (so what it records is there when they look).
     */
    submit: (songId: string, coverUrl: string, onEnd?: (result: LocalMetadataCoverResult) => void) => void;
    /** Lets go of these songs only: their running downloads are aborted, their waiting ones forgotten. */
    drop: (songIds: readonly string[]) => void;
    cancel: () => void;
    getProgress: () => LocalMetadataCoverProgress;
    getState: () => LocalMetadataCoverLaneState;
    subscribe: (listener: () => void) => () => void;
}

interface Request {
    songId: string;
    coverUrl: string;
    onEnd?: (result: LocalMetadataCoverResult) => void;
}

/**
 * Two at once: a cover is one request to an image host, quick next to a search, and the lane must not outrun the
 * searches that feed it by so much that a cancel leaves a long tail of downloads to abort.
 */
const DEFAULT_CONCURRENCY = 2;

const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';

const end = (request: Request, result: LocalMetadataCoverResult) => {
    try {
        request.onEnd?.(result);
    } catch (error) {
        console.error('[LocalMetadataCover] A download end listener threw:', error);
    }
};

export const createLocalMetadataCoverLane = (deps: LocalMetadataCoverLaneDeps): LocalMetadataCoverLane => {
    const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
    /** Waiting, in the order asked (a Map keeps insertion order); one per song, the latest. */
    const pending = new Map<string, Request>();
    const running = new Map<string, AbortController>();
    const listeners = new Set<() => void>();
    let progress: LocalMetadataCoverProgress = { active: false, pending: 0, running: 0 };

    const isActive = () => pending.size > 0 || running.size > 0;

    const emit = () => {
        progress = { active: isActive(), pending: pending.size, running: running.size };
        listeners.forEach(listener => {
            try {
                listener();
            } catch (error) {
                console.error('[LocalMetadataCover] A progress listener threw:', error);
            }
        });
    };

    const settle = (request: Request, controller: AbortController, result: LocalMetadataCoverResult) => {
        if (running.get(request.songId) === controller) running.delete(request.songId);
        end(request, controller.signal.aborted ? 'dropped' : result);
        pump();
        emit();
    };

    const start = (request: Request) => {
        const controller = new AbortController();
        running.set(request.songId, controller);
        let result: Promise<boolean>;
        try {
            result = deps.download(request.songId, request.coverUrl, controller.signal);
        } catch (error) {
            result = Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        result.then(
            cached => settle(request, controller, cached ? 'done' : 'failed'),
            (error: unknown) => {
                if (!controller.signal.aborted && !isAbortError(error)) {
                    console.warn('[LocalMetadataCover] A matched cover download failed:', error);
                }
                settle(request, controller, isAbortError(error) ? 'dropped' : 'failed');
            },
        );
    };

    function pump() {
        // Deleting the visited entry while iterating a Map is safe; a song still running stays for after it has ended.
        for (const [songId, request] of pending) {
            if (running.size >= concurrency) break;
            if (running.has(songId)) continue;
            pending.delete(songId);
            start(request);
        }
    }

    const forget = (songId: string) => {
        running.get(songId)?.abort();
        const waiting = pending.get(songId);
        if (!waiting) return;
        pending.delete(songId);
        end(waiting, 'dropped');
    };

    return {
        submit: (songId, coverUrl, onEnd) => {
            forget(songId);
            pending.set(songId, { songId, coverUrl, onEnd });
            pump();
            emit();
        },
        drop: (songIds) => {
            if (songIds.length === 0) return;
            songIds.forEach(forget);
            emit();
        },
        cancel: () => {
            [...running.keys(), ...pending.keys()].forEach(forget);
            emit();
        },
        getProgress: () => progress,
        getState: () => ({ pendingSongIds: [...pending.keys()], runningSongIds: [...running.keys()] }),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
