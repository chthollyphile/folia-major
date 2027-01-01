// src/services/localMetadataCoverLane.ts
// The scheduler the covers an automatic metadata match switched songs to are downloaded in, apart from the searches, so
// a search slot is free again as soon as the match is written. At most `concurrency` downloads at once, one per song at
// a time; the last cover asked for a song wins, whoever asked (one still waiting is replaced, one running is aborted and
// the new one waits until it has ended, so the old download never writes after the new one). Urgent requests start
// before the others waiting. Every request has an owner: dropping some songs or cancelling, for one owner or for all,
// aborts those downloads and forgets the waiting ones; an aborted download keeps its song and its slot until it ends.
// Every submit ends once: 'done', 'failed', or 'dropped' when replaced, dropped or cancelled, told to its `onEnd`
// before the lane's listeners hear of the change. Knows nothing of covers: the download is `deps.download`.
// Model: test/formal/localMetadataCoverLane.model.test.ts.

export type LocalMetadataCoverResult = 'done' | 'failed' | 'dropped';

export interface LocalMetadataCoverLaneDeps {
    /**
     * Downloads one cover and writes it where it goes. Must write nothing once `signal` is aborted. False or a throw is
     * 'failed', unless the signal was aborted ('dropped' either way).
     */
    download: (songId: string, coverUrl: string, signal: AbortSignal) => Promise<boolean>;
    concurrency?: number;
}

export interface LocalMetadataCoverSubmitOptions {
    /** Who asked: drop and cancel can be limited to one owner. */
    owner?: string;
    /** Starts before the waiting requests that are not urgent (someone is watching it). */
    urgent?: boolean;
    /** Hears once how the request ended, before the progress listeners hear of it. */
    onEnd?: (result: LocalMetadataCoverResult) => void;
}

export interface LocalMetadataCoverProgress {
    /** A download waiting or running. */
    active: boolean;
    pending: number;
    running: number;
}

export interface LocalMetadataCoverLaneState {
    pending: ReadonlyArray<{ songId: string; owner: string; urgent: boolean }>;
    running: ReadonlyArray<{ songId: string; owner: string }>;
}

export interface LocalMetadataCoverLane {
    /** Asks for this song's cover; replaces what anyone asked for the song before. */
    submit: (songId: string, coverUrl: string, options?: LocalMetadataCoverSubmitOptions) => void;
    /**
     * Lets go of these songs only: their running downloads are aborted, their waiting ones forgotten. With `owner`, only
     * the requests that owner made (a song asked again by someone else is left alone).
     */
    drop: (songIds: readonly string[], owner?: string) => void;
    /** Drops every song, or with `owner` every request that owner made. */
    cancel: (owner?: string) => void;
    /** The whole lane, or with `owner` that owner's requests only (a fresh object then). */
    getProgress: (owner?: string) => LocalMetadataCoverProgress;
    /** Resolves once no more than `limit` requests wait (running ones not counted), or when `signal` aborts. */
    whenPendingAtMost: (limit: number, signal?: AbortSignal) => Promise<void>;
    /** Resolves once no download of this song is running (at once when none is). */
    whenSettled: (songId: string) => Promise<void>;
    getState: () => LocalMetadataCoverLaneState;
    subscribe: (listener: () => void) => () => void;
}

interface Request {
    songId: string;
    coverUrl: string;
    owner: string;
    urgent: boolean;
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
    const running = new Map<string, { request: Request; controller: AbortController }>();
    const listeners = new Set<() => void>();
    const roomWaiters = new Set<{ limit: number; resolve: () => void }>();
    const settleWaiters = new Map<string, Array<() => void>>();
    let progress: LocalMetadataCoverProgress = { active: false, pending: 0, running: 0 };

    const isActive = () => pending.size > 0 || running.size > 0;

    const emit = () => {
        progress = { active: isActive(), pending: pending.size, running: running.size };
        roomWaiters.forEach((waiter) => {
            if (pending.size > waiter.limit) return;
            roomWaiters.delete(waiter);
            waiter.resolve();
        });
        listeners.forEach(listener => {
            try {
                listener();
            } catch (error) {
                console.error('[LocalMetadataCover] A progress listener threw:', error);
            }
        });
    };

    const settle = (request: Request, controller: AbortController, result: LocalMetadataCoverResult) => {
        if (running.get(request.songId)?.controller === controller) {
            running.delete(request.songId);
            settleWaiters.get(request.songId)?.forEach(resolve => resolve());
            settleWaiters.delete(request.songId);
        }
        end(request, controller.signal.aborted ? 'dropped' : result);
        pump();
        emit();
    };

    const start = (request: Request) => {
        const controller = new AbortController();
        running.set(request.songId, { request, controller });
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
        // Urgent ones first, each group in the order asked. A song still running stays for after it has ended.
        for (const urgent of [true, false]) {
            for (const [songId, request] of pending) {
                if (running.size >= concurrency) return;
                if (request.urgent !== urgent || running.has(songId)) continue;
                pending.delete(songId);
                start(request);
            }
        }
    }

    const forget = (songId: string, owner?: string) => {
        const current = running.get(songId);
        if (current && (owner === undefined || current.request.owner === owner)) current.controller.abort();
        const waiting = pending.get(songId);
        if (!waiting || (owner !== undefined && waiting.owner !== owner)) return;
        pending.delete(songId);
        end(waiting, 'dropped');
    };

    const count = (owner: string): LocalMetadataCoverProgress => {
        let waiting = 0;
        let downloading = 0;
        pending.forEach((request) => { if (request.owner === owner) waiting += 1; });
        running.forEach(({ request }) => { if (request.owner === owner) downloading += 1; });
        return { active: waiting + downloading > 0, pending: waiting, running: downloading };
    };

    return {
        submit: (songId, coverUrl, options = {}) => {
            forget(songId);
            pending.set(songId, { songId, coverUrl, owner: options.owner ?? '', urgent: Boolean(options.urgent), onEnd: options.onEnd });
            pump();
            emit();
        },
        drop: (songIds, owner) => {
            if (songIds.length === 0) return;
            songIds.forEach(songId => forget(songId, owner));
            emit();
        },
        cancel: (owner) => {
            [...running.keys(), ...pending.keys()].forEach(songId => forget(songId, owner));
            emit();
        },
        getProgress: owner => (owner === undefined ? progress : count(owner)),
        whenPendingAtMost: (limit, signal) => new Promise<void>((resolve) => {
            if (pending.size <= limit || signal?.aborted) {
                resolve();
                return;
            }
            const waiter = { limit, resolve: () => { signal?.removeEventListener('abort', onAbort); resolve(); } };
            const onAbort = () => {
                roomWaiters.delete(waiter);
                resolve();
            };
            roomWaiters.add(waiter);
            signal?.addEventListener('abort', onAbort, { once: true });
        }),
        whenSettled: songId => new Promise<void>((resolve) => {
            if (!running.has(songId)) {
                resolve();
                return;
            }
            settleWaiters.set(songId, [...(settleWaiters.get(songId) ?? []), resolve]);
        }),
        getState: () => ({
            pending: [...pending.values()].map(({ songId, owner, urgent }) => ({ songId, owner, urgent })),
            running: [...running.values()].map(({ request }) => ({ songId: request.songId, owner: request.owner })),
        }),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
