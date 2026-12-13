import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    STATUS_LOADING_DELAY_MS,
    beginStatusLoading,
    cancelStatusLoading,
    completeStatusLoading,
    dismissStatusChannel,
    dismissStatusMessage,
    dropWaitingStatusLoaders,
    failStatusLoading,
    keepOwnLoadedCard,
    reviseStatusLoading,
    sayStatusResult,
    setStatusMessage,
    updateStatusChannel,
    useStatusMessageStore,
    withStatusLoadingResult,
} from '@/stores/useStatusMessageStore';
import type { StatusChannel, StatusMessage } from '@/types';

// test/unit/stores/statusMessageStore.test.ts
// The toast stack's promises to its callers: a channel or an activity keeps one card, replaced where it stands
// with its display time started over (the revision); a message with neither merges with one that says the same;
// an owned loader is found by its id wherever it is in the stack, so one buried under later toasts still ends as
// its operation does, and a cancel drops that card alone. The updater form still sees the newest message, and the
// module-level emitter keeps one stable identity.

const entries = () => useStatusMessageStore.getState().entries;
const newest = () => useStatusMessageStore.getState().message;
const keys = () => entries().map(entry => entry.key);
const texts = () => entries().map(entry => entry.message.text);

describe('status message store', () => {
    beforeEach(() => {
        useStatusMessageStore.setState({ message: null, entries: [] });
        dropWaitingStatusLoaders();
    });

    describe('owned loaders', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => { vi.useRealTimers(); });
        const shown = (text: string, channel: StatusChannel = 'playback-load') => {
            const loading = beginStatusLoading(text, { channel });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            return loading;
        };

        it('shows nothing for a load that ends before the delay', () => {
            const quick = beginStatusLoading('quick', { channel: 'playback-load' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS - 1);
            expect(newest()).toBeNull();
            completeStatusLoading(quick, 'done');
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(newest()).toBeNull();
            const dropped = beginStatusLoading('dropped', { channel: 'playback-load' });
            cancelStatusLoading(dropped);
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(newest()).toBeNull();
        });

        it('ends silently on a failure that came before the delay', () => {
            const loading = beginStatusLoading('loading', { channel: 'playback-load' });
            failStatusLoading(loading, 'failed');
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(newest()).toBeNull();
        });

        it('shows nothing for an operation no longer wanted when the delay ends', () => {
            let wanted = true;
            beginStatusLoading('loading', { channel: 'playback-load', isCurrent: () => wanted });
            wanted = false;
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(entries()).toEqual([]);
        });

        it('lets a new play drop an older loader still waiting', () => {
            const older = beginStatusLoading('older', { channel: 'playback-load' });
            dropWaitingStatusLoaders();
            const newer = beginStatusLoading('newer', { channel: 'playback-load' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(newest()).toMatchObject({ activityId: newer.activityId });
            cancelStatusLoading(older);
            expect(newest()).toMatchObject({ activityId: newer.activityId });
        });

        it('shows a waiting loader at once when it is revised', () => {
            const loading = beginStatusLoading('loading', { channel: 'playback-load' });
            reviseStatusLoading(loading, { text: 'retrying' });
            expect(newest()).toMatchObject({ activity: 'loading', activityId: loading.activityId, text: 'retrying' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(newest()?.text).toBe('retrying');
            expect(entries()).toHaveLength(1);
        });

        it('stacks beside a toast of another channel set while it waited', () => {
            const loading = beginStatusLoading('loading', { channel: 'playback-load' });
            setStatusMessage({ type: 'info', text: 'preview', channel: 'song-theme' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(texts()).toEqual(['preview', 'loading']);
            completeStatusLoading(loading, 'done');
            expect(texts()).toEqual(['preview', 'done']);
        });

        it('does not cover an error of its own channel, and only that one', () => {
            setStatusMessage({ type: 'error', text: 'error', channel: 'playback-load' });
            const hidden = shown('loading');
            expect(texts()).toEqual(['error']);
            completeStatusLoading(hidden, 'done');
            expect(newest()?.text).toBe('error');
            setStatusMessage({ type: 'info', text: 'plain', channel: 'playback-load' });
            shown('loading');
            expect(texts()).toEqual(['loading']);
        });

        it('keeps the key and the activity when the loader morphs into its result', () => {
            const loading = shown('loading');
            const key = keys()[0];
            completeStatusLoading(loading, 'done');
            expect(keys()).toEqual([key]);
            expect(newest()).toMatchObject({ activity: 'success', activityId: loading.activityId, text: 'done', channel: 'playback-load' });
            expect(newest()?.persistent).not.toBe(true);

            const failing = shown('loading again');
            failStatusLoading(failing, 'failed');
            expect(keys()).toEqual([key]);
            expect(newest()).toMatchObject({ activity: 'error', activityId: failing.activityId, text: 'failed', channel: 'playback-load' });
        });

        it('lets the next song\'s loader take the previous song\'s card, whose late result then does nothing', () => {
            const first = shown('first');
            const second = shown('second');
            expect(entries()).toHaveLength(1);
            expect(newest()).toBe(second);
            completeStatusLoading(first, 'old result');
            failStatusLoading(first, 'old error');
            cancelStatusLoading(first);
            expect(newest()).toBe(second);
            completeStatusLoading(second, 'done');
            expect(newest()).toMatchObject({ activity: 'success', activityId: second.activityId, text: 'done' });
        });

        it('replaces the previous song\'s result in the channel with the next song\'s loader', () => {
            setStatusMessage({ type: 'success', text: 'loaded', channel: 'playback-load' });
            shown('next song');
            expect(texts()).toEqual(['next song']);
        });

        it('completes, fails and cancels a loader buried under later toasts', () => {
            const completing = shown('matching lyrics');
            setStatusMessage({ type: 'info', text: 'generating theme', channel: 'song-theme' });
            completeStatusLoading(completing, 'done');
            expect(entries().map(entry => [entry.message.text, entry.message.activity])).toEqual([['done', 'success'], ['generating theme', undefined]]);

            setStatusMessage(null);
            const failing = shown('matching lyrics');
            setStatusMessage({ type: 'info', text: 'generating theme', channel: 'song-theme' });
            failStatusLoading(failing, 'failed');
            expect(entries().map(entry => [entry.message.text, entry.message.activity])).toEqual([['failed', 'error'], ['generating theme', undefined]]);

            setStatusMessage(null);
            const cancelled = shown('matching lyrics');
            setStatusMessage({ type: 'info', text: 'generating theme', channel: 'song-theme' });
            cancelStatusLoading(cancelled);
            expect(texts()).toEqual(['generating theme']);
            expect(entries().some(entry => entry.message.activity === 'loading')).toBe(false);
        });

        it('drops only its own card when the loader on top is cancelled', () => {
            setStatusMessage({ type: 'info', text: 'other' });
            const loading = shown('loading');
            cancelStatusLoading(loading);
            expect(texts()).toEqual(['other']);
        });

        it('does not let a plain success or error take a loader\'s identity', () => {
            const loading = shown('loading');
            setStatusMessage({ type: 'success', text: 'liked' });
            setStatusMessage({ type: 'error', text: 'like failed' });
            expect(texts()).toEqual(['loading', 'liked', 'like failed']);
            expect(entries()[1].message.activityId).toBeUndefined();
            expect(entries()[2].message.activityId).toBeUndefined();
            completeStatusLoading(loading, 'done');
            expect(texts()).toEqual(['done', 'liked', 'like failed']);
        });

        it('morphs a failure told in the loader\'s channel without losing its actions or countdown', () => {
            const loading = shown('loading');
            const onAction = vi.fn();
            const countdown = { text: 'skip', seconds: 5, totalMs: 5000 };
            setStatusMessage(withStatusLoadingResult({ type: 'error', text: 'failed', persistent: true, countdown, onAction, channel: 'playback-load' }));
            expect(entries()).toHaveLength(1);
            expect(newest()).toMatchObject({ activity: 'error', activityId: loading.activityId, text: 'failed', persistent: true, countdown, onAction });
            completeStatusLoading(loading, 'late success');
            expect(newest()?.text).toBe('failed');
        });

        it('counts a countdown down in its own place only', () => {
            shown('loading');
            const failure = withStatusLoadingResult({ type: 'error', text: 'failed', persistent: true, channel: 'playback-load' });
            setStatusMessage(failure);
            expect(newest()).toBe(failure);
            setStatusMessage({ type: 'info', text: 'on top', channel: 'song-theme' });
            let last = failure;
            updateStatusChannel('playback-load', current => (current === last ? (last = { ...failure, text: 'next second' }) : current));
            expect(texts()).toEqual(['next second', 'on top']);
            setStatusMessage({ type: 'info', text: 'next song', channel: 'playback-load' });
            updateStatusChannel('playback-load', current => (current === last ? { ...failure, text: 'stale tick' } : current));
            expect(texts()).toEqual(['next song', 'on top']);
        });
    });

    describe('results said in a channel', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => { vi.useRealTimers(); });
        const shown = (text: string) => {
            const loading = beginStatusLoading(text, { channel: 'playback-load' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            return loading;
        };
        const countdown = { type: 'error', text: 'unavailable', persistent: true, channel: 'playback-load', onCancel: () => {}, cancelLabel: 'Cancel', countdown: { text: '5', seconds: 5, totalMs: 5000, isRunning: () => true } } satisfies StatusMessage;

        it('keeps the play\'s waiting loader from showing once its failure is said, even after the failure was closed', () => {
            const loading = beginStatusLoading('loading', { channel: 'playback-load' });
            sayStatusResult({ type: 'error', text: 'failed', channel: 'playback-load' }, loading);
            expect(texts()).toEqual(['failed']);
            dismissStatusChannel('playback-load');
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(entries()).toEqual([]);
        });

        it('keeps a loader waiting in the channel from covering a click to play said after it', () => {
            beginStatusLoading('loading', { channel: 'playback-load' });
            sayStatusResult({ type: 'info', text: 'click to play', channel: 'playback-load' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(texts()).toEqual(['click to play']);
        });

        it('turns a shown loader into the failure instead of letting the loader swallow it', () => {
            const loading = shown('loading');
            sayStatusResult({ type: 'error', text: 'playback error', channel: 'playback-load' });
            expect(entries()).toHaveLength(1);
            expect(newest()).toMatchObject({ text: 'playback error', activity: 'error', activityId: loading.activityId });
        });

        it('leaves a running countdown in its place, with its cancel button', () => {
            setStatusMessage(countdown);
            sayStatusResult({ type: 'info', text: 'click to play', channel: 'playback-load' });
            sayStatusResult({ type: 'info', text: 'source not enabled', channel: 'playback-load' });
            sayStatusResult({ type: 'error', text: 'playback error', channel: 'playback-load' });
            expect(entries()).toHaveLength(1);
            expect(newest()).toBe(countdown);
        });

        it('lets a countdown whose timer stopped give its place to the result', () => {
            setStatusMessage({ ...countdown, countdown: { ...countdown.countdown, isRunning: () => false } });
            sayStatusResult({ type: 'error', text: 'playback error', channel: 'playback-load' });
            expect(entries()).toHaveLength(1);
            expect(newest()).toMatchObject({ text: 'playback error' });
            expect(newest()?.countdown).toBeUndefined();
        });

        it('settles only the loaders waiting in its own channel when it is not given one', () => {
            beginStatusLoading('loading song', { channel: 'playback-load' });
            beginStatusLoading('matching best lyrics', { channel: 'best-lyric-match' });
            sayStatusResult({ type: 'info', text: 'click to play', channel: 'playback-load' });
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(texts()).toEqual(['click to play', 'matching best lyrics']);
        });

        it('settles only the loader it is given, not another one waiting in the same channel', () => {
            const own = beginStatusLoading('matching best lyrics', { channel: 'best-lyric-match' });
            beginStatusLoading('matching again', { channel: 'best-lyric-match' });
            sayStatusResult({ type: 'success', text: 'matched', channel: 'best-lyric-match' }, own);
            vi.advanceTimersByTime(STATUS_LOADING_DELAY_MS);
            expect(texts()).toEqual(['matching again']);
            expect(newest()).toMatchObject({ activity: 'loading' });
        });

        it('keeps only the play\'s own "loaded" once it loads, not a stale failure that took its loader card', () => {
            const songB = shown('loading B');
            // Song A, overtaken by B, says its failure late: it takes B's loader card.
            sayStatusResult({ type: 'error', text: 'A failed', channel: 'playback-load' });
            expect(newest()).toMatchObject({ text: 'A failed', activityId: songB.activityId });
            completeStatusLoading(songB, 'loaded');
            updateStatusChannel('playback-load', keepOwnLoadedCard(songB));
            expect(entries()).toEqual([]);

            const songC = shown('loading C');
            completeStatusLoading(songC, 'loaded');
            updateStatusChannel('playback-load', keepOwnLoadedCard(songC));
            expect(newest()).toMatchObject({ text: 'loaded', activity: 'success', activityId: songC.activityId });
            updateStatusChannel('playback-load', keepOwnLoadedCard(null));
            expect(entries()).toEqual([]);
        });
    });

    describe('channels', () => {
        it('keeps one card for one channel sent N times, with one key and N-1 revisions', () => {
            for (let index = 0; index < 5; index += 1) {
                setStatusMessage({ type: 'success', text: `loop ${index}`, channel: 'play-mode' });
            }
            expect(entries()).toHaveLength(1);
            expect(entries()[0]).toMatchObject({ revision: 4, message: { text: 'loop 4' } });
            expect(entries()[0].key).toMatch(/^channel:play-mode#/);
        });

        it('gives a channel\'s card shown again after it closed a new key, so the one still leaving is not brought back', () => {
            setStatusMessage({ type: 'success', text: 'local music loaded', channel: 'playback-load' });
            const first = entries()[0].key;
            dismissStatusChannel('playback-load');
            setStatusMessage({ type: 'success', text: 'local music loaded', channel: 'playback-load' });
            expect(entries()).toHaveLength(1);
            expect(entries()[0].key).not.toBe(first);
            expect(entries()[0].revision).toBe(0);
        });

        it('replaces a channel\'s card where it stands instead of moving it to the top', () => {
            setStatusMessage({ type: 'success', text: 'loop all', channel: 'play-mode' });
            setStatusMessage({ type: 'info', text: 'sleep timer on', channel: 'sleep-timer' });
            setStatusMessage({ type: 'success', text: 'loop one', channel: 'play-mode' });
            expect(texts()).toEqual(['loop one', 'sleep timer on']);
        });

        it('stacks different channels, at most five, pushing the oldest off', () => {
            const channels = ['play-mode', 'volume', 'replay-gain', 'player-chrome', 'visualizer-mode', 'sleep-timer'] as const;
            channels.forEach(channel => setStatusMessage({ type: 'info', text: channel, channel }));
            expect(texts()).toEqual(channels.slice(1));
            expect(new Set(keys()).size).toBe(5);
        });

        it('keeps one card for the same plain message, whatever its nonce', () => {
            setStatusMessage({ type: 'success', text: 'added', nonce: 1 });
            setStatusMessage({ type: 'success', text: 'added', nonce: 2 });
            setStatusMessage({ type: 'success', text: 'added', nonce: 3 });
            expect(entries()).toHaveLength(1);
            expect(entries()[0].revision).toBe(2);
            setStatusMessage({ type: 'error', text: 'added' });
            setStatusMessage({ type: 'success', text: 'added', subtitle: 'two songs' });
            setStatusMessage({ type: 'success', text: 'added', channel: 'queue-edit' });
            expect(entries()).toHaveLength(4);
        });

        it('keeps one card and unique keys while a skip countdown ticks', () => {
            const tick = (seconds: number): StatusMessage => ({
                type: 'error', text: 'failed', nonce: 7, persistent: true, channel: 'playback-load',
                countdown: { text: `${seconds}s`, seconds, totalMs: 5000 },
            });
            for (let seconds = 5; seconds > 0; seconds -= 1) setStatusMessage(tick(seconds));
            expect(entries()).toHaveLength(1);
            expect(newest()?.countdown?.seconds).toBe(1);
            setStatusMessage({ type: 'error', text: 'failed', nonce: 7, persistent: true });
            expect(new Set(keys()).size).toBe(keys().length);
        });

        it('closes one channel\'s card, or one message\'s card, and leaves the rest', () => {
            const own: StatusMessage = { type: 'success', text: 'saved' };
            setStatusMessage({ type: 'success', text: 'loop', channel: 'play-mode' });
            setStatusMessage(own);
            setStatusMessage({ type: 'info', text: 'hint', channel: 'play-mode-hint' });
            dismissStatusChannel('play-mode-hint');
            expect(texts()).toEqual(['loop', 'saved']);
            dismissStatusMessage(own);
            expect(texts()).toEqual(['loop']);
            dismissStatusChannel('volume');
            expect(texts()).toEqual(['loop']);
        });
    });

    it('stores a message set directly', () => {
        setStatusMessage({ type: 'info', text: 'hello' });
        expect(newest()).toEqual({ type: 'info', text: 'hello' });
    });

    it('passes the newest message to the updater form', () => {
        setStatusMessage({ type: 'error', text: 'first', persistent: true });
        setStatusMessage(prev => (prev?.persistent ? null : prev));
        expect(newest()).toBeNull();

        setStatusMessage({ type: 'info', text: 'second' });
        setStatusMessage(prev => (prev?.persistent ? null : prev));
        expect(newest()).toEqual({ type: 'info', text: 'second' });
    });

    it('clears the whole stack back to null', () => {
        setStatusMessage({ type: 'success', text: 'done' });
        setStatusMessage({ type: 'success', text: 'loop', channel: 'play-mode' });
        setStatusMessage(null);
        expect(newest()).toBeNull();
        expect(entries()).toEqual([]);
    });

    it('keeps a stable emitter identity across calls', () => {
        const first = setStatusMessage;
        setStatusMessage({ type: 'info', text: 'x' });
        expect(setStatusMessage).toBe(first);
    });
});
