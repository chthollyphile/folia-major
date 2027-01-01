// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createModelChannel, createModelClient } from '@/services/localTheme/modelClient';
import type { ModelReply, ModelRequest } from '@/services/localTheme/inference';
import { explore, type FormalAction } from './explorer';

// Three songs cover reordered replies, a shared failure and a retry following that failure.
class ModelWorker {
    onmessage: ((event: { data: ModelReply }) => void) | null = null;
    onerror: (() => void) | null = null;
    requests: ModelRequest[] = [];
    stopped = false;
    postMessage(request: ModelRequest) { this.requests.push(request); }
    terminate() { this.stopped = true; }
}

const setup = () => {
    const workers: ModelWorker[] = [];
    const send = createModelClient('nano', () => {
        const worker = new ModelWorker();
        workers.push(worker);
        return worker as unknown as Worker;
    });
    const answers: string[] = [];
    return {
        workers, answers,
        ask() {
            const index = answers.length;
            answers.push('waiting');
            void send({ text: String(index), light: '#ffffff', dark: '#111111' }).then(
                result => { answers[index] = result.wordColors.light[0].word; },
                () => { answers[index] = 'failed'; },
            );
        },
    };
};

type System = ReturnType<typeof setup>;
const observe = ({ answers, workers }: System) => ({
    answers: [...answers],
    active: workers.filter(worker => !worker.stopped).length,
    posted: workers.flatMap(worker => worker.stopped ? [] : worker.requests.map(request => request.id)),
    timers: vi.getTimerCount(),
});
const actions = (system: System): FormalAction<System>[] => {
    const steps: FormalAction<System>[] = [];
    if (system.answers.length < 3) steps.push({ label: 'ask', run: s => s.ask() });
    const worker = system.workers.at(-1);
    if (!worker || worker.stopped) return steps;
    steps.push({ label: 'crash', run: () => worker.onerror?.() });
    steps.push({ label: 'timeout', run: () => { vi.runAllTimers(); } });
    for (const { id, input, kind } of worker.requests) {
        if (kind !== 'nano') throw new Error('unexpected model');
        const word = input.text;
        // Repeating a completed message must be harmless while a newer song is waiting.
        steps.push({ label: `answer ${word}`, run: () => worker.onmessage?.({ data: { id, result: {
            wordColors: { light: [{ word, color: '#123456' }], dark: [] }, occurrences: [],
        } } }) });
        if (system.answers[Number(word)] === 'waiting') {
            steps.push({ label: `unavailable ${word}`, run: () => worker.onmessage?.({ data: { id, result: null } }) });
        }
    }
    return steps;
};

afterEach(() => { vi.useRealTimers(); });

it('isolates a palette error from a concurrent theme and releases both on a worker timeout', async () => {
    vi.useFakeTimers();
    const result = await explore({
        name: 'shared theme and lyric worker',
        setup() {
            const worker = new ModelWorker();
            const channel = createModelChannel(() => worker as unknown as Worker);
            const answers = ['waiting', 'waiting'];
            const song = { lyrics: 'summer' };
            void channel('fusion', { song }).then(
                () => { answers[0] = 'theme'; }, () => { answers[0] = 'failed'; },
            );
            void channel('lyrics', { song, light: '#eeeeee', dark: '#111111' }).then(
                () => { answers[1] = 'palette'; }, () => { answers[1] = 'failed'; },
            );
            return { worker, answers };
        },
        observe: s => ({ answers: [...s.answers], stopped: s.worker.stopped, timers: vi.getTimerCount() }),
        actions: s => s.worker.stopped ? [] : [
            { label: 'timeout', run: () => { vi.runAllTimers(); } },
            { label: 'palette failure', run: () => s.worker.onmessage?.({ data: { id: 2, result: null } }) },
            { label: 'theme success', run: () => s.worker.onmessage?.({ data: {
                id: 1, result: { wordColors: { light: [], dark: [] }, occurrences: [] },
            } }) },
            { label: 'lost module', run: () => s.worker.onmessage?.({ data: { id: 2, result: null, unavailable: true } }) },
        ],
        maxDepth: 6,
        teardown: () => { vi.clearAllTimers(); },
        invariants: {
            'no dangling timeout': state => state.stopped && (state.timers || state.answers.includes('waiting')) ? 'worker leaked' : null,
        },
        transitions: {
            'bad palette does not cancel generation': (a, action, b) => action === 'palette failure'
                && (a.answers[0] !== b.answers[0] || b.answers[1] !== 'failed') ? 'failure crossed jobs' : null,
            'valid generation is delivered': (_, action, b) => action === 'theme success' && b.answers[0] !== 'theme' ? 'lost theme' : null,
        },
        eventually: {
            'timeouts release all jobs': {
                drive: () => { vi.runAllTimers(); },
                holds: state => state.stopped && state.timers === 0 && !state.answers.includes('waiting') ? null : 'jobs pending',
            },
        },
    });
    expect(result.exhausted).toBe(true);
});

it('settles the right songs and eventually frees the worker for every event order', async () => {
    vi.useFakeTimers();
    const result = await explore({
        name: 'local theme model worker',
        setup, observe, actions,
        teardown: () => { vi.clearAllTimers(); },
        maxDepth: 12,
        invariants: {
            'one shared worker': s => s.active <= 1 ? null : 'duplicate model in memory',
            'no cross-delivery': s => s.answers.every((a, i) => ['waiting', 'failed', String(i)].includes(a)) ? null : 'wrong song',
            'every request has a deadline': s => {
                const waiting = s.answers.filter(a => a === 'waiting').length;
                return s.timers === (waiting || s.active) && (!waiting || s.active) ? null : 'lost deadline or leaked idle timer';
            },
        },
        transitions: {
            'a new song starts even after failure': (_, label, after) => label !== 'ask' || after.answers.at(-1) === 'waiting' ? null : 'no retry',
            'a reply resolves only its request': (before, label, after) => {
                if (!label.startsWith('answer ')) return null;
                const index = label.split(' ')[1];
                return after.answers.every((a, i) => a === (String(i) === index ? index : before.answers[i])) ? null : 'incorrect resolution';
            },
            'failure releases all waiters': (_, label, after) => /^(crash|timeout|unavailable)/.test(label)
                && (after.active || after.answers.includes('waiting')) ? 'stuck worker' : null,
        },
        eventually: {
            'idle releases the model': {
                drive: () => { vi.runAllTimers(); },
                holds: s => s.active || s.timers || s.answers.includes('waiting') ? 'did not settle' : null,
            },
        },
    });
    expect(result.exhausted).toBe(true);
});
