import { AmllDbPlatform, LyricData, LyricProviderSource, SongResult } from '../../types';
import { getOnlineMusicProvider } from '../../services/onlineMusic/providerRegistry';
import type { ProviderLyricSearchAlias, ProviderLyricsResult } from '../../types/onlineMusic';
import { fetchAmllDbLyrics, getAmllDbMusicIds } from './providers/amllDbProvider';
import { applyChorusRangesByTime } from './chorusEffects';
import type { ChorusRange } from './chorusEffects';
import { normalizeLyricMatchDurationMs } from './duration';
import { AUTO_MATCH_MIN_SCORE, calculateMatchScoreDetails, isCoverSingersRecording, isSameSongTitleVersion, type MatchAliases } from './matchScore';
import { getMatchArtistAliases, isNearAliasCandidate } from './matchAliases';
import { buildLyricSearchQuery } from './searchQuery';
import { metadataIdentityOf } from './metadataIdentity';
import { buildLyricSourceOrder } from './sourcePriority';
import { resolveProviderLyricsChorus } from './chorusResolver';
import { hasRenderableLyrics } from './validity';
import {
    amllDbPlatformSource,
    getAmllDbPlatformChorusRanges,
    getLyricSourceAccess,
    isLyricMatchSourceOffered,
    searchAmllDbLyricCandidates,
} from './lyricMatchSources';
import { participants } from '../../services/onlineMusic/crossSource';
import { sourcesSettledNow } from '../../services/onlineMusic/sourceReadiness';
import { getLyricSource } from './lyricSources';
import type { LyricSourceFallbackPriority, PlatformLyricSource } from './lyricSources';
import type { LocalSongMetadataLyricCandidate } from './localSongMatchContext';
import { asksBeforeOwnWordTiming, keepsOwnWordTiming } from './ownWordTiming';

// src/utils/lyrics/autoMatchBestLyric.ts
// Utility module for preferring word-by-word lyrics while retaining a usable line-by-line fallback.

const PROVIDER_SEARCH_TIMEOUT_MS = 3500;
const PROVIDER_LYRIC_TIMEOUT_MS = 5000;
const AUTO_MATCH_SEARCH_LIMIT = 10;
const SHOULD_LOG_MATCH_DETAILS = import.meta.env.DEV;

const hasChorusMarkers = (lyrics: LyricData | null): boolean => (
    Boolean(lyrics?.lines.some(line => line.isChorus))
);

export interface AutoMatchProviderCandidate {
    /** The lyric source the song's own platform is (getPlatformLyricSource). */
    providerId: PlatformLyricSource;
    song: SongResult;
    lyricsResult: ProviderLyricsResult;
}

export interface AutoMatchBestLyricOptions {
    album?: string;
    preferredSource?: LyricProviderSource;
    metadataCandidate?: LocalSongMetadataLyricCandidate;
    exactMatchOnly?: boolean;
    /**
     * Ask this one source and no other: its best-scoring song (same scoring and threshold as always) and that song's
     * lyrics, word-by-word or not. No other source, AMLL DB included, is tried, and nothing falls back. Nothing when
     * the source is not a lyric source on offer.
     */
    onlySource?: LyricProviderSource;
    providerCandidate?: AutoMatchProviderCandidate;
    /**
     * The listener's setting to keep a platform's own word timing (`prefersOwnWordByWord`) over
     * every source but the preferred one; on when left out. Off, those lyrics are matched like
     * any other source's.
     */
    keepOwnWordTiming?: boolean;
    /**
     * The song has lyrics of its own (embedded or beside a local file, its platform's) or its platform calls it pure
     * music (hasOwnLyricAnswer): an original's lyrics taken on a cover's timing alone never stand in for them. Those in
     * `providerCandidate` count without it.
     */
    songHasLyrics?: boolean;
    /**
     * A platform source whose search with the album answers with no song taken is searched once more without it, in
     * the round under the given title and artist only; the songs are still scored against the album. Off when left
     * out. Local and Navidrome songs pass it: their album is the file's own tag, which a platform may not list (a long
     * soundtrack title). An online song's album is its platform's own, so searching again would seldom find more and
     * could hold its start back by up to one search timeout per source.
     */
    retryWithoutAlbum?: boolean;
    /** Another name the artist may be listed under; asked for only when the given one finds nothing. */
    alternateArtist?: () => Promise<string | null>;
    /**
     * Another title and artist the song's own provider lists the same song under (its original
     * name, say); asked for only when the given ones find no word-level lyric.
     */
    searchAlias?: () => Promise<ProviderLyricSearchAlias | null>;
    /**
     * How urgent this match is for a source the anonymous fallback stands in for (its gate orders calls by it):
     * 'foreground' when left out (playback, the match windows); 'prefetch' for the next song's, ahead of time.
     */
    fallbackPriority?: LyricSourceFallbackPriority;
    /**
     * Told once the match has ended (not when it throws) how it ended (AutoMatchOutcome). Only a caller that keeps
     * count of searches that found nothing passes it (a local song); it changes nothing of the match.
     */
    onOutcome?: (outcome: AutoMatchOutcome) => void;
    /** @deprecated Use providerCandidate so the baseline follows the song's provider. */
    neteaseCandidate?: {
        id: number | string;
        lyrics: LyricData | null;
        isPureMusic?: boolean;
        chorusRanges?: ChorusRange[];
    };
}

export type AutoMatchBestLyricMatch = {
    lyrics: LyricData;
    source: LyricProviderSource;
    id: number | string;
    qqMid?: string;
    kgHash?: string;
    song: SongResult;
    matchedLyricsProviderPlatform?: 'ncm' | 'qq';
    isPureMusic?: false;
    /**
     * Taken on a cover's timing alone (MatchScoreDetails.coverTimingMatched), as the last resort: the lyrics are an
     * original's, and `song` is not this song. Its cover, artists and album are not this song's to take.
     */
    coverTimingOnly?: true;
};

export type AutoMatchBestLyricPureMusic = {
    isPureMusic: true;
    source?: LyricProviderSource;
    id?: number | string;
};

export type AutoMatchBestLyricResult = AutoMatchBestLyricMatch | AutoMatchBestLyricPureMusic | null;

/**
 * How a match ended. 'found': it took something (lyrics or a pure-music verdict). 'none': it took nothing, and that
 * is the sources' answer: at least one platform source answered, none failed or timed out, and none was left out only
 * for a while (the sources not settled yet, a fallback paused by its breaker). 'unreached': it took nothing, and
 * something was not heard (a platform source failed or timed out, was left out for a while, or none answered at all).
 * AMLL DB's own search counts only when it fails or times out (unreached); its answer alone, empty or not, does not
 * make a 'none', and a search not made (no title or artist to check an entry against) counts nothing.
 */
export type AutoMatchOutcome = 'found' | 'none' | 'unreached';

// Whether `song` is the song picked for `source` in the metadata dialog: by the id the metadata match stores
// (metadataIdentity.ts), or, as before, by the source's key of its id.
const isSelectedMetadataCandidate = (
    source: LyricProviderSource,
    song: SongResult,
    candidate?: AutoMatchBestLyricOptions['metadataCandidate'],
): boolean => {
    if (!candidate || candidate.source !== source) return false;
    if (String(metadataIdentityOf(source, song)) === String(candidate.songId)) return true;
    const { songKey } = getLyricSourceAccess(source);
    return songKey(song) === songKey({ id: candidate.songId });
};

// A source's pick among its search results: `song`, the best one taken on its identity, and `coverTiming`, the best
// one only a cover's timing takes (MatchScoreDetails.coverTimingMatched), kept for the last resort.
interface CandidatePick {
    song: SongResult | null;
    coverTiming: SongResult | null;
}

function selectBestCandidate(
    source: LyricProviderSource,
    songs: SongResult[],
    target: { title: string; artist: string; durationMs: number; album?: string },
    aliases?: MatchAliases,
): CandidatePick {
    const isReliableCandidate = (details: ReturnType<typeof calculateMatchScoreDetails>) =>
        details.titleMatched && details.identityMatched;
    const isAcceptedCandidate = (details: ReturnType<typeof calculateMatchScoreDetails>) =>
        isReliableCandidate(details) && details.score >= AUTO_MATCH_MIN_SCORE;

    // The cover singer's own recording, when one passes, goes first.
    const scored = songs
        .slice(0, AUTO_MATCH_SEARCH_LIMIT)
        .map((song) => {
            const details = calculateMatchScoreDetails(target, song, 'lyrics', aliases);
            return { song, details, coverSingers: isAcceptedCandidate(details) && isCoverSingersRecording(target, song) };
        })
        .sort((a, b) => Number(b.coverSingers) - Number(a.coverSingers) || b.details.score - a.details.score);

    if (SHOULD_LOG_MATCH_DETAILS) {
        for (const item of scored) {
            console.log(
                `[autoMatchBestLyric] ${source} candidate "${item.song.name}" score=${item.details.score} ` +
                `(title=${item.details.titleMatched ? 'hit' : 'miss'}, artist=${item.details.artistMatched ? 'hit' : 'miss'}, ` +
                `coverTiming=${item.details.coverTimingMatched ? 'hit' : 'miss'}, ` +
                `album=${item.details.albumMatched === null ? 'n/a' : (item.details.albumMatched ? 'hit' : 'miss')}, ` +
                `duration=${item.details.durationMatched === null ? 'n/a' : (item.details.durationMatched ? 'hit' : 'miss')})`
            );
        }
    }

    const best = scored.find(item => isReliableCandidate(item.details)) ?? scored[0];
    // The song taken on its identity is not kept again for the last resort.
    const coverTiming = scored.find(item => item.details.coverTimingMatched
        && !(item === best && isAcceptedCandidate(item.details)))?.song ?? null;
    if (!best) {
        return { song: null, coverTiming };
    }

    console.log(`[autoMatchBestLyric] Best ${source} candidate: "${best.song.name}" score=${best.details.score}`);
    if (!isReliableCandidate(best.details)) {
        console.log(`[autoMatchBestLyric] Skipping ${source} candidate because title and identity fields did not match`);
        return { song: null, coverTiming };
    }
    if (!isAcceptedCandidate(best.details)) {
        console.log(`[autoMatchBestLyric] Skipping ${source} candidate because score ${best.details.score} is below ${AUTO_MATCH_MIN_SCORE}`);
        return { song: null, coverTiming };
    }

    return { song: best.song, coverTiming };
}

// AMLL DB's own search gives entries with no duration, whose artists are one act's names in several languages.
// One is taken when its title matches naming the same cut (isSameSongTitleVersion: a TV size has its own timing, and
// with no duration nothing else tells the two apart) and one of its artist names matches; the album, often another
// release of the song there, only ranks the entries that pass. With no duration either, a cover is not given an
// original's entry here (MatchScoreDetails.coverTimingMatched needs both lengths): only its singer's own.
function selectAmllDbSearchCandidate(
    songs: SongResult[],
    target: { title: string; artist: string; durationMs: number; album?: string }
): SongResult | null {
    const passing = songs
        .slice(0, AUTO_MATCH_SEARCH_LIMIT)
        .flatMap((song) => {
            if (!isSameSongTitleVersion(target, song)) return [];
            // Scored under each of its artist names alone, the best one kept.
            const best = (song.artists.length > 0 ? song.artists : [{ id: 0, name: '' }])
                .map(alias => calculateMatchScoreDetails(target, { ...song, artists: [alias] }))
                .filter(details => details.titleMatched && details.artistMatched)
                .sort((a, b) => b.score - a.score)
                .at(0);
            return best ? [{ song, score: best.score }] : [];
        })
        .sort((a, b) => b.score - a.score);
    const picked = passing.at(0);
    if (!picked) {
        console.log('[autoMatchBestLyric] No AMLLDB search entry matched the title, its version and an artist name');
        return null;
    }
    console.log(`[autoMatchBestLyric] Best AMLLDB search entry: "${picked.song.name}" score=${picked.score}`);
    return picked.song;
}

// The end of an AMLL DB lyric found by its search, checked against the song's duration when that is known: past it
// by more than the widest gap the duration score tells apart (10 s), or before 60% of it (more than any outro), the
// lyric is timed to another cut of the song.
const AMLL_DB_SEARCH_END_SLACK_MS = 10_000;
const AMLL_DB_SEARCH_MIN_END_RATIO = 0.6;
const fitsSongDuration = (lyrics: LyricData, durationMs: number): boolean => {
    if (durationMs <= 0) return true;
    const endMs = lyrics.lines.reduce((end, line) => Math.max(end, line.endTime), 0) * 1000;
    return endMs <= durationMs + AMLL_DB_SEARCH_END_SLACK_MS && endMs >= durationMs * AMLL_DB_SEARCH_MIN_END_RATIO;
};

// Bounds slow remote providers so one source cannot block the whole automatic match.
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
        return await Promise.race([
            promise,
            new Promise<T>((resolve) => {
                timer = setTimeout(() => {
                    console.warn(`[autoMatchBestLyric] ${label} timed out after ${timeoutMs}ms`);
                    resolve(fallback);
                }, timeoutMs);
            })
        ]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

// What one autoMatchBestLyric call shares across its searches under another name (an alias, another artist name).
interface AutoMatchRun {
    // AMLL DB's own search is rate limited: a song gets one round of it, whichever name it is made under.
    amllDbSearched: boolean;
    // A platform source's search or lyric fetch answered (an empty list too): something was asked and heard back.
    answered: boolean;
    // A platform source's search or lyric fetch threw (an upstream refusal, the network, the fallback's gate or breaker)
    // or timed out: what it would have found is not known.
    failed: boolean;
}

// What withTimeout answers for a search that did not answer in time: a failure, not "nothing found".
const TIMED_OUT = Symbol('timed out');

/**
 * Searches and matches the best lyric across the lyric sources of lyricSources.ts.
 * Source priority follows the configured preference, while word-by-word lyrics outrank line-by-line lyrics.
 * A match is considered perfect if duration difference is <= 3s and title is matched.
 * Returns the parsed lyrics and matching details, or null if no reliable match is found.
 * `searchesWithoutAlbum`: options.retryWithoutAlbum, for the round under the given title and artist only.
 */
async function matchUnderArtist(
    title: string,
    artist: string,
    durationMs: number,
    options: AutoMatchBestLyricOptions,
    run: AutoMatchRun,
    searchesWithoutAlbum = false,
): Promise<AutoMatchBestLyricResult> {
    const searchQuery = buildLyricSearchQuery(title, artist, options.album);
    const albumlessQuery = buildLyricSearchQuery(title, artist);
    const queryWithoutAlbum = searchesWithoutAlbum && albumlessQuery !== searchQuery ? albumlessQuery : null;
    const normalizedDurationMs = normalizeLyricMatchDurationMs(durationMs);
    console.log(`[autoMatchBestLyric] Initiating best lyric auto-match for "${searchQuery}" (Duration: ${normalizedDurationMs}ms)`);
    const targetSong = { title, artist, album: options.album, durationMs: normalizedDurationMs };
    const providerCandidate = options.providerCandidate ?? (options.neteaseCandidate ? {
        providerId: 'netease' as const,
        song: {
            id: options.neteaseCandidate.id,
            name: title,
            artists: artist ? [{ id: 0, name: artist }] : [],
            album: { id: 0, name: options.album || '' },
            durationMs: normalizedDurationMs,
            sourceRef: { kind: 'online' as const, providerId: 'netease', mediaId: String(options.neteaseCandidate.id) },
        },
        lyricsResult: {
            lyrics: options.neteaseCandidate.lyrics,
            isPureMusic: options.neteaseCandidate.isPureMusic ?? false,
            chorusRanges: options.neteaseCandidate.chorusRanges ?? [],
        },
    } : undefined);
    const activeProviderChorusRanges: ChorusRange[] = providerCandidate?.lyricsResult.chorusRanges ?? [];
    // The chorus ranges a source that shares them gave in this run, that source and the id of its song they are of (more
    // than one platform lends).
    let sharedChorusRanges: ChorusRange[] = [];
    let sharedChorusSource: LyricProviderSource | null = null;
    let sharedChorusSongId: string | null = null;
    const bestCandidates = new Map<LyricProviderSource, SongResult | null>();
    // Each source's song only a cover's timing takes (selectBestCandidate), asked after everything else.
    const coverTimingCandidates = new Map<LyricProviderSource, SongResult>();
    const songHasLyrics = options.songHasLyrics === true
        || hasOwnLyricAnswer(providerCandidate?.lyricsResult.lyrics, providerCandidate?.lyricsResult.isPureMusic);
    // Written by the steps below; the cast keeps the type wide for the reads after them.
    let lineByLineFallback = null as AutoMatchBestLyricMatch | null;

    // A preferred source that is not on offer (Spotify with no account signed in) counts as none
    // chosen; the song's own platform is always on offer, its lyrics being in hand.
    const preferredSource = options.preferredSource
        && (options.preferredSource === providerCandidate?.providerId || isLyricMatchSourceOffered(options.preferredSource))
        ? options.preferredSource
        : undefined;
    const searchOrder = options.onlySource
        ? [options.onlySource]
        : options.exactMatchOnly && options.metadataCandidate
            ? [options.metadataCandidate.source]
            : buildLyricSourceOrder(preferredSource);

    // A platform source's song for the title and artist: the active song when it is that
    // platform's own, the song picked in the metadata dialog when there is one, else the best of
    // one search, made only while the source is on offer. Found once in a run.
    const getBestCandidate = async (source: LyricProviderSource): Promise<SongResult | null> => {
        const found = bestCandidates.get(source);
        if (found !== undefined) return found;
        try {
            const candidate = await findBestCandidate(source);
            bestCandidates.set(source, candidate);
            return candidate;
        } catch (error) {
            // A search that failed is not made again in this run: the source has no candidate.
            bestCandidates.set(source, null);
            run.failed = true;
            throw error;
        }
    };

    const findBestCandidate = async (source: LyricProviderSource): Promise<SongResult | null> => {
        if (providerCandidate?.providerId === source) return providerCandidate.song;
        if (!isLyricMatchSourceOffered(source)) return null;
        const access = getLyricSourceAccess(source, 'lyrics', options.fallbackPriority);
        const picked = options.metadataCandidate?.source === source ? options.metadataCandidate : undefined;
        if (picked && access.knownById) {
            const songId = access.knownById(picked.songId);
            return songId === null ? null : {
                id: songId,
                name: title,
                artists: artist ? [{ id: 0, name: artist }] : [],
                album: { id: 0, name: options.album || '' },
                durationMs: normalizedDurationMs,
                sourceRef: { kind: 'online', providerId: source, mediaId: String(songId) },
            };
        }

        // One search's songs; TIMED_OUT when it did not answer in time.
        const search = async (query: string): Promise<SongResult[] | typeof TIMED_OUT> => {
            const songs = (await withTimeout<SongResult[] | typeof TIMED_OUT>(
                access.search(query, AUTO_MATCH_SEARCH_LIMIT, targetSong),
                PROVIDER_SEARCH_TIMEOUT_MS,
                `${source} search`,
                TIMED_OUT,
            )) ?? [];
            if (songs === TIMED_OUT) run.failed = true;
            else run.answered = true;
            return songs;
        };
        // The song taken among one search's songs, or null.
        const pickAmong = async (songs: SongResult[]): Promise<SongResult | null> => {
            if (picked) {
                const exactCandidate = songs.find(song => isSelectedMetadataCandidate(source, song, picked));
                if (exactCandidate || options.exactMatchOnly) {
                    return exactCandidate ?? null;
                }
            }
            const pick = selectBestCandidate(source, songs, targetSong);
            // The first search's song for a cover's timing stays: the search without the album is the looser one.
            if (pick.coverTiming && !coverTimingCandidates.has(source)) coverTimingCandidates.set(source, pick.coverTiming);
            if (pick.song || !access.artistAliases || !artist.trim()) return pick.song;
            // None taken: the candidates whose title and length match while the artist does not are scored again with
            // the other names the source lists for their artists (matchAliases.ts). A cover's timing reads no alias.
            const near = songs
                .slice(0, AUTO_MATCH_SEARCH_LIMIT)
                .filter(song => isNearAliasCandidate(calculateMatchScoreDetails(targetSong, song, 'lyrics')));
            const aliases = near.length > 0 ? await getMatchArtistAliases(source, access, near) : undefined;
            return aliases ? selectBestCandidate(source, songs, targetSong, aliases).song : null;
        };

        // A search that failed (thrown) or timed out is not made again without the album: only one that answered.
        const songs = await search(searchQuery);
        if (songs === TIMED_OUT) return null;
        const found = await pickAmong(songs);
        if (found || !queryWithoutAlbum) return found;
        console.log(`[autoMatchBestLyric] ${source}: none taken for "${searchQuery}"; searching again as "${queryWithoutAlbum}"`);
        const songsWithoutAlbum = await search(queryWithoutAlbum);
        return songsWithoutAlbum === TIMED_OUT ? null : await pickAmong(songsWithoutAlbum);
    };

    // The source's lyrics for `song`: those already in hand when it is the active song, else fetched.
    const getProcessed = async (source: LyricProviderSource, song: SongResult): Promise<ProviderLyricsResult | null> => {
        const access = getLyricSourceAccess(source, 'lyrics', options.fallbackPriority);
        if (providerCandidate?.providerId === source && access.songKey(providerCandidate.song) === access.songKey(song)) {
            return providerCandidate.lyricsResult;
        }

        let fetched: ProviderLyricsResult | null | typeof TIMED_OUT;
        try {
            fetched = await withTimeout<ProviderLyricsResult | null | typeof TIMED_OUT>(
                access.fetch(song, {
                    chorusRanges: activeProviderChorusRanges.length > 0
                        ? activeProviderChorusRanges
                        : sharedChorusRanges,
                }),
                PROVIDER_LYRIC_TIMEOUT_MS,
                `${source} lyric fetch for ${song.id}`,
                TIMED_OUT,
            );
        } catch (error) {
            run.failed = true;
            throw error;
        }
        if (fetched === TIMED_OUT) {
            run.failed = true;
            return null;
        }
        run.answered = true;
        return fetched;
    };

    // Applies chorus behavior from the active provider result to whichever lyric source wins.
    const resolveMatchedLyrics = async (
        lyrics: LyricData,
        sourceResult: ProviderLyricsResult | null,
        source: LyricProviderSource,
        sourceSong: SongResult,
    ): Promise<LyricData> => {
        // A song whose platform has lines only (Spotify) has no chorus data to lend: the winner's
        // own text marks its chorus lines.
        const lender = providerCandidate && !getLyricSource(providerCandidate.providerId)?.linesOnly
            ? providerCandidate
            : undefined;
        const providerResult = lender
            ? { ...lender.lyricsResult, lyrics, isPureMusic: false }
            : { ...(sourceResult ?? { isPureMusic: false }), lyrics, isPureMusic: false };
        const resolved = await resolveProviderLyricsChorus(providerResult, {
            providerId: lender?.providerId ?? source,
            songId: lender?.song.id ?? sourceSong.id,
        });
        return resolved.result.lyrics ?? lyrics;
    };

    // A platform source's `lyrics` of `song` (`processed`'s) as the match.
    const platformMatch = async (
        source: LyricProviderSource,
        song: SongResult,
        processed: ProviderLyricsResult,
        lyrics: LyricData,
    ): Promise<AutoMatchBestLyricMatch> => ({
        lyrics: getLyricSourceAccess(source).marksChorusOnFetch
            ? lyrics
            : await resolveMatchedLyrics(lyrics, processed, source, song),
        source,
        id: song.id,
        qqMid: song.qqMid,
        kgHash: song.kgHash,
        song,
    });

    // The chorus ranges of the song AMLL DB kept a lyric under: the ranges lent in this run where they are that very song's
    // (lent by its platform, for its id), else its platform's for its id, else (none there, or not had) the lent ones.
    const amllDbPlatformChorus = async (platform: AmllDbPlatform, songId: number | string): Promise<ChorusRange[]> => {
        if (sharedChorusRanges.length > 0 && sharedChorusSource === amllDbPlatformSource(platform) && sharedChorusSongId === String(songId)) {
            return sharedChorusRanges;
        }
        const own = await getAmllDbPlatformChorusRanges(platform, songId, options.fallbackPriority);
        return own.length > 0 ? own : sharedChorusRanges;
    };

    const tryAmllDbCandidate = async (
        platform: 'ncm' | 'qq',
        song: any,
    ): Promise<AutoMatchBestLyricMatch | null> => {
        console.log(`[autoMatchBestLyric] Probing AMLLDB ${platform}/${song.id} for "${song.name || title}"`);
        // QQ 要依次试 mid 和数字 ID，每次请求各有超时，外层按 ID 个数放宽，否则第一次慢了第二个 ID 就轮不到
        const musicIds = getAmllDbMusicIds(platform, song);
        const lyrics = await withTimeout(
            fetchAmllDbLyrics(platform, musicIds),
            PROVIDER_LYRIC_TIMEOUT_MS * Math.max(1, musicIds.length),
            `AMLLDB lyric fetch for ${platform}/${song.id}`,
            null
        );
        if (!hasRenderableLyrics(lyrics)) {
            console.log(`[autoMatchBestLyric] AMLLDB ${platform}/${song.id} returned no TTML lyrics. Continuing with the next source.`);
            return null;
        }
        const chorusRanges = !hasChorusMarkers(lyrics)
            ? activeProviderChorusRanges.length > 0
                ? activeProviderChorusRanges
                : platform === 'ncm'
                    ? await amllDbPlatformChorus(platform, (song as SongResult).id)
                    : []
            : [];
        const decoratedLyrics = chorusRanges.length > 0
            ? applyChorusRangesByTime(lyrics, chorusRanges)
            : lyrics;

        console.log(`[autoMatchBestLyric] Found AMLLDB ${lyrics.isWordByWord ? 'word-by-word' : 'line-by-line'} lyric match from ${platform}!`);
        return {
            lyrics: decoratedLyrics,
            source: 'amll',
            id: song.id,
            song,
            matchedLyricsProviderPlatform: platform,
            ...(platform === 'qq' ? { qqMid: song.qqMid } : {}),
        };
    };

    // Asks one platform source for its candidate's lyrics. Answers what ends the pick (a
    // word-by-word match, the lines of the song picked in the metadata dialog when only that song
    // is wanted, or a pure-music verdict); any other lines are kept as the fallback.
    const tryPlatformSource = async (source: LyricProviderSource): Promise<AutoMatchBestLyricResult> => {
        const linesOnly = getLyricSource(source)?.linesOnly;
        // Lines-only lyrics can be the fallback, never the word-by-word match, so such a source
        // is not asked once another source has given lines.
        if (linesOnly && lineByLineFallback) return null;

        const song = await getBestCandidate(source);
        if (!song) return null;
        console.log(`[autoMatchBestLyric] Checking ${source} candidate: "${song.name}" by "${song.artists?.map(artist => artist.name).join(', ')}"`);
        const processed = await getProcessed(source, song);
        if (!processed) return null;

        const access = getLyricSourceAccess(source);
        if (!linesOnly) {
            if (processed.isPureMusic) {
                console.log(`[autoMatchBestLyric] ${source} candidate "${song.name}" is pure music. Skipping alternative lyric sources.`);
                return { isPureMusic: true, source, id: song.id };
            }
            if (access.sharesChorusRanges && processed.chorusRanges && processed.chorusRanges.length > 0) {
                sharedChorusRanges = processed.chorusRanges;
                sharedChorusSource = source;
                sharedChorusSongId = String(song.id);
            }
        }
        if (processed.isPureMusic || !hasRenderableLyrics(processed.lyrics)) return null;

        const match = await platformMatch(source, song, processed, processed.lyrics);
        const acceptsExactNonWordByWord = options.exactMatchOnly
            && isSelectedMetadataCandidate(source, song, options.metadataCandidate);
        // Asked alone, the source's lyrics are taken as they are: there is no other source to prefer words from.
        if (!linesOnly && (processed.lyrics.isWordByWord || acceptsExactNonWordByWord || options.onlySource === source)) {
            console.log(`[autoMatchBestLyric] Found accepted ${source} lyric match!`);
            return match;
        }
        lineByLineFallback ??= match;
        console.log(`[autoMatchBestLyric] Keeping ${source} line-by-line lyrics as fallback while checking for word-by-word lyrics.`);
        return null;
    };

    // AMLL DB's own search, for a song no platform candidate found lyrics in AMLL DB for; the entry taken is
    // selectAmllDbSearchCandidate's. With no artist to check an entry against, nothing is searched. Made once per
    // song (`run`).
    const findAmllDbSearchCandidate = async (): Promise<SongResult | null> => {
        if (!title.trim() || !artist.trim()) {
            console.log('[autoMatchBestLyric] Skipping AMLLDB search because the title or artist is empty.');
            return null;
        }
        if (run.amllDbSearched) {
            console.log('[autoMatchBestLyric] Skipping AMLLDB search because this song was already searched there once.');
            return null;
        }
        run.amllDbSearched = true;
        // A search that failed or did not answer in time leaves the run's answer unknown (AutoMatchOutcome).
        const songs = await withTimeout<SongResult[] | typeof TIMED_OUT>(
            searchAmllDbLyricCandidates(searchQuery, targetSong),
            PROVIDER_SEARCH_TIMEOUT_MS,
            'amll search',
            TIMED_OUT,
        ).catch((error: unknown): typeof TIMED_OUT => {
            console.warn('[autoMatchBestLyric] AMLLDB search failed:', error);
            return TIMED_OUT;
        });
        if (songs === TIMED_OUT) {
            run.failed = true;
            return null;
        }
        return selectAmllDbSearchCandidate(songs, targetSong);
    };

    // AMLL DB keeps lyrics under NetEase and QQ song IDs: the candidate picked in the metadata dialog is probed
    // first, then the NetEase candidate when there is one. Only when neither gives AMLL DB lyrics (there being
    // no such candidate, or AMLL DB having nothing under its id) is AMLL DB's own search asked.
    const tryAmllDb = async (): Promise<AutoMatchBestLyricResult> => {
        // AMLL DB's lyrics under one platform id, unless `fits` turns them down: line-by-line ones are kept as the
        // fallback, word-by-word ones end the step.
        const probe = async (
            platform: 'ncm' | 'qq',
            song: SongResult,
            fits: (lyrics: LyricData) => boolean = () => true,
        ): Promise<AutoMatchBestLyricMatch | null> => {
            const found = await tryAmllDbCandidate(platform, song);
            const result = found && fits(found.lyrics) ? found : null;
            if (found && !result) {
                console.log(`[autoMatchBestLyric] AMLLDB ${platform}/${song.id} lyrics end at a time that does not fit the song's duration; taken for another cut.`);
            }
            if (result && !result.lyrics.isWordByWord) lineByLineFallback ??= result;
            return result;
        };
        let platformCandidateHasLyrics = false;

        if (options.metadataCandidate?.source === 'qq') {
            const qqCandidate = await getBestCandidate('qq');
            if (qqCandidate && isSelectedMetadataCandidate('qq', qqCandidate, options.metadataCandidate)) {
                const result = await probe('qq', qqCandidate);
                if (result?.lyrics.isWordByWord) return result;
                platformCandidateHasLyrics ||= result !== null;
            }
        }

        // Its search failing leaves no candidate to probe, AMLL DB's own search being asked instead.
        const neteaseCandidate = await getBestCandidate('netease').catch((error: unknown) => {
            console.warn('[autoMatchBestLyric] The search for the AMLLDB probe\'s candidate failed:', error);
            return null;
        });
        if (neteaseCandidate) {
            const result = await probe('ncm', neteaseCandidate);
            if (result?.lyrics.isWordByWord) return result;
            platformCandidateHasLyrics ||= result !== null;
        }

        if (platformCandidateHasLyrics) {
            console.log('[autoMatchBestLyric] AMLLDB has only line-by-line lyrics under the platform candidate; not searching AMLLDB.');
            return null;
        }

        const searched = await findAmllDbSearchCandidate();
        const platform = searched?.amllDbPlatform;
        if (!searched || !platform) return null;
        const result = await probe(platform, searched, lyrics => fitsSongDuration(lyrics, normalizedDurationMs));
        return result?.lyrics.isWordByWord ? result : null;
    };

    // AMLL DB is the one source that is not a platform: it has no songs of its own to search,
    // and a step of its own here. Another source that is not a platform has none yet and is
    // passed over.
    const trySource = async (source: LyricProviderSource): Promise<AutoMatchBestLyricResult> => {
        try {
            return getLyricSource(source)?.platform
                ? await tryPlatformSource(source)
                : source === 'amll' ? await tryAmllDb() : null;
        } catch (error) {
            // One source failing (an upstream refusal, a network error) is passed over: the pick goes on with the others.
            console.warn(`[autoMatchBestLyric] ${source} search/fetch failed:`, error);
            return null;
        }
    };

    // A provider whose own word timing is kept (Apple) ends the pick on that timing: another
    // source may have words too, but not this song's own timing. Only the preferred source is
    // asked first, and its word-level match wins: the listener chose it, for its translations,
    // say (issue #1127). The rule lives here so every caller - playback, prefetch, a match
    // window - obeys it without repeating it.
    const ownLyrics = providerCandidate?.lyricsResult.lyrics;
    if (providerCandidate && ownLyrics && !providerCandidate.lyricsResult.isPureMusic && keepsOwnWordTiming({
        ownSource: providerCandidate.providerId,
        prefersOwn: getOnlineMusicProvider(providerCandidate.providerId)?.lyrics?.prefersOwnWordByWord === true,
        lyrics: ownLyrics,
        keepOwn: options.keepOwnWordTiming !== false,
    })) {
        // The first source in the order that is on offer (one that is missing is passed over).
        const first = searchOrder.find(source => source === providerCandidate.providerId || isLyricMatchSourceOffered(source));
        if (first && first !== providerCandidate.providerId && !getLyricSource(first)?.linesOnly) {
            const preferred = await trySource(first);
            // Its lines, or a pure-music verdict, do not outweigh the words the song has.
            if (preferred && !preferred.isPureMusic && preferred.lyrics.isWordByWord) {
                console.log(`[autoMatchBestLyric] Preferred source ${first} has word-level lyrics; taking them over ${providerCandidate.providerId}'s own timing`);
                return preferred;
            }
        }
        console.log(`[autoMatchBestLyric] ${providerCandidate.providerId} keeps its own word timing`);
        return {
            lyrics: ownLyrics,
            source: providerCandidate.providerId,
            id: providerCandidate.song.id,
            song: providerCandidate.song,
            ...(providerCandidate.song.qqMid ? { qqMid: providerCandidate.song.qqMid } : {}),
            ...(providerCandidate.song.kgHash ? { kgHash: providerCandidate.song.kgHash } : {}),
        };
    }

    for (const source of searchOrder) {
        const settled = await trySource(source);
        if (settled) return settled;
    }

    if (lineByLineFallback) {
        console.log(`[autoMatchBestLyric] No word-by-word lyric match found; using ${lineByLineFallback.source} line-by-line fallback.`);
        return lineByLineFallback;
    }

    // The last resort, for a cover with no lyrics of its own (maintainer's call): an original's lyrics, its title the
    // cover's without the mark, of the same length. A candidate its source calls pure music gives no verdict here:
    // the original may be a backing track the title did not say.
    if (!songHasLyrics) {
        for (const source of searchOrder) {
            const song = coverTimingCandidates.get(source);
            if (!song) continue;
            try {
                const processed = await getProcessed(source, song);
                if (!processed || processed.isPureMusic || !hasRenderableLyrics(processed.lyrics)) continue;
                console.log(`[autoMatchBestLyric] Taking ${source} "${song.name}" on the cover's timing alone`);
                return { ...await platformMatch(source, song, processed, processed.lyrics), coverTimingOnly: true };
            } catch (error) {
                console.warn(`[autoMatchBestLyric] ${source} lyric fetch for the cover's timing failed:`, error);
            }
        }
    }

    console.log(`[autoMatchBestLyric] No reliable lyric match found across any source.`);
    return null;
}

/**
 * Whether a song already has its answer from its own lyrics (`AutoMatchBestLyricOptions.songHasLyrics`): lyrics to
 * show, or its platform's pure-music verdict.
 */
export const hasOwnLyricAnswer = (lyrics: LyricData | null | undefined, isPureMusic?: boolean): boolean =>
    hasRenderableLyrics(lyrics ?? null) || isPureMusic === true;

const isLastResort = (result: AutoMatchBestLyricResult): boolean =>
    result !== null && !result.isPureMusic && result.coverTimingOnly === true;

const INSTRUMENTAL_MARKER = /instrumental|\binst\b|off\s*vocal|karaoke|伴奏|カラオケ|インスト/iu;

// A song's provider may name the artist differently from the lyric sources, which then find
// nothing; `options.alternateArtist` gives the search one more go under the other name.
export async function autoMatchBestLyric(
    title: string,
    artist: string,
    durationMs: number,
    options: AutoMatchBestLyricOptions = {}
): Promise<AutoMatchBestLyricResult> {
    // The sources left out of this run, and why, said once (crossSource.ts); the steps below pass them over.
    const { skipped } = participants('lyrics', { report: true });
    // Left out only for a while: what they would have answered is not known (AutoMatchOutcome).
    const outForNow = !sourcesSettledNow() || skipped.some(skip => skip.reason === 'fallback-paused');
    const run: AutoMatchRun = { amllDbSearched: false, answered: false, failed: false };
    const result = await matchUnderNames(title, artist, durationMs, options, run);
    options.onOutcome?.(result !== null ? 'found' : run.answered && !run.failed && !outForNow ? 'none' : 'unreached');
    return result;
}

// autoMatchBestLyric's rounds: the given title and artist, then the song's alias, then the other artist name.
async function matchUnderNames(
    title: string,
    artist: string,
    durationMs: number,
    options: AutoMatchBestLyricOptions,
    run: AutoMatchRun,
): Promise<AutoMatchBestLyricResult> {
    // Only this first round, under the given title and artist, searches a source again without the album.
    const match = await matchUnderArtist(title, artist, durationMs, options, run, options.retryWithoutAlbum === true);
    // The song's own word timing is not final while the source asked first may still list the
    // song under its original name (a title in Latin letters, say).
    const ownWordsAfterAsking = match !== null && !match.isPureMusic
        && match.source === options.providerCandidate?.providerId
        && getOnlineMusicProvider(match.source)?.lyrics?.prefersOwnWordByWord === true
        && asksBeforeOwnWordTiming(match.source, options.preferredSource);
    // A match on a cover's timing alone is the last resort: another name is still asked first, and it is kept only
    // while none gives anything else.
    let best = match;
    if (match && (match.isPureMusic || match.lyrics.isWordByWord) && !ownWordsAfterAsking && !isLastResort(match)) return match;
    // The alias comes from the song's own provider, not the active Omni one: the caller asks it,
    // since a platform that is not a lyric source has no providerCandidate here.
    if (options.searchAlias) {
        const alias = await withTimeout(options.searchAlias().catch(() => null), 10000, 'Song alias', null);
        // An original name leaves the bracketed part out, and that may be what said the song is the
        // backing track: the match score keeps such markers apart, the alias would lose them.
        const dropsInstrumental = alias !== null && INSTRUMENTAL_MARKER.test(title) && !INSTRUMENTAL_MARKER.test(alias.title);
        if (alias && alias.title !== title && !dropsInstrumental) {
            console.log(`[autoMatchBestLyric] Searching again as "${alias.title}" by "${alias.artist}"`);
            const result = await matchUnderArtist(alias.title, alias.artist, durationMs, { ...options, album: alias.album || options.album }, run);
            if (isLastResort(result)) {
                best ??= result;
            } else if (result && (!best || isLastResort(best) || (!result.isPureMusic && result.lyrics.isWordByWord))) {
                return result;
            }
        }
    }
    if ((best && !isLastResort(best)) || !options.alternateArtist) return best;
    const alternate = await withTimeout(
        options.alternateArtist().catch(() => null),
        PROVIDER_SEARCH_TIMEOUT_MS,
        'Alternate artist name',
        null
    );
    if (!alternate || alternate === artist) return best;
    console.log(`[autoMatchBestLyric] Searching again with the artist as "${alternate}"`);
    // Only the artist changes here: the title is scored as it is, and a katakana title ("レモン") does not match its
    // Latin spelling ("Lemon"). A title under another name is the alias search's, above.
    const alternateMatch = await matchUnderArtist(title, alternate, durationMs, options, run);
    return alternateMatch && !isLastResort(alternateMatch) ? alternateMatch : best ?? alternateMatch;
}
