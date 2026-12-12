import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    countsAsSourceFailure,
    createLyricFallbackGate,
    lyricFallbackFailureOf,
    LyricFallbackGateError,
} from '@/services/lyricFallback/gate';
import { LyricFallbackRequestError } from '@/services/lyricFallback/transport';
import { OnlineProviderError } from '@/types/onlineMusic';
import type { LyricSourceFallbackAccess } from '@/utils/lyrics/lyricSources';
import type { SongResult } from '@/types';

// test/unit/lyricFallback/gate.test.ts
// The anonymous lyric fallback's gate (src/services/lyricFallback/gate.ts) on single cases: what is kept and for how
// long, what a call is keyed by, how a joined call's priority counts, and what a failure counts as. The orders of
// calls, failures and the clock are the formal model's (test/formal/lyricFallbackGate.model.test.ts).

const fakeClock = () => {
    let now = 1_000;
    const timers: Array<{ due: number; callback: () => void }> = [];
    return {
        clock: {
            now: () => now,
            schedule: (callback: () => void, ms: number) => {
                const timer = { due: now + ms, callback };
                timers.push(timer);
                return () => { timers.splice(timers.indexOf(timer), 1); };
            },
        },
        /** Moves the clock on by `ms`, firing what falls due on the way. */
        advance: async (ms: number) => {
            const until = now + ms;
            for (;;) {
                const next = timers.filter(timer => timer.due <= until).sort((a, b) => a.due - b.due)[0];
                if (!next) break;
                timers.splice(timers.indexOf(next), 1);
                now = next.due;
                next.callback();
                await Promise.resolve();
            }
            now = until;
            await new Promise<void>((resolve) => { setImmediate(resolve); });
        },
    };
};

const song = (id: number): SongResult => ({ id, name: 'Song', artists: [], album: { id: 0, name: '' } } as unknown as SongResult);

const fakeAccess = () => ({
    search: vi.fn(async (query: string) => (query === 'none' ? [] : [song(1)])),
    fetch: vi.fn(async () => ({ lyrics: null, isPureMusic: true })),
    songKey: (value: Pick<SongResult, 'id'>) => String(value.id),
    getChorusRanges: vi.fn(async () => [{ startTime: 1, endTime: 2 }]),
    getSongDetail: vi.fn(async () => null),
    sharesChorusRanges: true,
}) satisfies LyricSourceFallbackAccess;

const target = { title: 't', artist: 'a', durationMs: 0 };

afterEach(() => {
    vi.restoreAllMocks();
});

describe('lyricFallback gate · what is kept', () => {
    it('keeps a search by its words and limit for ten minutes, an empty one for the empty time, a failure not at all', async () => {
        const { clock, advance } = fakeClock();
        // No spacing between starts: the clock only moves where the test moves it.
        const gate = createLyricFallbackGate({ clock, limits: { spacingMs: 0, perWindow: 100 } });
        const access = fakeAccess();
        const reached = gate.reach('qq', access, 'foreground');

        await reached.search('song', 10);
        await reached.search('song', 10);
        await reached.search('song', 5);
        expect(access.search).toHaveBeenCalledTimes(2);

        await advance(10 * 60_000);
        await reached.search('song', 10);
        expect(access.search).toHaveBeenCalledTimes(3);

        await reached.search('none', 10);
        await reached.search('none', 10);
        expect(access.search).toHaveBeenCalledTimes(4);

        access.search.mockRejectedValueOnce(new Error('broken'));
        await expect(reached.search('again', 10)).rejects.toThrow('broken');
        await reached.search('again', 10);
        expect(access.search).toHaveBeenCalledTimes(6);
    });

    it('keys a lyric by the song and the chorus lent to it, and keeps a chorus for the whole run', async () => {
        const { clock, advance } = fakeClock();
        const gate = createLyricFallbackGate({ clock, limits: { spacingMs: 0 } });
        const access = fakeAccess();
        const reached = gate.reach('kugou', access, 'foreground');

        await reached.fetch(song(1), { chorusRanges: [] });
        await reached.fetch(song(1), { chorusRanges: [] });
        await reached.fetch(song(1), { chorusRanges: [{ startTime: 3, endTime: 4 }] });
        await reached.fetch(song(2), { chorusRanges: [] });
        expect(access.fetch).toHaveBeenCalledTimes(3);

        await reached.getChorusRanges(7);
        await advance(24 * 60 * 60_000);
        await reached.getChorusRanges(7);
        expect(access.getChorusRanges).toHaveBeenCalledTimes(1);
        expect(reached.sharesChorusRanges).toBe(true);
        expect(reached.songKey(song(9))).toBe('9');
    });

    it('lets the oldest kept answer go once a member holds its most', async () => {
        const { clock } = fakeClock();
        const cache = {
            entries: { search: { max: 2, ttlMs: 60_000 }, lyrics: { max: 2, ttlMs: 60_000 }, detail: { max: 2, ttlMs: 60_000 }, chorus: { max: 2, ttlMs: 60_000 } },
            emptyTtlMs: 60_000,
        };
        const gate = createLyricFallbackGate({ clock, cache, limits: { spacingMs: 0 } });
        const access = fakeAccess();
        const reached = gate.reach('qq', access, 'foreground');
        await reached.search('a', 1);
        await reached.search('b', 1);
        await reached.search('a', 1);
        await reached.search('c', 1);
        expect(gate.view('qq').cached.map(entry => entry.key)).toEqual(['1\u0000a', '1\u0000c']);
    });
});

describe('lyricFallback gate · order and time', () => {
    it('raises a waiting call to the priority of a caller who joins it', async () => {
        const { clock, advance } = fakeClock();
        const gate = createLyricFallbackGate({ clock, limits: { concurrency: 1, spacingMs: 0 } });
        const started: string[] = [];
        const work = (key: string) => () => new Promise<string>((resolve) => {
            started.push(key);
            setTimeout(() => resolve(key), 0);
        });
        const first = gate.run('qq', { kind: 'search', key: 'first', priority: 'background', work: work('first') });
        const older = gate.run('qq', { kind: 'search', key: 'older', priority: 'background', work: work('older') });
        const newer = gate.run('qq', { kind: 'search', key: 'newer', priority: 'background', work: work('newer') });
        const joined = gate.run('qq', { kind: 'search', key: 'newer', priority: 'foreground', work: work('newer') });
        expect(gate.view('qq').queued.map(job => `${job.key}:${job.priority}`)).toEqual(['older:background', 'newer:foreground']);
        await advance(1);
        await Promise.all([first, older, newer, joined]);
        expect(started).toEqual(['first', 'newer', 'older']);
    });

    it('times a background call from its start, so that a long queue does not time it out; a late request keeps its place', async () => {
        const { clock, advance } = fakeClock();
        const gate = createLyricFallbackGate({ clock, limits: { concurrency: 1, spacingMs: 0 } });
        let release: () => void = () => {};
        const blocking = gate.run('qq', { kind: 'search', key: 'slow', priority: 'background', work: () => new Promise<void>((resolve) => { release = resolve; }) });
        const waiting = gate.run('qq', { kind: 'lyrics', key: 'queued', priority: 'background', work: async () => 'done' });
        const foreground = gate.run('qq', { kind: 'detail', key: 'fg', priority: 'foreground', work: async () => 'fg' });
        const answerOf = (promise: Promise<unknown>) => promise.then(() => 'answered', (error: unknown) => (error as LyricFallbackGateError).reason);
        const foregroundAnswer = answerOf(foreground);
        const blockingAnswer = answerOf(blocking);

        await advance(20_000);
        await expect(foregroundAnswer).resolves.toBe('timeout');
        expect(gate.view('qq').queued.map(job => job.key)).toEqual(['queued']);
        release();
        await advance(0);
        await expect(waiting).resolves.toBe('done');
        // The slow call's caller had its answer by the time limit; its request held the place until it ended.
        await expect(blockingAnswer).resolves.toBe('timeout');
    });
});

describe('lyricFallback gate · failures', () => {
    it('reads what a failure counts as from its kind, else from its status or its type', () => {
        expect(lyricFallbackFailureOf(new LyricFallbackRequestError('rate-limited', 'x', 429))).toBe('rate-limited');
        expect(lyricFallbackFailureOf(new LyricFallbackRequestError('network', 'x'))).toBe('network');
        expect(lyricFallbackFailureOf(new LyricFallbackRequestError('refused', 'x'))).toBe('other');
        expect(lyricFallbackFailureOf(new LyricFallbackRequestError('http', 'x', 403))).toBe('other');
        expect(lyricFallbackFailureOf(Object.assign(new Error('risk code'), { kind: 'rate-limited' }))).toBe('rate-limited');
        expect(lyricFallbackFailureOf({ httpStatus: 403 })).toBe('rate-limited');
        expect(lyricFallbackFailureOf(new TypeError('fetch failed'))).toBe('network');
        expect(lyricFallbackFailureOf(new DOMException('late', 'TimeoutError'))).toBe('network');
        expect(lyricFallbackFailureOf(new LyricFallbackGateError('timeout', 'late'))).toBe('other');
        expect(lyricFallbackFailureOf(new Error('parse'))).toBe('other');
    });

    it('counts a source\'s network, invalid-response and rate-limited failures, and nothing else', () => {
        expect(countsAsSourceFailure(new OnlineProviderError('network', 'x'))).toBe(true);
        expect(countsAsSourceFailure(new OnlineProviderError('invalid-response', 'x'))).toBe(true);
        expect(countsAsSourceFailure(new OnlineProviderError('unavailable', 'x', 'qq', undefined, 429))).toBe(true);
        expect(countsAsSourceFailure(new OnlineProviderError('unavailable', 'x', 'qq', undefined, undefined, 30_000))).toBe(true);
        expect(countsAsSourceFailure(new OnlineProviderError('auth-required', 'x'))).toBe(false);
        expect(countsAsSourceFailure(new Error('x'))).toBe(false);
    });

    it('pauses on the third network failure in a row; another failure in between starts the count again', async () => {
        const { clock } = fakeClock();
        const gate = createLyricFallbackGate({ clock, limits: { spacingMs: 0 } });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fail = (error: unknown, key: string) => gate.run('qq', { kind: 'search', key, priority: 'foreground', work: () => Promise.reject(error) }).catch(() => undefined);
        await fail(new LyricFallbackRequestError('network', 'x'), '1');
        await fail(new LyricFallbackRequestError('network', 'x'), '2');
        await fail(new Error('parse'), '3');
        await fail(new LyricFallbackRequestError('network', 'x'), '4');
        await fail(new LyricFallbackRequestError('network', 'x'), '5');
        expect(gate.paused('qq')).toBe(false);
        await fail(new LyricFallbackRequestError('network', 'x'), '6');
        expect(gate.paused('qq')).toBe(true);
        expect(gate.paused('kugou')).toBe(false);
        await expect(gate.run('qq', { kind: 'search', key: '7', priority: 'foreground', work: async () => 1 })).rejects.toMatchObject({ reason: 'paused' });
    });

    it('closes a half-open breaker only on an answer: a broken answer leaves it half-open, a refusal at the start is not heard', async () => {
        const { clock, advance } = fakeClock();
        const gate = createLyricFallbackGate({ clock, limits: { spacingMs: 0 } });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const once = (key: string, work: () => Promise<unknown>) => gate.run('qq', { kind: 'search', key, priority: 'foreground', work }).catch(() => undefined);
        await once('limited', () => Promise.reject(new LyricFallbackRequestError('rate-limited', 'x', 429)));
        expect(gate.view('qq').breaker).toBe('open');
        await advance(5 * 60_000);
        expect(gate.view('qq').breaker).toBe('half-open');

        await once('broken', () => Promise.reject(new Error('unreadable answer')));
        expect(gate.view('qq').breaker).toBe('half-open');
        await once('refused', () => Promise.reject(new LyricFallbackGateError('off', 'off')));
        expect(gate.view('qq').breaker).toBe('half-open');
        await once('answered', async () => ['x']);
        expect(gate.view('qq').breaker).toBe('closed');
    });
});
