import { useEffect, useRef, useState } from 'react';
import type { LyricProviderSource, SongResult } from '../../../types';
import { useLyricMatchSources, type LyricMatchSources } from '../../../hooks/useLyricMatchSources';
import { searchLyricMatchResults, type LyricMatchSearchTarget } from '../../../utils/lyrics/lyricMatchSources';
import type { MatchAliases } from '../../../utils/lyrics/matchScore';
import { getLyricSource } from '../../../utils/lyrics/lyricSources';
import type { LyricMatchSource } from '../../../utils/lyrics/matchResult';
import { buildLyricSearchQuery } from '../../../utils/lyrics/searchQuery';

// src/components/modal/lyric-match/useLyricMatchSearch.ts
// The search of the lyric match window: the source it is on, the text in the search box, the
// results and the chosen one. A kind of song says what the song is called and, if it wants,
// which result is chosen when a search answers.

/** What the song being matched is called: the first search text is made of it, and results are scored against it. */
export type LyricMatchSongInfo = Required<LyricMatchSearchTarget>;

export interface LyricMatchSearchOptions {
    /** The result chosen when a search answers. Without it none is: the person chooses. */
    pickResult?: (results: SongResult[]) => SongResult | null;
    /**
     * True: on another source the search box goes back to the song's own text. Otherwise the text
     * the person typed is searched on the new source too.
     */
    resetsQueryOnSourceChange?: boolean;
    /**
     * False: the song's own search is not made yet (a local file waits for what it shows, the search text and the
     * scores being made of it); the window shows it searching, with nothing found. It is made once this turns true.
     * True when left out.
     */
    ready?: boolean;
    /**
     * Called when the person searches by hand: submits the search box. Not for the window's own first search nor for
     * turning to another source tab, which only look. A local song lets its stopped automatic lyric search go again
     * then.
     */
    onSearchByHand?: () => void;
    /**
     * Called when a search finds at least one candidate, whichever made it (the window's own, another tab, the box).
     * Something was found for the song: a local song's stopped automatic lyric search goes again, as a hit lets it
     * go. A search that finds nothing calls nothing.
     */
    onFound?: () => void;
}

// AMLL DB, the host's own source: the window opens on it only when no platform can match.
const AMLL_SOURCE: LyricProviderSource = 'amll';

// The source the window is on, with the sources it offers. Until one is chosen it is on the first platform on
// offer (a registered source that can match now), else the first source on offer, else AMLL DB. An account can be
// signed out under the open window: its tab goes, and the window is then on that default again. With them, how
// each is answered (its tab marked 「匿名」 when the anonymous fallback answers it).
const useLyricMatchSourceChoice = (): [LyricProviderSource, (source: LyricProviderSource) => void, LyricMatchSources] => {
    const offered = useLyricMatchSources();
    const [chosen, setChosen] = useState<LyricProviderSource | null>(null);
    const { sources } = offered;
    const fallback = sources.find(id => getLyricSource(id)?.platform) ?? sources.at(0) ?? AMLL_SOURCE;
    return [chosen !== null && sources.includes(chosen) ? chosen : fallback, setChosen, offered];
};

export const useLyricMatchSearch = (
    song: unknown,
    songInfo: LyricMatchSongInfo,
    { pickResult, resetsQueryOnSourceChange, ready = true, onSearchByHand, onFound }: LyricMatchSearchOptions = {},
) => {
    const [source, setSource, { sources, routes }] = useLyricMatchSourceChoice();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<SongResult[]>([]);
    // The aliases the results were ranked with (lyricMatchSources.ts): the window scores each row with them.
    const [aliases, setAliases] = useState<MatchAliases | undefined>(undefined);
    const [isSearching, setIsSearching] = useState(false);
    const [selectedResult, setSelectedResult] = useState<SongResult | null>(null);
    const requestIdRef = useRef(0);
    const searchedSourceRef = useRef(source);

    const songQuery = buildLyricSearchQuery(songInfo.title, songInfo.artist, songInfo.album);

    // Every source is searched by the text in the box. An answer that a later search has overtaken
    // is dropped. `anew`: the song or the tab changed, so what
    // the search before found is not this one's and goes even when there is nothing to search.
    const runSearch = async (typed: string, activeSource: LyricMatchSource, anew = false) => {
        const text = typed.trim();
        if (!text) {
            if (anew) {
                requestIdRef.current += 1;
                setIsSearching(false);
                setResults([]);
                setAliases(undefined);
                setSelectedResult(null);
            }
            return;
        }

        const requestId = ++requestIdRef.current;
        setIsSearching(true);
        setResults([]);
        setAliases(undefined);
        setSelectedResult(null);

        try {
            const found = await searchLyricMatchResults(activeSource, text, songInfo);
            if (requestId !== requestIdRef.current) return;
            if (found.songs.length > 0) onFound?.();

            setResults(found.songs);
            setAliases(found.aliases);
            setSelectedResult(pickResult?.(found.songs) ?? null);
        } catch (error) {
            console.error('[LyricMatch] Search failed:', error);
        } finally {
            if (requestId === requestIdRef.current) {
                setIsSearching(false);
            }
        }
    };

    // A song starts from its own search text, once it is ready. Until then it waits: what the song before found, and
    // its search still under way, are not this one's (saving one would store it on this song).
    useEffect(() => {
        setQuery(songQuery);
        if (ready) {
            searchedSourceRef.current = source;
            void runSearch(songQuery, source, true);
            return;
        }
        requestIdRef.current += 1;
        setResults([]);
        setAliases(undefined);
        setSelectedResult(null);
        setIsSearching(true);
    }, [song, ready]);

    // Another source while the song is not ready yet searches nothing: the song's own search, once ready, is on it.
    useEffect(() => {
        if (searchedSourceRef.current === source || !ready) return;
        searchedSourceRef.current = source;
        if (resetsQueryOnSourceChange) {
            setQuery(songQuery);
            void runSearch(songQuery, source, true);
        } else {
            void runSearch(query, source, true);
        }
    }, [source]);

    return {
        songInfo,
        source,
        setSource,
        sources,
        /** How each source on offer is answered: by its platform's source, or by the anonymous fallback. */
        routes,
        query,
        setQuery,
        results,
        aliases,
        isSearching,
        selectedResult,
        setSelectedResult,
        /** Searches the text in the box on the source the window is on. */
        submit: () => {
            onSearchByHand?.();
            return runSearch(query, source);
        },
    };
};

export type LyricMatchSearch = ReturnType<typeof useLyricMatchSearch>;
