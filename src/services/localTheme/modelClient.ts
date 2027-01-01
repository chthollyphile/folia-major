import type { ModelInput, ModelKind, ModelOutput, ModelReply } from './inference';

// A worker per requested SDK keeps a failed import from poisoning the other model's module cache.
const REQUEST_TIMEOUT_MS = 20_000;
const IDLE_MS = 5 * 60_000;

const startWorker = () => new Worker(new URL('./themeModel.worker.ts', import.meta.url), { type: 'module' });

/** Replies belong to the request that sent them. Errors retire that worker, idle time releases its model. */
export const createModelChannel = (start = startWorker) => {
    type Pending = {
        kind: ModelKind;
        resolve: (result: ModelOutput[ModelKind]) => void;
        reject: (error: Error) => void;
        timeout: ReturnType<typeof setTimeout>;
    };
    const pending = new Map<number, Pending>();
    let worker: Worker | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let nextId = 0;

    const stop = () => {
        clearTimeout(idle);
        if (worker) {
            worker.onmessage = worker.onmessageerror = worker.onerror = null;
            worker.terminate();
            worker = undefined;
        }
        for (const task of pending.values()) {
            clearTimeout(task.timeout);
            task.reject(new Error('Local theme model unavailable'));
        }
        pending.clear();
    };

    const open = () => {
        const active = start();
        active.onerror = active.onmessageerror = stop;
        active.onmessage = ({ data }: MessageEvent<ModelReply>) => {
            const task = pending.get(data.id);
            if (!task) return;
            if (!data.result && (task.kind !== 'lyrics' || data.unavailable)) {
                stop();
                return;
            }
            pending.delete(data.id);
            clearTimeout(task.timeout);
            if (data.result) task.resolve(data.result);
            else task.reject(new Error('Lyric colours unavailable'));
            if (!pending.size) idle = setTimeout(stop, IDLE_MS);
        };
        return active;
    };

    return <T extends ModelKind>(kind: T, input: ModelInput[T]) => new Promise<ModelOutput[T]>((resolve, reject) => {
        // The renderer's index, rather than the worker chunk under assets/, owns Vite's relative base.
        const root = new URL(`${import.meta.env.BASE_URL}folia-models/`, document.baseURI).href;
        clearTimeout(idle);
        worker ??= open();
        const id = ++nextId;
        pending.set(id, { kind, resolve: result => resolve(result as ModelOutput[T]), reject, timeout: setTimeout(stop, REQUEST_TIMEOUT_MS) });
        try {
            worker.postMessage({ id, root, kind, input });
        } catch {
            stop();
        }
    });
};

export const createModelClient = <K extends ModelKind>(kind: K, start = startWorker) => {
    const channel = createModelChannel(start);
    return (input: ModelInput[K]) => channel(kind, input);
};

// Full-song colours and variations share one module instance, one set of weights and one encoding.
const fusion = createModelChannel();
export const generateLocalTheme = (input: ModelInput['fusion']) => fusion('fusion', input);
export const paintLocalLyrics = (input: ModelInput['lyrics']) => fusion('lyrics', input);
export const selectLocalWordColors = createModelClient('nano');
