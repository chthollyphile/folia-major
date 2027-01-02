// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/lyricFallback/sourceStatesRead.test.ts
// Whether the start prompt's sources page is answered comes with the main process's table of source states
// (src/mods/runtime/sourceStatesSync.ts). A read that fails is no table: the page stays owed and the anonymous lyric
// fallback's policy answers off, until a table arrives (a push); a web build, which has no bridge, owes nothing.

const pushed: Array<(payload: unknown) => void> = [];

const bridgeWith = (getSourceStates: () => Promise<unknown>) => {
    vi.stubGlobal('electron', {
        mods: {
            getSourceStates,
            onSourceStatesChanged: (listener: (payload: unknown) => void) => {
                pushed.push(listener);
                return () => {};
            },
        },
    });
};

const load = async () => {
    vi.resetModules();
    const sync = await import('@/mods/runtime/sourceStatesSync');
    const states = await import('@/services/onlineMusic/sourceStates');
    const { createLyricFallbackPolicy } = await import('@/services/lyricFallback/policy');
    const { createLyricFallbackGate } = await import('@/services/lyricFallback/gate');
    const policy = createLyricFallbackPolicy({
        gate: createLyricFallbackGate({ clock: { now: () => 0, schedule: () => () => {} } }),
        buildPlatforms: ['qq'],
        switchOn: () => true,
        onboardingOwed: states.isSourcesOnboardingOwed,
        sourceDisabled: id => states.getSourceState(id) === 'disabled',
    });
    return { sync, states, policy };
};

beforeEach(() => {
    pushed.splice(0);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the source states read and the fallback', () => {
    it.each([
        ['throws', () => Promise.reject(new Error('ipc gone'))],
        ['is refused', () => Promise.resolve({ ok: false, error: 'not-ready' })],
    ])('keeps the page owed, the fallback off, when the read %s; a pushed table answers it', async (_name, read) => {
        bridgeWith(read);
        const { sync, states, policy } = await load();
        await sync.installFoliumSourceStatesSync();
        expect(states.isSourcesOnboardingOwed()).toBe(true);
        expect(policy.availability('qq')).toBe('off');

        pushed.forEach(listener => listener({ states: { qq: 'enabled' }, sources: [], sourcesOnboarding: false }));
        expect(states.isSourcesOnboardingOwed()).toBe(false);
        expect(policy.availability('qq')).toBe('on');
    });

    it('takes a table that was read, the page as it says', async () => {
        bridgeWith(() => Promise.resolve({ ok: true, states: {}, sources: [], sourcesOnboarding: false }));
        const { sync, states, policy } = await load();
        await sync.installFoliumSourceStatesSync();
        expect(states.isSourcesOnboardingOwed()).toBe(false);
        expect(policy.availability('qq')).toBe('on');
    });

    it('owes nothing without the bridge (the web build)', async () => {
        vi.stubGlobal('electron', undefined);
        const { sync, states, policy } = await load();
        await sync.installFoliumSourceStatesSync();
        expect(states.isSourcesOnboardingOwed()).toBe(false);
        expect(policy.availability('qq')).toBe('on');
    });
});
