import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    LYRIC_SOURCES,
    getLyricSource,
    getLyricSourceFallback,
    getLyricSourceFallbackAccess,
    getLyricSourceFallbackPolicy,
    getLyricSourceRegistryVersion,
    getPlatformLyricSource,
    getRegisteredLyricSource,
    isLyricProviderSource,
    listLyricSourceFallbacks,
    registerLyricSource,
    registerLyricSourceFallback,
    setLyricSourceFallbackPolicy,
    subscribeLyricSourceRegistry,
    type LyricSourceEntry,
    type LyricSourceFallbackAccess,
} from '@/utils/lyrics/lyricSources';

// test/unit/lyrics/lyricSourceFallbackLayer.test.ts
// The fallback layer of the lyric source registry (lyricSources.ts): a fallback's entry fills its platform's place in
// the merged view while the main layer has no entry of that id, steps behind one that registers, and is back where it
// stood once that one goes. A fake fallback: nothing here is reached.

const fallbackEntry = (id: string): LyricSourceEntry => ({
    id, labelKey: `lyricProvider.${id}`, platform: true, metadataMatch: true, localMetadataIdentity: true,
});

const fakeAccess = (): LyricSourceFallbackAccess => ({
    search: vi.fn(async () => []),
    fetch: vi.fn(async () => null),
    songKey: song => String(song.id),
    knownById: songId => songId,
    getChorusRanges: vi.fn(async () => []),
    getSongDetail: vi.fn(async () => null),
});

const ids = () => LYRIC_SOURCES.map(source => source.id);
const undo: Array<() => void> = [];

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
});

describe('lyricSources · the fallback layer', () => {
    it('puts a fallback at its platform\'s place in the merged view, and only there', () => {
        // No source mod in this file: AMLL DB alone.
        expect(ids()).toEqual(['amll']);
        const access = fakeAccess();
        undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access }));
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), access));
        undo.push(registerLyricSourceFallback(fallbackEntry('kugou'), fakeAccess()));
        // netease first, kugou after amll: BUILT_IN_ORDER, whoever registers it.
        expect(ids()).toEqual(['netease', 'amll', 'kugou']);
        expect(getLyricSource('netease')).toMatchObject({ id: 'netease', platform: true, metadataMatch: true, localMetadataIdentity: true });
        expect(isLyricProviderSource('netease')).toBe(true);
        // The main layer knows nothing of it.
        expect(getRegisteredLyricSource('netease')).toBeUndefined();
        expect(getLyricSourceFallback('netease')?.id).toBe('netease');
        expect(getLyricSourceFallbackAccess('netease')).toBe(access);
        expect(listLyricSourceFallbacks().map(source => source.id)).toEqual(['netease', 'kugou']);
    });

    it('shows a fallback in the merged view whether or not its policy lets it be asked, as a mod entry whose source is not ready', () => {
        // No policy installed: it fails closed, every fallback is off.
        expect(getLyricSourceFallbackPolicy().availability('netease')).toBe('off');
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        expect(getPlatformLyricSource('netease')?.id).toBe('netease');
        expect(isLyricProviderSource('netease')).toBe(true);
        expect(ids()).toContain('netease');
        undo.push(setLyricSourceFallbackPolicy({ availability: () => 'paused' }));
        expect(getPlatformLyricSource('netease')?.id).toBe('netease');
    });

    it('steps behind a main entry of its id, and is back where it stood once that entry goes', () => {
        undo.push(registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess()));
        const withFallback = ids();
        const modEntry: LyricSourceEntry = { id: 'netease', labelKey: 'mod.netease', platform: true, needsAccount: true };
        const unregister = registerLyricSource(modEntry);
        // One entry of the id, the main one, at the same place.
        expect(ids()).toEqual(withFallback);
        expect(getLyricSource('netease')).toMatchObject({ labelKey: 'mod.netease', needsAccount: true });
        expect(getRegisteredLyricSource('netease')).toMatchObject({ labelKey: 'mod.netease' });
        // Still registered behind it.
        expect(getLyricSourceFallback('netease')?.labelKey).toBe('lyricProvider.netease');
        unregister();
        expect(ids()).toEqual(withFallback);
        expect(getLyricSource('netease')?.labelKey).toBe('lyricProvider.netease');
        expect(getRegisteredLyricSource('netease')).toBeUndefined();
    });

    it('a fallback registered behind a main entry already there stays hidden; taking it out leaves the main entry', () => {
        const unregisterMain = registerLyricSource({ id: 'netease', labelKey: 'mod.netease', platform: true });
        undo.push(unregisterMain);
        const unregisterFallback = registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess());
        expect(getLyricSource('netease')?.labelKey).toBe('mod.netease');
        expect(ids().filter(id => id === 'netease')).toHaveLength(1);
        unregisterFallback();
        expect(getLyricSource('netease')?.labelKey).toBe('mod.netease');
        expect(getLyricSourceFallback('netease')).toBeUndefined();
    });

    it('a second fallback of the id replaces the first, whose remover then does nothing', () => {
        undo.push(setLyricSourceFallbackPolicy({ availability: () => 'on', reach: (_id, access) => access }));
        const first = registerLyricSourceFallback(fallbackEntry('qq'), fakeAccess());
        const secondAccess = fakeAccess();
        undo.push(registerLyricSourceFallback({ ...fallbackEntry('qq'), labelKey: 'second' }, secondAccess));
        first();
        expect(getLyricSourceFallbackAccess('qq')).toBe(secondAccess);
        expect(getLyricSourceFallback('qq')?.labelKey).toBe('second');
    });

    it.each([
        ['before any policy is installed', null],
        ['under a policy with no gate', { availability: () => 'on' as const }],
    ])('refuses every call of a fallback %s, sending nothing, its key as registered', async (_name, policy) => {
        if (policy) undo.push(setLyricSourceFallbackPolicy(policy));
        const access = fakeAccess();
        undo.push(registerLyricSourceFallback(fallbackEntry('qq'), access));
        const reached = getLyricSourceFallbackAccess('qq');
        expect(reached).not.toBe(access);
        await expect(reached?.search('Song', 10)).rejects.toThrow('no gate');
        await expect(reached?.fetch({ id: 7 } as never, { chorusRanges: [] })).rejects.toThrow('no gate');
        await expect(reached?.getChorusRanges(7)).rejects.toThrow('no gate');
        await expect(reached?.getSongDetail(7)).rejects.toThrow('no gate');
        expect(reached?.songKey({ id: 7 } as never)).toBe('7');
        expect(access.search).not.toHaveBeenCalled();
        expect(access.fetch).not.toHaveBeenCalled();
    });

    it('bumps the version and tells its listeners when a fallback comes or goes, and when the policy changes', () => {
        const listener = vi.fn();
        undo.push(subscribeLyricSourceRegistry(listener));
        const start = getLyricSourceRegistryVersion();
        const remove = registerLyricSourceFallback(fallbackEntry('netease'), fakeAccess());
        expect(getLyricSourceRegistryVersion()).toBeGreaterThan(start);
        const added = getLyricSourceRegistryVersion();
        remove();
        expect(getLyricSourceRegistryVersion()).toBeGreaterThan(added);
        const removed = getLyricSourceRegistryVersion();
        const unset = setLyricSourceFallbackPolicy({ availability: () => 'on' });
        unset();
        expect(getLyricSourceRegistryVersion()).toBe(removed + 2);
        expect(listener).toHaveBeenCalledTimes(4);
        expect(getLyricSource('netease')).toBeUndefined();
    });
});

