// @vitest-environment jsdom
// @builtin-sources
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLyricFallbackGate } from '@/services/lyricFallback/gate';
import { isLyricFallbackSwitchOn, LYRIC_FALLBACK_ENABLED_KEY, setLyricFallbackSwitch } from '@/services/lyricFallback/fallbackSwitch';
import { createLyricFallbackPolicy, installLyricFallbackPolicy } from '@/services/lyricFallback/policy';
import { getSourceStates, isSourcesOnboardingOwed, setSourceStates, subscribeSourceStates } from '@/services/onlineMusic/sourceStates';
import { OnlineProviderError } from '@/types/onlineMusic';
import { getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import {
    getLyricSourceFallbackPolicy,
    registerLyricSourceAccess,
    registerLyricSourceFallback,
    unregisterLyricSourceAccess,
    type LyricSourceEntry,
    type LyricSourceFallbackAccess,
} from '@/utils/lyrics/lyricSources';
import type { SongResult } from '@/types';

// test/unit/lyricFallback/policy.test.ts
// The anonymous lyric fallback's policy (src/services/lyricFallback/policy.ts): with the switch off, the platform not
// in the build, or the start prompt's sources page not answered, the fallback asks nothing at all, an access taken
// before included; the page counts as answered only with the states the answer wrote; the source's breaker routes to
// the fallback. The platform's fallback is a fake: nothing is reached.

const entry = (id: string): LyricSourceEntry => ({ id, labelKey: `lyricProvider.${id}`, platform: true, metadataMatch: true });
const found = { id: 7, name: 'Song', artists: [], album: { id: 0, name: '' } } as unknown as SongResult;
const fakeAccess = () => ({
    search: vi.fn(async () => [found]),
    fetch: vi.fn(async () => null),
    songKey: (song: Pick<SongResult, 'id'>) => String(song.id),
    getChorusRanges: vi.fn(async () => []),
    getSongDetail: vi.fn(async () => null),
}) satisfies LyricSourceFallbackAccess;
const target = { title: 'Song', artist: 'Singer', durationMs: 0 };

const realClock = {
    now: () => Date.now(),
    schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
    },
};

const undo: Array<() => void> = [];

beforeEach(() => {
    localStorage.clear();
    setSourceStates({}, { sourcesOnboarding: false });
});

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
    setSourceStates({}, { sourcesOnboarding: false });
    setLyricFallbackSwitch(true);
    vi.restoreAllMocks();
});

describe('lyricFallback policy · when the fallback may be asked', () => {
    const conditions = {
        switchOn: true,
        onboardingOwed: false,
        buildPlatforms: ['netease', 'qq', 'kugou'] as string[],
    };
    const policyWith = (changes: Partial<typeof conditions>) => {
        const now = { ...conditions, ...changes };
        return createLyricFallbackPolicy({
            gate: createLyricFallbackGate({ clock: realClock }),
            buildPlatforms: now.buildPlatforms,
            switchOn: () => now.switchOn,
            onboardingOwed: () => now.onboardingOwed,
            sourceDisabled: () => false,
        });
    };

    it.each([
        ['the switch is off', { switchOn: false }],
        ['the start prompt\'s sources page is not answered', { onboardingOwed: true }],
        ['the build does not carry the platform', { buildPlatforms: ['netease', 'kugou'] }],
    ])('is off and asks nothing while %s', async (_name, changes) => {
        const policy = policyWith(changes);
        const access = fakeAccess();
        expect(policy.availability('qq')).toBe('off');
        const reached = policy.reach!('qq', access, 'foreground');
        await expect(reached.search('song', 10)).rejects.toMatchObject({ reason: 'off' });
        await expect(reached.fetch(found, { chorusRanges: [] })).rejects.toMatchObject({ reason: 'off' });
        await expect(reached.getChorusRanges(7)).rejects.toMatchObject({ reason: 'off' });
        await expect(reached.getSongDetail(7)).rejects.toMatchObject({ reason: 'off' });
        expect(access.search).not.toHaveBeenCalled();
        expect(access.fetch).not.toHaveBeenCalled();
        expect(access.getChorusRanges).not.toHaveBeenCalled();
        expect(access.getSongDetail).not.toHaveBeenCalled();
    });

    it('is on with all three, and asks through the gate', async () => {
        const policy = policyWith({});
        const access = fakeAccess();
        expect(policy.availability('qq')).toBe('on');
        await expect(policy.reach!('qq', access, 'foreground').search('song', 10)).resolves.toEqual([found]);
        expect(access.search).toHaveBeenCalledTimes(1);
    });

    it('checks again as each call is made: an access taken while on asks nothing once off', async () => {
        const now = { ...conditions };
        const policy = createLyricFallbackPolicy({
            gate: createLyricFallbackGate({ clock: realClock }),
            buildPlatforms: now.buildPlatforms,
            switchOn: () => now.switchOn,
            onboardingOwed: () => now.onboardingOwed,
            sourceDisabled: () => false,
        });
        const access = fakeAccess();
        const reached = policy.reach!('kugou', access, 'background');
        now.switchOn = false;
        await expect(reached.search('song', 10)).rejects.toMatchObject({ reason: 'off' });
        expect(access.search).not.toHaveBeenCalled();
    });

    it.each([
        ['the switch is turned off', (now: { switchOn: boolean; disabled: boolean }) => { now.switchOn = false; }],
        ['the platform is switched off', (now: { switchOn: boolean; disabled: boolean }) => { now.disabled = true; }],
    ])('sends nothing of a queued background call once %s before it starts', async (_name, turnOff) => {
        const now = { switchOn: true, disabled: false };
        let release: () => void = () => {};
        const gate = createLyricFallbackGate({ clock: realClock, limits: { concurrency: 1, spacingMs: 0 } });
        const policy = createLyricFallbackPolicy({
            gate,
            buildPlatforms: ['qq'],
            switchOn: () => now.switchOn,
            onboardingOwed: () => false,
            sourceDisabled: () => now.disabled,
        });
        const access = fakeAccess();
        access.search.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([found]); }));
        const reached = policy.reach!('qq', access, 'background');
        const first = reached.search('first', 10);
        const queued = reached.search('queued', 10);
        expect(gate.view('qq').queued.map(job => job.key)).toEqual(['10\u0000queued']);

        turnOff(now);
        release();
        await first;
        await expect(queued).rejects.toMatchObject({ reason: 'off' });
        expect(access.search).toHaveBeenCalledTimes(1);
        // Nothing was sent: the breaker heard nothing of it.
        expect(gate.view('qq')).toMatchObject({ breaker: 'closed', networkFailures: 0 });
    });

    it('gives the rate limit back for a call refused at its start', async () => {
        const now = { switchOn: true };
        let release: () => void = () => {};
        const gate = createLyricFallbackGate({ clock: realClock, limits: { concurrency: 1, spacingMs: 0, perWindow: 2 } });
        const policy = createLyricFallbackPolicy({
            gate, buildPlatforms: ['qq'], switchOn: () => now.switchOn, onboardingOwed: () => false, sourceDisabled: () => false,
        });
        const access = fakeAccess();
        access.search.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([found]); }));
        const reached = policy.reach!('qq', access, 'background');
        const first = reached.search('first', 10);
        const refused = reached.search('refused', 10).catch(() => undefined);
        now.switchOn = false;
        release();
        await first;
        await refused;
        now.switchOn = true;
        // Two starts so far, one of them sent nothing: the third may start now, not a minute later.
        const third = reached.search('third', 10);
        expect(gate.view('qq').running.map(job => job.key)).toEqual(['10\u0000third']);
        await third;
    });

    it('is paused while the gate\'s breaker has the platform paused', async () => {
        const gate = createLyricFallbackGate({ clock: realClock });
        const policy = createLyricFallbackPolicy({ gate, buildPlatforms: ['qq'], switchOn: () => true, onboardingOwed: () => false, sourceDisabled: () => false });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await gate.run('qq', { kind: 'search', key: 'x', priority: 'foreground', work: () => Promise.reject(Object.assign(new Error('429'), { kind: 'rate-limited' })) }).catch(() => undefined);
        expect(policy.availability('qq')).toBe('paused');
        expect(policy.availability('kugou')).toBe('off');
    });
});

describe('lyricFallback policy · the switch and the start prompt', () => {
    it('reads the switch as on by default, and stores it under its published key', () => {
        expect(isLyricFallbackSwitchOn()).toBe(true);
        setLyricFallbackSwitch(false);
        expect(localStorage.getItem(LYRIC_FALLBACK_ENABLED_KEY)).toBe('false');
        expect(LYRIC_FALLBACK_ENABLED_KEY).toBe('lyric_fallback_enabled');
    });

    it('turns the page answered only together with the states the answer wrote', () => {
        const heard: Array<[boolean, string | undefined]> = [];
        setSourceStates({}, { sourcesOnboarding: true });
        // What a listener of the table hears at each change: whether the page is owed, and qq's state then.
        const stop = subscribeSourceStates(() => {
            heard.push([isSourcesOnboardingOwed(), getSourceStates().qq]);
        });
        // A table the window writes itself, ahead of the main process's answer, leaves the page as it was.
        setSourceStates({ qq: 'disabled' });
        expect(isSourcesOnboardingOwed()).toBe(true);
        setSourceStates({ qq: 'disabled' }, { sourcesOnboarding: false });
        expect(isSourcesOnboardingOwed()).toBe(false);
        stop();
        // Never answered with qq's state from before the answer.
        expect(heard).toEqual([[true, 'disabled'], [false, 'disabled']]);
    });
});

describe('lyricFallback policy · installed', () => {
    const fallbackFor = (id: string) => {
        const access = fakeAccess();
        undo.push(registerLyricSourceFallback(entry(id), access));
        return access;
    };

    it('hands out the fallback where no source is there, and nothing once the switch is turned off', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.stubGlobal('__LYRIC_FALLBACK_PLATFORMS__', ['netease', 'qq', 'kugou']);
        undo.push(() => vi.unstubAllGlobals());
        undo.push(installLyricFallbackPolicy());
        const access = fallbackFor('netease');
        const reached = getLyricSourceAccess('netease');
        await reached.search('song', 10, target);
        expect(access.search).toHaveBeenCalledTimes(1);

        setLyricFallbackSwitch(false);
        expect(getLyricSourceFallbackPolicy().availability('netease')).toBe('off');
        await expect(reached.search('other', 10, target)).rejects.toMatchObject({ reason: 'off' });
        expect(access.search).toHaveBeenCalledTimes(1);
    });

    it('asks nothing before the start prompt\'s sources page is answered', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.stubGlobal('__LYRIC_FALLBACK_PLATFORMS__', ['netease']);
        undo.push(() => vi.unstubAllGlobals());
        undo.push(installLyricFallbackPolicy());
        setSourceStates({}, { sourcesOnboarding: true });
        fallbackFor('netease');
        expect(getLyricSourceFallbackPolicy().availability('netease')).toBe('off');
        setSourceStates({}, { sourcesOnboarding: false });
        expect(getLyricSourceFallbackPolicy().availability('netease')).toBe('on');
    });

    it('asks nothing for a platform this build does not carry', () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.stubGlobal('__LYRIC_FALLBACK_PLATFORMS__', ['qq', 'kugou']);
        undo.push(() => vi.unstubAllGlobals());
        undo.push(installLyricFallbackPolicy());
        expect(getLyricSourceFallbackPolicy().availability('netease')).toBe('off');
        expect(getLyricSourceFallbackPolicy().availability('qq')).toBe('on');
    });

    it('routes a source that failed twice in a row to the fallback for a while', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.stubGlobal('__LYRIC_FALLBACK_PLATFORMS__', ['qq']);
        undo.push(() => vi.unstubAllGlobals());
        undo.push(installLyricFallbackPolicy());
        const access = fallbackFor('qq');
        const failing = { search: vi.fn(async () => { throw new OnlineProviderError('network', 'down', 'qq'); }) };
        registerLyricSourceAccess('qq', failing);
        undo.push(() => unregisterLyricSourceAccess('qq', failing));

        const own = getLyricSourceAccess('qq');
        await expect(own.search('a', 5, target)).rejects.toThrow('down');
        expect(getLyricSourceFallbackPolicy().sourcePaused?.('qq')).toBe(false);
        await expect(own.search('b', 5, target)).rejects.toThrow('down');
        expect(getLyricSourceFallbackPolicy().sourcePaused?.('qq')).toBe(true);
        await getLyricSourceAccess('qq').search('c', 5, target);
        expect(access.search).toHaveBeenCalledWith('c', 5);
        expect(failing.search).toHaveBeenCalledTimes(2);
    });
});
