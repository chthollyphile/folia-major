import { getOnlineMusicProvider } from '../../services/onlineMusic/providerRegistry';
import { isParticipantReady, participantRoute } from '../../services/onlineMusic/crossSource';
import type { AmllDbPlatform, LyricData, LyricProviderSource, SongResult } from '../../types';
import { calculateMatchScore, calculateMatchScoreDetails, type MatchAliases } from './matchScore';
import { getMatchArtistAliases, isNearAliasCandidate } from './matchAliases';
import { fetchAmllDbLyrics, getAmllDbMusicIds, searchAmllDbSongs } from './providers/amllDbProvider';
import { buildAmllDbSearchQueries, toAmllDbSongResults } from './amllDbCandidates';
import { applyChorusRangesByTime, type ChorusRange } from './chorusEffects';
import { isPureMusicLyricLines } from './pureMusic';
import { hasRenderableLyrics } from './validity';
import {
    getLyricSourceFallback,
    getLyricSourceFallbackAccess,
    getLyricSourceFallbackPolicy,
    getLyricSourceOwnAccess,
    type LyricMatchSearchTarget,
    type LyricSourceAccess,
    type LyricSourceCallOutcome,
    type LyricSourceFallbackPriority,
    type LyricSourceLyrics,
} from './lyricSources';

// src/utils/lyrics/lyricMatchSources.ts
// How each lyric source of lyricSources.ts is searched and fetched: for the match windows, for
// the automatic pick and for the metadata search. A platform source is reached through its
// provider, unless its own folder registered how else (registerLyricSourceAccess); AMLL DB, the
// host's own source, is reached here.

export type { LyricMatchSearchTarget, LyricSourceAccess, LyricSourceLyrics };

const AMLL_DB_SEARCH_PAGE_SIZE = 50;
const AMLL_DB_MAX_RESULTS = 20;
const MATCH_WINDOW_SEARCH_LIMIT = 50;

export type LyricMatchFetchResult = {
    lyrics: LyricData | null;
    isPureMusic: boolean;
    matchedLyricsProviderPlatform?: AmllDbPlatform;
};

// Whether the source takes part in the lyric match now (crossSource.ts): its platform is there and set up,
// and signed in where it answers only with an account. A source that is not registered does not.
export const isLyricMatchSourceOffered = (source: LyricProviderSource): boolean => isParticipantReady('lyrics', source);

// The online platform AMLL DB keeps a lyric under, by AMLL DB's own name for it: its chorus ranges are that
// platform's to give.
const AMLL_DB_PLATFORM_SOURCES: Record<AmllDbPlatform, LyricProviderSource> = { ncm: 'netease', qq: 'qq' };

/** The lyric source of the online platform AMLL DB keeps a lyric under, by AMLL DB's name for it. */
export const amllDbPlatformSource = (platform: AmllDbPlatform): LyricProviderSource => AMLL_DB_PLATFORM_SOURCES[platform];

/*
 * A call of a source that a fallback stands by for is told to the fallback's policy as it ends (noteSourceOutcome), for
 * the source's breaker: a source that keeps failing is paused and its fallback stands in for a while (crossSource.ts).
 * Only the calls made here are watched: every lyric and metadata call of a source goes through getLyricSourceAccess.
 */
const watched = <T>(source: LyricProviderSource, call: () => Promise<T>): Promise<T> => {
    const note = (outcome: LyricSourceCallOutcome) => {
        try {
            getLyricSourceFallbackPolicy().noteSourceOutcome?.(source, outcome);
        } catch (error) {
            console.warn('[lyricMatchSources] the fallback policy failed to take a source outcome', error);
        }
    };
    return call().then(
        (value) => {
            note({ ok: true });
            return value;
        },
        (error: unknown) => {
            note({ ok: false, error });
            throw error;
        },
    );
};

// `artistAliases` set on an access only when the source has it: an access without it asks nothing (matchAliases.ts).
const withArtistAliases = (
    ask: LyricSourceAccess['artistAliases'],
    wrap: (ask: NonNullable<LyricSourceAccess['artistAliases']>) => NonNullable<LyricSourceAccess['artistAliases']> = found => found,
): Pick<LyricSourceAccess, 'artistAliases'> => (ask ? { artistAliases: wrap(ask) } : {});

const watchedSourceAccess = (source: LyricProviderSource, access: LyricSourceAccess): LyricSourceAccess => ({
    ...access,
    search: (query, limit, target) => watched(source, () => access.search(query, limit, target)),
    fetch: (song, lent) => watched(source, () => access.fetch(song, lent)),
    ...withArtistAliases(access.artistAliases?.bind(access), ask => (songs: SongResult[]) => watched(source, () => ask(songs))),
});

const askAmllDbPlatformChorusRanges = async (
    source: LyricProviderSource,
    songId: number | string,
    priority: LyricSourceFallbackPriority,
): Promise<ChorusRange[]> => {
    const route = participantRoute('lyrics', source);
    if (route === 'fallback') return await getLyricSourceFallbackAccess(source, priority)?.getChorusRanges(songId) ?? [];
    if (route === null) return [];
    const lyrics = getOnlineMusicProvider(source)?.lyrics;
    if (!lyrics?.getChorusRanges) return [];
    return getLyricSourceFallback(source)
        ? await watched(source, async () => await lyrics.getChorusRanges?.(songId) ?? [])
        : await lyrics.getChorusRanges(songId);
};

/**
 * The chorus ranges of the song `songId` as the platform AMLL DB kept it under has them: from its source, or from the
 * fallback where the lyric match is routed there (crossSource.ts); none while the platform takes no part, and none where
 * asking failed. A failure is only logged: the AMLL DB lyric it would decorate is in hand and goes on without a chorus
 * (the gate and the source's breaker have counted the failure already).
 */
export const getAmllDbPlatformChorusRanges = async (
    platform: AmllDbPlatform,
    songId: number | string,
    priority: LyricSourceFallbackPriority = 'foreground',
): Promise<ChorusRange[]> => {
    const source = AMLL_DB_PLATFORM_SOURCES[platform];
    try {
        return await askAmllDbPlatformChorusRanges(source, songId, priority);
    } catch (error) {
        console.warn(`[lyricMatchSources] AMLL DB ${platform}/${songId}: its platform's chorus ranges were not had`, error);
        return [];
    }
};

const sortByMatchScore = (songs: SongResult[], target: LyricMatchSearchTarget) => (
    [...songs].sort((a, b) => calculateMatchScore(target, b) - calculateMatchScore(target, a))
);

const hasChorusMarkers = (lyrics: LyricData | null): boolean => (
    Boolean(lyrics?.lines.some(line => line.isChorus))
);

// AMLL 官方搜索直接返回已收录的歌曲，不用再先搜网易云 / QQ 后逐个探测（#515）。
// 按 buildAmllDbSearchQueries 的顺序搜，有结果就停；请求失败（限流、网络错误）时直接停止，不再发兜底请求。
export async function searchAmllDbLyricCandidates(
    query: string,
    target: LyricMatchSearchTarget,
): Promise<SongResult[]> {
    for (const params of buildAmllDbSearchQueries(query)) {
        const items = await searchAmllDbSongs(params, AMLL_DB_SEARCH_PAGE_SIZE);
        // Not searched (a rate limit, a server error, the network): not "nothing there" (an empty list).
        if (items === null) {
            throw new Error('AMLL DB search failed');
        }
        const candidates = toAmllDbSongResults(items);
        if (candidates.length > 0) {
            return sortByMatchScore(candidates, target).slice(0, AMLL_DB_MAX_RESULTS);
        }
    }
    return [];
}

// The AMLL DB lyric of a candidate its search gave, with NetEase's chorus ranges when the lyric
// was kept under a NetEase id and marks no chorus itself.
async function fetchAmllDbCandidateLyrics(song: SongResult): Promise<LyricSourceLyrics | null> {
    const platform = song.amllDbPlatform;
    if (!platform) {
        return null;
    }
    const fetchedLyrics = await fetchAmllDbLyrics(platform, getAmllDbMusicIds(platform, song));
    const lyrics = hasRenderableLyrics(fetchedLyrics) ? fetchedLyrics : null;
    // Only NetEase's ranges were ever asked for here (a QQ lyric's chorus comes with QQ's own fetch).
    const chorusRanges = platform === 'ncm' && !hasChorusMarkers(lyrics)
        ? await getAmllDbPlatformChorusRanges(platform, song.id)
        : [];

    return {
        lyrics: lyrics && chorusRanges.length > 0
            ? applyChorusRangesByTime(lyrics, chorusRanges)
            : lyrics,
        isPureMusic: false,
        matchedLyricsProviderPlatform: platform,
    };
}

// A platform source is searched and fetched through the provider registered under its id, and
// knows a song by its id. Its artists' other names are asked only of a provider that lists them: one without the
// member has no `artistAliases`, and the match asks nothing more of it than before.
const platformAccess = (providerId: LyricProviderSource): LyricSourceAccess => {
    const lyrics = getOnlineMusicProvider(providerId)?.lyrics;
    return {
        search: async (query, limit) => (await getOnlineMusicProvider(providerId)?.search?.searchSongs(query, limit, 0))?.items ?? [],
        fetch: async song => await getOnlineMusicProvider(providerId)?.lyrics?.getLyrics(song) ?? null,
        songKey: song => String(song.id),
        ...withArtistAliases(lyrics?.getArtistAliases?.bind(lyrics)),
    };
};

// AMLL DB is searched through its own API, by the words typed like the platforms (#515).
const AMLL_DB_ACCESS: Partial<LyricSourceAccess> = {
    search: (query, _limit, target) => searchAmllDbLyricCandidates(query, target),
    fetch: song => fetchAmllDbCandidateLyrics(song),
};

/**
 * How `source` is searched and fetched for `feature` (the lyric match, or the metadata match): as its platform, with
 * what its own folder registered over that (registerLyricSourceAccess), or as its fallback where crossSource.ts routes
 * the feature there, through the fallback's gate for a call of `priority`; AMLL DB as the host reaches it. A source a
 * fallback stands by for has its calls watched for its breaker (above).
 */
export const getLyricSourceAccess = (
    source: LyricProviderSource,
    feature: 'lyrics' | 'metadata' = 'lyrics',
    priority: LyricSourceFallbackPriority = 'foreground',
): LyricSourceAccess => {
    if (source === 'amll') return { ...platformAccess(source), ...AMLL_DB_ACCESS };
    const route = participantRoute(feature, source);
    const fallback = route === 'fallback' ? getLyricSourceFallbackAccess(source, priority) : undefined;
    if (fallback) return fallback;
    const access = { ...platformAccess(source), ...getLyricSourceOwnAccess(source) };
    return route === 'source' && getLyricSourceFallback(source) ? watchedSourceAccess(source, access) : access;
};

/** A search of the lyric match window: the songs, ranked, and the aliases they were ranked with (none: no aliases). */
export interface LyricMatchSearchResults {
    songs: SongResult[];
    aliases?: MatchAliases;
}

// The lyric match window's search: ranked by the match score, with the other names the source lists for the artists of
// the candidates whose title and length match while the artist does not (matchAliases.ts), as the automatic match does.
// The window scores each row with the same aliases, so a row ranked on an alias does not show the score it had without.
export async function searchLyricMatchResults(
    source: LyricProviderSource,
    query: string,
    target: LyricMatchSearchTarget,
): Promise<LyricMatchSearchResults> {
    const access = getLyricSourceAccess(source);
    const songs = await access.search(query, MATCH_WINDOW_SEARCH_LIMIT, target);
    const near = access.artistAliases && target.artist.trim()
        ? songs.filter(song => isNearAliasCandidate(calculateMatchScoreDetails(target, song)))
        : [];
    const aliases = near.length > 0 ? await getMatchArtistAliases(source, access, near) : undefined;
    if (!aliases) return { songs: sortByMatchScore(songs, target) };
    const scores = new Map(songs.map(song => [song, calculateMatchScoreDetails(target, song, 'metadata', aliases).score]));
    return { songs: [...songs].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)), aliases };
}

export async function fetchLyricsForMatchSource(
    source: LyricProviderSource,
    selectedResult: SongResult,
): Promise<LyricMatchFetchResult | null> {
    const result = await getLyricSourceAccess(source).fetch(selectedResult, { chorusRanges: [] });
    if (!result) return null;
    const isPureMusic = result.isPureMusic || isPureMusicLyricLines(result.lyrics?.lines);
    return {
        lyrics: !isPureMusic && hasRenderableLyrics(result.lyrics) ? result.lyrics : null,
        isPureMusic,
        ...(result.matchedLyricsProviderPlatform ? { matchedLyricsProviderPlatform: result.matchedLyricsProviderPlatform } : {}),
    };
}
