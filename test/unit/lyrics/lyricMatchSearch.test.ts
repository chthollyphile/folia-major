// @vitest-environment jsdom
// @builtin-sources
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';

// test/unit/lyrics/lyricMatchSearch.test.ts
// The search rules of the lyric match window (useLyricMatchSearch): what is searched and where,
// which answer counts, what a change of tab or of song does to the list and to the chosen result.
// The window only shows what the hook holds, so a broken rule looks like a list that is merely
// wrong: results of another source, another song's answer, a result chosen that is not in the list.
// The hook runs in a real React root; every search is answered by hand, so the order is fixed.

type Asked = { source: string; text: string; answer: (found: SongResult[]) => void; fail: (error: Error) => void };

const env = vi.hoisted(() => ({
    asked: [] as Asked[],
    // In the lyric registry's order, as the real hook offers them (AMLL DB first while no source mod takes NetEase over).
    sources: ['amll', 'qq', 'kugou'] as string[],
    // How each is answered: QQ Music by the anonymous fallback here.
    routes: { amll: 'source', qq: 'fallback', kugou: 'source' } as Record<string, 'source' | 'fallback'>,
    aliases: undefined as unknown,
}));

vi.mock('@/hooks/useLyricMatchSources', () => ({ useLyricMatchSources: () => ({ sources: env.sources, routes: env.routes }) }));
vi.mock('@/utils/lyrics/lyricMatchSources', () => ({
    // As the real one: AMLL DB is not searched by typed words.
    sourceSupportsManualSearch: (source: string) => source !== 'amll',
    // The results and the aliases they were ranked with: the window scores each row with the same aliases.
    searchLyricMatchResults: (source: string, text: string) => new Promise<{ songs: SongResult[]; aliases?: unknown }>((resolve, fail) => {
        env.asked.push({ source, text, answer: (found: SongResult[]) => resolve({ songs: found, aliases: env.aliases }), fail });
    }),
}));

const { useLyricMatchSearch } = await import('@/components/modal/lyric-match/useLyricMatchSearch');
const { buildLyricSearchQuery } = await import('@/utils/lyrics/searchQuery');
const { isLyricSourceAnonymous } = await import('@/components/shared/anonymousSource');
type Search = ReturnType<typeof useLyricMatchSearch>;
type Options = Parameters<typeof useLyricMatchSearch>[2];

const result = (id: string): SongResult => ({ id, name: id, artists: [], album: { id: '', name: '' }, durationMs: 1 } as unknown as SongResult);
const info = (title: string, artist = '', album = '') => ({ title, artist, album, durationMs: 1000 });
const named = { song: { id: 's1' }, info: info('Title', 'Artist') };
/** The search text made of that song's name and artist. */
const OWN_TEXT = buildLyricSearchQuery('Title', 'Artist', '');
/** A song with no name, artist or album: its own search text is empty. */
const nameless = { song: { id: 's0' }, info: info('') };

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('the search of the lyric match window', () => {
    let host: HTMLElement;
    let root: Root;
    let search: Search;

    beforeEach(() => {
        env.asked.length = 0;
        host = document.createElement('div');
        root = createRoot(host);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
    });

    const Probe: React.FC<{ of: { song: unknown; info: ReturnType<typeof info> }; options?: Options }> = ({ of, options }) => {
        search = useLyricMatchSearch(of.song, of.info, options);
        return null;
    };
    const draw = (of: typeof named, options?: Options) => act(async () => {
        root.render(React.createElement(Probe, { of, options }));
    });
    // What a step returns is not waited for: a search stays open until the test answers it.
    const does = (work: () => unknown) => act(async () => {
        void work();
    });
    /** Types into the search box and searches. */
    const searchFor = async (text: string) => {
        await does(() => search.setQuery(text));
        await does(() => search.submit());
    };
    const lastAsked = () => env.asked[env.asked.length - 1];
    const shown = () => ({ results: search.results.map(item => item.id), chosen: search.selectedResult?.id ?? null, searching: search.isSearching });

    it('starts from the song\'s own text on the first platform on offer, and chooses nothing by itself', async () => {
        await draw(named);
        expect(search.query).toBe(OWN_TEXT);
        // AMLL DB comes first in the order, but the window opens on a platform that can match.
        expect(env.asked.map(({ source, text }) => ({ source, text }))).toEqual([{ source: 'qq', text: OWN_TEXT }]);
        expect(shown()).toEqual({ results: [], chosen: null, searching: true });

        await does(() => lastAsked().answer([result('a'), result('b')]));
        expect(shown()).toEqual({ results: ['a', 'b'], chosen: null, searching: false });
    });

    // A local file waits for what it shows: its search text and scores are made of it.
    it('searches nothing until the song is ready, then its own text once', async () => {
        await draw(named, { ready: false });
        expect(env.asked).toHaveLength(0);
        await draw(named, { ready: false });
        expect(env.asked).toHaveLength(0);

        await draw(named, { ready: true });
        expect(search.query).toBe(OWN_TEXT);
        expect(env.asked.map(({ source, text }) => ({ source, text }))).toEqual([{ source: 'qq', text: OWN_TEXT }]);
        await draw(named, { ready: true });
        expect(env.asked).toHaveLength(1);
    });

    it('searches nothing on another tab before the song is ready, then its own text there once', async () => {
        await draw(named, { ready: false });
        await does(() => search.setSource('kugou'));
        expect(env.asked).toHaveLength(0);
        expect(shown()).toEqual({ results: [], chosen: null, searching: true });

        await draw(named, { ready: true });
        expect(env.asked.map(({ source, text }) => ({ source, text }))).toEqual([{ source: 'kugou', text: OWN_TEXT }]);

        // The tab it started on was never searched, so going back there searches it.
        await does(() => search.setSource('qq'));
        expect(env.asked.map(({ source }) => source)).toEqual(['kugou', 'qq']);
    });

    it('hands the window how each tab is answered, so the one the fallback answers is marked 匿名', async () => {
        await draw(named);
        expect(search.sources).toEqual(['amll', 'qq', 'kugou']);
        expect(search.sources.filter(id => isLyricSourceAnonymous(search.routes, id))).toEqual(['qq']);
    });

    it('keeps the aliases the results were ranked with, for the scores it shows', async () => {
        env.aliases = { artists: new Map([['a', ['Artist']]]) };
        await draw(named);
        await does(() => lastAsked().answer([result('a')]));
        expect(search.aliases).toBe(env.aliases);
        env.aliases = undefined;
        await searchFor('other');
        expect(search.aliases).toBeUndefined();
        await does(() => lastAsked().answer([result('b')]));
        expect(search.aliases).toBeUndefined();
    });

    it('chooses what the kind of song picks when a search answers', async () => {
        await draw(named, { pickResult: results => results[1] ?? null });
        await does(() => lastAsked().answer([result('a'), result('b')]));
        expect(shown().chosen).toBe('b');
    });

    it('searches the typed text without the spaces around it, and nothing for an empty box', async () => {
        await draw(named);
        await does(() => lastAsked().answer([result('a')]));

        await searchFor('  la la  ');
        expect(lastAsked().text).toBe('la la');
        await does(() => lastAsked().answer([result('b')]));

        await searchFor('   ');
        expect(env.asked).toHaveLength(2);
        // A search of nothing leaves what is there.
        expect(shown()).toEqual({ results: ['b'], chosen: null, searching: false });
    });

    it('drops an answer that a later search has overtaken, whichever arrives first', async () => {
        await draw(named);
        const first = lastAsked();
        await searchFor('second');
        const second = lastAsked();

        await does(() => first.answer([result('old')]));
        expect(shown()).toEqual({ results: [], chosen: null, searching: true });
        await does(() => second.answer([result('new')]));
        expect(shown()).toEqual({ results: ['new'], chosen: null, searching: false });

        await searchFor('third');
        const third = lastAsked();
        await searchFor('fourth');
        await does(() => lastAsked().answer([result('newest')]));
        await does(() => third.answer([result('late')]));
        expect(shown()).toEqual({ results: ['newest'], chosen: null, searching: false });
    });

    it('stops searching when a search fails, and keeps the list empty', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await draw(named);
        await does(() => lastAsked().fail(new Error('no network')));
        expect(shown()).toEqual({ results: [], chosen: null, searching: false });
    });

    it('on another tab: a local file searches what was typed, an online or Navidrome song goes back to its own text', async () => {
        await draw(named);
        await searchFor('typed');
        await does(() => search.setSource('kugou'));
        expect(search.query).toBe('typed');
        expect({ source: lastAsked().source, text: lastAsked().text }).toEqual({ source: 'kugou', text: 'typed' });

        await does(() => root.unmount());
        root = createRoot(host);
        env.asked.length = 0;
        await draw(named, { resetsQueryOnSourceChange: true });
        await searchFor('typed');
        await does(() => search.setSource('kugou'));
        expect(search.query).toBe(OWN_TEXT);
        expect({ source: lastAsked().source, text: lastAsked().text }).toEqual({ source: 'kugou', text: OWN_TEXT });
    });

    // AMLL DB has its own search now (#515): it takes the typed words like the platforms do.
    it('asks AMLL DB for the words typed, as it asks a platform', async () => {
        await draw(named);
        await does(() => search.setSource('qq'));
        await searchFor('typed');
        await does(() => search.setSource('amll'));
        expect({ source: lastAsked().source, text: lastAsked().text }).toEqual({ source: 'amll', text: 'typed' });
    });

    it('is on the first source that is left when the account of its tab is signed out', async () => {
        await draw(named);
        await does(() => search.setSource('qq'));
        expect(search.source).toBe('qq');
        env.sources = ['amll', 'kugou'];
        await draw(named);
        expect(search.source).toBe('kugou');
        env.sources = ['amll', 'qq', 'kugou'];
    });

    it('opens on AMLL DB only when no platform can match', async () => {
        env.sources = ['amll'];
        await draw(named);
        expect(search.source).toBe('amll');
        await does(() => root.unmount());
        root = createRoot(host);
        env.sources = [];
        await draw(named);
        expect(search.source).toBe('amll');
        env.sources = ['amll', 'qq', 'kugou'];
    });

    it('empties the list and the chosen result on another tab when there is nothing to search there', async () => {
        // An online song with no name of its own: the box goes back to that empty text.
        await draw(nameless, { pickResult: results => results[0] ?? null, resetsQueryOnSourceChange: true });
        expect(env.asked).toHaveLength(0);
        await searchFor('typed');
        await does(() => lastAsked().answer([result('a')]));
        expect(shown()).toEqual({ results: ['a'], chosen: 'a', searching: false });

        await does(() => search.setSource('kugou'));
        expect(env.asked).toHaveLength(1);
        // What the other source found is not this source's: Save would fetch from qq with a's id.
        expect(shown()).toEqual({ results: [], chosen: null, searching: false });

        // A local file: a result chosen, the box emptied, then another tab.
        await does(() => root.unmount());
        root = createRoot(host);
        env.asked.length = 0;
        await draw(named);
        await does(() => lastAsked().answer([result('b')]));
        await does(() => search.setSelectedResult(search.results[0]));
        await does(() => search.setQuery(''));
        await does(() => search.setSource('kugou'));
        expect(env.asked).toHaveLength(1);
        expect(shown()).toEqual({ results: [], chosen: null, searching: false });
    });

    it('does not show an earlier song\'s answer for a song that has nothing to search', async () => {
        await draw(named, { pickResult: results => results[0] ?? null });
        const earlier = lastAsked();

        await draw(nameless, { pickResult: results => results[0] ?? null });
        await does(() => earlier.answer([result('of-the-earlier-song')]));

        expect(env.asked).toHaveLength(1);
        expect(shown()).toEqual({ results: [], chosen: null, searching: false });
    });

    it('tells of every search that found a candidate (its own first, another tab, the box), and of none that found nothing', async () => {
        const onFound = vi.fn();
        await draw(named, { onFound });
        // The window's own first search, still under way: nothing yet.
        expect(onFound).not.toHaveBeenCalled();
        await does(() => lastAsked().answer([]));
        expect(onFound).not.toHaveBeenCalled();

        await does(() => search.setSource('kugou'));
        await does(() => lastAsked().answer([result('k')]));
        expect(onFound).toHaveBeenCalledOnce();

        await searchFor('typed words');
        await does(() => lastAsked().answer([result('t')]));
        expect(onFound).toHaveBeenCalledTimes(2);

        await searchFor('nothing like it');
        await does(() => lastAsked().answer([]));
        expect(onFound).toHaveBeenCalledTimes(2);

        // An answer a later search overtook is not this one's.
        await searchFor('first');
        const overtaken = lastAsked();
        await searchFor('second');
        await does(() => overtaken.answer([result('x')]));
        expect(onFound).toHaveBeenCalledTimes(2);
        await does(() => lastAsked().answer([result('y')]));
        expect(onFound).toHaveBeenCalledTimes(3);
    });

    it('tells of a candidate found by the window\'s own first search', async () => {
        const onFound = vi.fn();
        await draw(named, { onFound });
        await does(() => lastAsked().answer([result('a')]));
        expect(onFound).toHaveBeenCalledOnce();
    });

    it('tells of a search by hand (the box submitted), not of the window\'s own first search nor of another tab', async () => {
        const onSearchByHand = vi.fn();
        await draw(named, { onSearchByHand });
        expect(env.asked).toHaveLength(1);
        expect(onSearchByHand).not.toHaveBeenCalled();

        // Another tab only looks: it searches there, and tells nothing.
        await does(() => search.setSource('kugou'));
        expect(env.asked).toHaveLength(2);
        expect(onSearchByHand).not.toHaveBeenCalled();

        await searchFor('typed words');
        expect(onSearchByHand).toHaveBeenCalledOnce();
    });
});
