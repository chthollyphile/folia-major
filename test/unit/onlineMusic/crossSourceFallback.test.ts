// @vitest-environment jsdom
// @builtin-sources
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCrossSourceParticipants } from '@/hooks/useCrossSourceParticipants';
import {
    declaredParticipants,
    isParticipantReady,
    participantRoute,
    participantSkipReason,
    participants,
    resolveParticipants,
    type CrossSourceDeclaration,
    type CrossSourceFeature,
    type CrossSourceState,
} from '@/services/onlineMusic/crossSource';
import {
    getOnlineMusicProvider,
    registerOnlineMusicProvider,
    unregisterOnlineMusicProvider,
} from '@/services/onlineMusic/providerRegistry';
import { canSourceMatchOnly, knowsWhetherSourceMatchesOnly, setSourceStates } from '@/services/onlineMusic/sourceStates';
import { setBuiltinSourcesSettled } from '@/services/onlineMusic/sourceReadiness';
import { declareSource } from '@/services/onlineMusic/sourceDeclarations';
import {
    registerLyricSource,
    registerLyricSourceFallback,
    setLyricSourceFallbackPolicy,
    type LyricSourceEntry,
    type LyricSourceFallbackAccess,
    type LyricSourceFallbackPolicy,
} from '@/utils/lyrics/lyricSources';
import type { OnlineMusicProvider } from '@/types/onlineMusic';

// test/unit/onlineMusic/crossSourceFallback.test.ts
// The routing between a platform's source and the host's anonymous fallback of it (crossSource.ts, the second table
// at its top; spec §3.1): one case for each row, on the pure function, then the same rows live, with a fake fallback
// registered for a platform that has a source mod in this file (QQ) and for one that has none (NetEase). Nothing is
// reached: the fallback is a fake, and no case here searches or fetches.

const declaration = (overrides: Partial<CrossSourceDeclaration> = {}): CrossSourceDeclaration => ({
    sourceId: 'alpha',
    access: 'anonymous',
    checksAvailability: true,
    ...overrides,
});
const state = (overrides: Partial<CrossSourceState> = {}): CrossSourceState => ({
    enabled: true,
    availability: { configured: true },
    signedIn: false,
    fallback: 'on',
    ...overrides,
});
const one = (decl: CrossSourceDeclaration, st: CrossSourceState, feature: CrossSourceFeature = 'lyrics') => {
    const result = resolveParticipants([decl], () => st, feature);
    return result.skipped[0]
        ? { skip: result.skipped[0].reason }
        : { route: result.routes[decl.sourceId], because: result.standIns[decl.sourceId] };
};

describe('crossSource · the fallback table (pure, spec §3.1)', () => {
    const standby = declaration({ fallback: 'standby' });
    const only = declaration({ fallback: 'only', checksAvailability: false });

    it('asks the source while it takes part, its fallback standing by', () => {
        expect(one(standby, state())).toEqual({ route: 'source' });
        expect(one(declaration({ fallback: 'standby', access: 'account' }), state({ signedIn: true }))).toEqual({ route: 'source' });
        // A source used only for matching that needs no account takes part itself.
        expect(one(standby, state({ enabled: false, matchingOnly: true }))).toEqual({ route: 'source' });
    });

    it('asks the fallback where the source is there and ready but does not declare the feature', () => {
        expect(one(only, state())).toEqual({ route: 'fallback', because: 'not-declared' });
        expect(one(only, state({ enabled: false, matchingOnly: true }))).toEqual({ route: 'fallback', because: 'not-declared' });
    });

    it('asks the fallback where the source is not set up, cannot run here, needs an account, or is not there', () => {
        expect(one(standby, state({ availability: { configured: false } }))).toEqual({ route: 'fallback', because: 'not-configured' });
        expect(one(standby, state({ availability: { configured: false, reason: 'runtime-unavailable' } })))
            .toEqual({ route: 'fallback', because: 'runtime-unavailable' });
        expect(one(declaration({ fallback: 'standby', access: 'account' }), state())).toEqual({ route: 'fallback', because: 'needs-account' });
        // Registered and declaring, but its provider gone (failed, stopped): not enabled, not switched off.
        expect(one(standby, state({ enabled: false }))).toEqual({ route: 'fallback', because: 'not-enabled' });
        // Not installed, or failed to start: only the fallback declares it.
        expect(one(only, state({ enabled: false }))).toEqual({ route: 'fallback', because: 'not-enabled' });
        // Kept for matching, but its lyrics need an account: the user allows anonymous matching, the fallback's.
        expect(one(declaration({ fallback: 'standby', access: 'account' }), state({ enabled: false, matchingOnly: true })))
            .toEqual({ route: 'fallback', because: 'matching-only' });
    });

    it('never asks the fallback of a platform the user switched off: not-enabled', () => {
        expect(one(only, state({ enabled: false, switchedOff: true }))).toEqual({ skip: 'not-enabled' });
        expect(one(standby, state({ enabled: false, switchedOff: true }))).toEqual({ skip: 'not-enabled' });
    });

    it('asks the fallback while the source\'s breaker has paused it, and the source again when the fallback cannot be asked', () => {
        expect(one(standby, state({ paused: true }))).toEqual({ route: 'fallback', because: 'paused' });
        expect(one(standby, state({ paused: true, fallback: 'off' }))).toEqual({ route: 'source' });
        expect(one(standby, state({ paused: true, fallback: 'unsettled' }))).toEqual({ route: 'source' });
    });

    it('skips as fallback-off where the fallback would stand in but may not be asked', () => {
        expect(one(only, state({ enabled: false, fallback: 'off' }))).toEqual({ skip: 'fallback-off' });
        expect(one(declaration({ fallback: 'standby', access: 'account' }), state({ fallback: 'off' }))).toEqual({ skip: 'fallback-off' });
    });

    it('skips as fallback-paused where the fallback would stand in but is paused (its breaker, the first-run question)', () => {
        expect(one(only, state({ enabled: false, fallback: 'paused' }))).toEqual({ skip: 'fallback-paused' });
        expect(one(standby, state({ availability: { configured: false }, fallback: 'paused' }))).toEqual({ skip: 'fallback-paused' });
        // A source paused by its own breaker is asked again while its fallback is paused too.
        expect(one(standby, state({ paused: true, fallback: 'paused' }))).toEqual({ route: 'source' });
    });

    it('skips as before, with the source\'s own reason, while the sources have not settled', () => {
        expect(one(only, state({ enabled: false, fallback: 'unsettled' }))).toEqual({ skip: 'not-enabled' });
        expect(one(declaration({ fallback: 'standby', access: 'account' }), state({ fallback: 'unsettled' }))).toEqual({ skip: 'needs-account' });
        // No state of the fallback at all counts as unsettled.
        expect(one(only, state({ enabled: false, fallback: undefined }))).toEqual({ skip: 'not-enabled' });
    });

    it('never asks a fallback for the federated search', () => {
        expect(one(declaration({ fallback: 'standby', access: 'account' }), state(), 'search')).toEqual({ skip: 'needs-account' });
        expect(one(standby, state({ paused: true }), 'search')).toEqual({ route: 'source' });
    });

    it('answers nothing for an id it was not given, whatever the id is called', () => {
        const result = resolveParticipants([declaration({ fallback: 'only' })], () => state());
        expect(result.routes.constructor).toBeUndefined();
        expect(result.standIns.toString).toBeUndefined();
        expect(Object.hasOwn(result.routes, 'alpha')).toBe(true);
        expect(participants('lyrics').routes.constructor).toBeUndefined();
        expect(participantRoute('lyrics', 'constructor')).toBeNull();
        expect(participantRoute('metadata', '__proto__')).toBeNull();
    });

    it('without a fallback, the first table alone, as before', () => {
        expect(one(declaration(), state({ enabled: false }))).toEqual({ skip: 'not-enabled' });
        expect(one(declaration({ access: 'account' }), state())).toEqual({ skip: 'needs-account' });
        expect(one(declaration(), state({ paused: true }))).toEqual({ route: 'source' });
    });
});

const OPEN: LyricSourceFallbackPolicy = { availability: () => 'on', reach: (_id, access) => access };

const fallbackEntry = (id: string): LyricSourceEntry => ({
    id, labelKey: `lyricProvider.${id}`, platform: true, metadataMatch: true, localMetadataIdentity: true,
});
const fakeAccess = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => []),
    fetch: vi.fn(async () => null),
    songKey: song => String(song.id),
    getChorusRanges: vi.fn(async () => []),
    getSongDetail: vi.fn(async () => null),
});

describe('crossSource · the fallback table, live', () => {
    const undo: Array<() => void> = [];
    let removedQq: OnlineMusicProvider | null = null;

    beforeEach(() => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        // What the fallback's feature installs once the first-run question is answered and its switch is on.
        undo.push(setLyricSourceFallbackPolicy(OPEN));
    });

    afterEach(() => {
        undo.splice(0).reverse().forEach(step => step());
        if (removedQq) registerOnlineMusicProvider(removedQq);
        removedQq = null;
        setSourceStates({});
        setBuiltinSourcesSettled(Promise.resolve());
        vi.restoreAllMocks();
    });

    const takeQqAway = () => {
        removedQq = getOnlineMusicProvider('qq');
        expect(removedQq).not.toBeNull();
        unregisterOnlineMusicProvider('qq');
    };

    it('with no fallback registered nothing changes', () => {
        const lyrics = participants('lyrics');
        expect(lyrics.ready).not.toContain('netease');
        expect(Object.values(lyrics.routes).every(route => route === 'source')).toBe(true);
        expect(lyrics.standIns).toEqual({});
        expect(participants('metadata').ready).toEqual(['qq', 'kugou']);
    });

    it('a platform with no source at all: its fallback takes its place in the lyric and the metadata match, not the search', () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        const lyrics = participants('lyrics');
        expect(lyrics.ready[0]).toBe('netease');
        expect(lyrics.routes.netease).toBe('fallback');
        expect(lyrics.standIns.netease).toBe('not-enabled');
        expect(lyrics.routes.qq).toBe('source');
        const metadata = participants('metadata');
        expect(metadata.ready).toEqual(['netease', 'qq', 'kugou']);
        expect(metadata.routes).toEqual({ netease: 'fallback', qq: 'source', kugou: 'source' });
        expect(declaredParticipants('search').map(entry => entry.sourceId)).not.toContain('netease');
        expect(participants('search').ready).not.toContain('netease');
        expect(isParticipantReady('lyrics', 'netease')).toBe(true);
        expect(participantRoute('lyrics', 'netease')).toBe('fallback');
        expect(participantRoute('metadata', 'qq')).toBe('source');
    });

    it('lists the metadata match in one order, the lyric registry\'s, whoever answers for each platform', () => {
        // A main-layer entry that matches metadata (after the built-in places), the QQ and KuGou mods (they declare
        // songs@1.metadataMatch), a NetEase fallback, and a source that declares the match but is no lyric source.
        undo.push(registerLyricSource({ id: 'zeta', labelKey: 'zeta', platform: true, metadataMatch: true }));
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        undo.push(declareSource('omega', { songs: { access: 'anonymous', metadataMatch: true }, checksAvailability: false }));
        expect(declaredParticipants('metadata').map(entry => [entry.sourceId, entry.fallback ?? null])).toEqual([
            ['netease', 'only'], ['qq', null], ['kugou', null], ['zeta', null], ['omega', null],
        ]);
    });

    it('a platform whose source is there but does not declare the feature: its fallback, as not-declared', () => {
        const provider = { id: 'netease', displayName: 'N', capabilities: {} } as unknown as OnlineMusicProvider;
        registerOnlineMusicProvider(provider);
        undo.push(() => unregisterOnlineMusicProvider('netease'));
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        expect(participants('lyrics').standIns.netease).toBe('not-declared');
        expect(participantRoute('lyrics', 'netease')).toBe('fallback');
    });

    it('a platform whose source declares the feature: the source while it is there, the fallback once it is gone', () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('qq'), fakeAccess()));
        expect(participantRoute('lyrics', 'qq')).toBe('source');
        expect(participantRoute('metadata', 'qq')).toBe('source');
        expect(declaredParticipants('lyrics').find(entry => entry.sourceId === 'qq')?.fallback).toBe('standby');
        takeQqAway();
        expect(participantRoute('lyrics', 'qq')).toBe('fallback');
        expect(participantRoute('metadata', 'qq')).toBe('fallback');
        expect(participants('lyrics', { report: true }).standIns.qq).toBe('not-enabled');
        expect(console.info).toHaveBeenCalledWith('[crossSource] lyrics: qq via fallback (not-enabled)');
    });

    it('a fallback says nothing of whether its platform\'s source can be kept for matching (Settings → Sources)', () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        expect(knowsWhetherSourceMatchesOnly('netease')).toBe(false);
        expect(canSourceMatchOnly('netease')).toBe(false);
    });

    it('a platform the user switched off: skipped as not-enabled, fallback or not', () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        undo.push(registerLyricSourceFallback(fallbackEntry('qq'), fakeAccess()));
        takeQqAway();
        setSourceStates({ netease: 'disabled', qq: 'disabled' });
        expect(participantSkipReason('lyrics', 'netease')).toBe('not-enabled');
        expect(participantSkipReason('lyrics', 'qq')).toBe('not-enabled');
        expect(participantSkipReason('metadata', 'qq')).toBe('not-enabled');
        expect(participants('metadata').ready).toEqual(['kugou']);
    });

    it('a fallback its policy keeps off: fallback-off; paused: fallback-paused; a source paused by its breaker: the fallback', () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        undo.push(registerLyricSourceFallback(fallbackEntry('qq'), fakeAccess()));
        undo.push(registerLyricSourceFallback(fallbackEntry('kugou'), fakeAccess()));
        takeQqAway();
        undo.push(setLyricSourceFallbackPolicy({
            availability: (id: string) => (id === 'netease' ? 'off' : id === 'qq' ? 'paused' : 'on'),
            sourcePaused: (id: string) => id === 'kugou',
        }));
        expect(participantSkipReason('lyrics', 'netease')).toBe('fallback-off');
        expect(participantSkipReason('lyrics', 'qq')).toBe('fallback-paused');
        expect(participants('lyrics').standIns.kugou).toBe('paused');
        expect(participantRoute('lyrics', 'kugou')).toBe('fallback');
        undo.push(setLyricSourceFallbackPolicy(OPEN));
        expect(participantRoute('lyrics', 'netease')).toBe('fallback');
        expect(participantRoute('lyrics', 'qq')).toBe('fallback');
        expect(participantRoute('lyrics', 'kugou')).toBe('source');
    });

    it('fails closed: with no policy installed, or once it is taken out, no fallback is asked', () => {
        undo.splice(0).reverse().forEach(step => step());
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        expect(participantSkipReason('lyrics', 'netease')).toBe('fallback-off');
        expect(participants('metadata').ready).toEqual(['qq', 'kugou']);
        const unset = setLyricSourceFallbackPolicy(OPEN);
        expect(participantRoute('lyrics', 'netease')).toBe('fallback');
        unset();
        expect(participantSkipReason('lyrics', 'netease')).toBe('fallback-off');
        expect(participantRoute('lyrics', 'netease')).toBeNull();
    });

    it('before the sources have settled: skipped as before, and the fallback stands in once they have', async () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        let settle: () => void = () => {};
        const wait = new Promise<void>((resolve) => { settle = resolve; });
        setBuiltinSourcesSettled(wait);
        expect(participantSkipReason('lyrics', 'netease')).toBe('not-enabled');
        expect(isParticipantReady('lyrics', 'netease')).toBe(false);
        settle();
        await wait;
        await Promise.resolve();
        expect(participantRoute('lyrics', 'netease')).toBe('fallback');
    });

    it('the screens that list the sources follow a fallback coming and going, its policy, and the sources settling', async () => {
        const seen: string[][] = [];
        const Probe = () => {
            seen.push([...useCrossSourceParticipants('lyrics').ready]);
            return null;
        };
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            act(() => root.render(React.createElement(Probe)));
            expect(seen.at(-1)).not.toContain('netease');
            let remove: () => void = () => {};
            act(() => { remove = registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()); });
            expect(seen.at(-1)![0]).toBe('netease');
            let unset: () => void = () => {};
            act(() => { unset = setLyricSourceFallbackPolicy({ availability: () => 'off' }); });
            expect(seen.at(-1)).not.toContain('netease');
            act(() => unset());
            act(() => { undo.push(setLyricSourceFallbackPolicy(OPEN)); });
            expect(seen.at(-1)![0]).toBe('netease');
            let settle: () => void = () => {};
            const wait = new Promise<void>((resolve) => { settle = resolve; });
            act(() => setBuiltinSourcesSettled(wait));
            expect(seen.at(-1)).not.toContain('netease');
            await act(async () => {
                settle();
                await wait;
            });
            expect(seen.at(-1)).toContain('netease');
            act(() => remove());
            expect(seen.at(-1)).not.toContain('netease');
        } finally {
            act(() => root.unmount());
            container.remove();
        }
    });
});
