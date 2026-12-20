import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    addSourcesSettledWait,
    builtinSourcesSettled,
    isSourceEnabled,
    setBuiltinSourcesSettled,
    sourceSwitchedOff,
    sourcesSettledNow,
    subscribeSourcesSettled,
} from '@/services/onlineMusic/sourceReadiness';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import type { OnlineMusicProvider } from '@/types/onlineMusic';

// test/unit/onlineMusic/sourceSwitchedOff.test.ts
// Two reads of sourceReadiness.ts the routing to the anonymous fallback needs (crossSource.ts): whether the user
// switched a platform off, as against its not being there (isSourceEnabled answers both alike), and whether the
// sources have settled, read at once.

const providerId = 'switched-off-test';
const provider = { id: providerId, displayName: providerId, capabilities: {} } as unknown as OnlineMusicProvider;

const deferred = () => {
    let resolve: () => void = () => {};
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
};

afterEach(() => {
    unregisterOnlineMusicProvider(providerId);
    setSourceStates({});
    setBuiltinSourcesSettled(Promise.resolve());
});

describe('sourceSwitchedOff', () => {
    it('is true only for a platform the user switched off, installed or not', () => {
        // Not there at all: not enabled, but not switched off either.
        expect(isSourceEnabled(providerId)).toBe(false);
        expect(sourceSwitchedOff(providerId)).toBe(false);
        setSourceStates({ [providerId]: 'disabled' });
        expect(sourceSwitchedOff(providerId)).toBe(true);
        registerOnlineMusicProvider(provider);
        expect(sourceSwitchedOff(providerId)).toBe(true);
        setSourceStates({ [providerId]: 'matching' });
        expect(sourceSwitchedOff(providerId)).toBe(false);
        setSourceStates({ [providerId]: 'enabled' });
        expect(sourceSwitchedOff(providerId)).toBe(false);
        expect(isSourceEnabled(providerId)).toBe(true);
    });
});

describe('sourcesSettledNow', () => {
    it('is true from the start, false while the wait set is open, and true again with builtinSourcesSettled; listeners hear each change', async () => {
        expect(sourcesSettledNow()).toBe(true);
        const wait = deferred();
        const heard: boolean[] = [];
        const listener = vi.fn(() => { heard.push(sourcesSettledNow()); });
        const stop = subscribeSourcesSettled(listener);
        setBuiltinSourcesSettled(wait.promise);
        expect(sourcesSettledNow()).toBe(false);
        // A second wait while one is open changes nothing the listeners hear.
        const also = deferred();
        addSourcesSettledWait(also.promise);
        also.resolve();
        await also.promise;
        let seenAtResolve: boolean | null = null;
        const awaited = builtinSourcesSettled().then(() => { seenAtResolve = sourcesSettledNow(); });
        wait.resolve();
        await awaited;
        expect(seenAtResolve).toBe(true);
        // Told when it turned false and when it turned true again, once each.
        expect(heard).toEqual([false, true]);
        stop();
    });

    it('follows only the latest wait set, and an added wait too; a rejection counts as settled', async () => {
        const first = deferred();
        const second = deferred();
        setBuiltinSourcesSettled(first.promise);
        setBuiltinSourcesSettled(second.promise);
        first.resolve();
        await first.promise;
        await Promise.resolve();
        expect(sourcesSettledNow()).toBe(false);
        second.resolve();
        await builtinSourcesSettled();
        expect(sourcesSettledNow()).toBe(true);

        let fail: (error: Error) => void = () => {};
        addSourcesSettledWait(new Promise<void>((_, reject) => { fail = reject; }));
        expect(sourcesSettledNow()).toBe(false);
        fail(new Error('gave up'));
        await builtinSourcesSettled();
        expect(sourcesSettledNow()).toBe(true);
    });
});
