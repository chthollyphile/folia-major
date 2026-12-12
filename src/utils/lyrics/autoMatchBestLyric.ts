import { LyricData, LyricProviderSource, SongResult } from '../../types';
import { getOnlineMusicProvider } from '../../services/onlineMusic/providerRegistry';
import type { ProviderLyricSearchAlias, ProviderLyricsResult } from '../../types/onlineMusic';
import { fetchAmllDbLyrics, getAmllDbMusicIds } from './providers/amllDbProvider';
import { applyChorusRangesByTime } from './chorusEffects';
import type { ChorusRange } from './chorusEffects';
import { normalizeLyricMatchDurationMs } from './duration';
import { calculateMatchScoreDetails, isSameTitleVersion } from './matchScore';
import { buildLyricSearchQuery } from './searchQuery';
import { buildLyricSourceOrder } from './sourcePriority';
import { resolveProviderLyricsChorus } from './chorusResolver';
import { hasRenderableLyrics } from './validity';
import {
    getAmllDbPlatformChorusRanges,
    getLyricSourceAccess,
    isLyricMatchSourceOffered,
    searchAmllDbLyricCandidates,
} from './lyricMatchSources';
import { participants } from '../../services/onlineMusic/crossSource';
import { getLyricSource, getPlatformLyricSource } from './lyricSources';
import type { PlatformLyricSource } from './lyricSources';
import type { LocalSongMetadataLyricCandidate } from './localSongMatchContext';
import { asksBeforeOwnWordTiming, keepsOwnWordTiming } from './ownWordTiming';

// src/utils/lyrics/autoMatchBestLyric.ts
// Utility module for preferring word-by-word lyrics while retaining a usable line-by-line fallback.

const PROVIDER_SEARCH_TIMEOUT_MS = 3500;
const PROVIDER_LYRIC_TIMEOUT_MS = 5000;
const AUTO_MATCH_SEARCH_LIMIT = 10;
const AUTO_MATCH_MIN_SCORE = 75;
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
    providerCandidate?: AutoMatchProviderCandidate;
    /**
     * The listener's setting to keep a platform's own word timing (`prefersOwnWordByWord`) over
     * every source but the preferred one; on when left out. Off, those lyrics are matched like
     * any other source's.
     */
    keepOwnWordTiming?: boolean;
    /**
     * The caller writes the song's details (a local song's cover and album). An AMLL DB match its own search found
     * gives none, so its `platformSong` is then looked for among the platforms not asked yet as well: searched
     * only, in the source order, their lyrics not fetched. Left out, only the platforms already asked count.
     */
    findPlatformSong?: boolean;
    /** Another name the artist may be listed under; asked for only when the given one finds nothing. */
    alternateArtist?: () => Promise<string | null>;
    /**
     * Another title and artist the song's own provider lists the same song under (its original
     * name, say); asked for only when the given ones find no word-level lyric.
     */
    searchAlias?: () => Promise<ProviderLyricSearchAlias | null>;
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
    /**
     * On a match AMLL DB's own search found (its song an AMLL DB entry, `amllDbPlatform` set, which gives no song
     * details): the platform song this run found reliable for the same title and artist, first in the source order,
     * whose details (cover, album) a caller may write instead. None when no platform found one.
     */
    platformSong?: { source: PlatformLyricSource; song: SongResult };
    isPureMusic?: false;
};

export type AutoMatchBestLyricPureMusic = {
    isPureMusic: true;
    source?: LyricProviderSource;
    id?: number | string;
};

export type AutoMatchBestLyricResult = AutoMatchBestLyricMatch | AutoMatchBestLyricPureMusic | null;

// Whether `song` is the song picked for `source` in the metadata dialog.
const isSelectedMetadataCandidate = (
    source: LyricProviderSource,
    song: SongResult,
    candidate?: AutoMatchBestLyricOptions['metadataCandidate'],
): boolean => {
    if (!candidate || candidate.source !== source) return false;
    const { songKey } = getLyricSourceAccess(source);
    return songKey(song) === songKey({ id: candidate.songId });
};

function selectBestCandidate(
    source: LyricProviderSource,
    songs: SongResult[],
    target: { title: string; artist: string; durationMs: number; album?: string }
): SongResult | null {
    const isReliableCandidate = (details: ReturnType<typeof calculateMatchScoreDetails>) =>
        details.titleMatched && (details.artistMatched || details.albumMatched === true);

    const scored = songs
        .slice(0, AUTO_MATCH_SEARCH_LIMIT)
        .map(song => ({
            song,
            details: calculateMatchScoreDetails(target, song)
        }))
        .sort((a, b) => b.details.score - a.details.score);

    if (SHOULD_LOG_MATCH_DETAILS) {
        for (const item of scored) {
            console.log(
                `[autoMatchBestLyric] ${source} candidate "${item.song.name}" score=${item.details.score} ` +
                `(title=${item.details.titleMatched ? 'hit' : 'miss'}, artist=${item.details.artistMatched ? 'hit' : 'miss'}, ` +
                `album=${item.details.albumMatched === null ? 'n/a' : (item.details.albumMatched ? 'hit' : 'miss')}, ` +
                `duration=${item.details.durationMatched === null ? 'n/a' : (item.details.durationMatched ? 'hit' : 'miss')})`
            );
        }
    }

    const best = scored.find(item => isReliableCandidate(item.details)) ?? scored[0];
    if (!best) {
        return null;
    }

    console.log(`[autoMatchBestLyric] Best ${source} candidate: "${best.song.name}" score=${best.details.score}`);
    if (!isReliableCandidate(best.details)) {
        console.log(`[autoMatchBestLyric] Skipping ${source} candidate because title and identity fields did not match`);
        return null;
    }
    if (best.details.score < AUTO_MATCH_MIN_SCORE) {
        console.log(`[autoMatchBestLyric] Skipping ${source} candidate because score ${best.details.score} is below ${AUTO_MATCH_MIN_SCORE}`);
        return null;
    }

    return best.song;
}

// AMLL DB's own search gives entries with no duration, whose artists are one act's names in several languages.
// One is taken when its title matches naming the same cut (isSameTitleVersion: a TV size has its own timing, and
// with no duration nothing else tells the two apart) and one of its artist names matches; the album, often another
// release of the song there, only ranks the entries that pass.
function selectAmllDbSearchCandidate(
    songs: SongResult[],
    target: { title: string; artist: string; durationMs: number; album?: string }
): SongResult | null {
    const passing = songs
        .slice(0, AUTO_MATCH_SEARCH_LIMIT)
        .flatMap((song) => {
            if (!isSameTitleVersion(target.title, song.name)) return [];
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
}

/**
 * Searches and matches the best lyric across the lyric sources of lyricSources.ts.
 * Source priority follows the configured preference, while word-by-word lyrics outrank line-by-line lyrics.
 * A match is considered perfect if duration difference is <= 3s and title is matched.
 * Returns the parsed lyrics and matching details, or null if no reliable match is found.
 */
async function matchUnderArtist(
    title: string,
    artist: string,
    durationMs: number,
    options: AutoMatchBestLyricOptions,
    run: AutoMatchRun,
): Promise<AutoMatchBestLyricResult> {
    const searchQuery = buildLyricSearchQuery(title, artist, options.album);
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
    // The chorus ranges a source that shares them (NetEase) gave in this run.
    let sharedChorusRanges: ChorusRange[] = [];
    const bestCandidates = new Map<LyricProviderSource, SongResult | null>();
    // Written by the steps below; the cast keeps the type wide for the reads after them.
    let lineByLineFallback = null as AutoMatchBestLyricMatch | null;

    // A preferred source that is not on offer (Spotify with no account signed in) counts as none
    // chosen; the song's own platform is always on offer, its lyrics being in hand.
    const preferredSource = options.preferredSource
        && (options.preferredSource === providerCandidate?.providerId || isLyricMatchSourceOffered(options.preferredSource))
        ? options.preferredSource
        : undefined;
    const searchOrder = options.exactMatchOnly && options.metadataCandidate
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
            throw error;
        }
    };

    const findBestCandidate = async (source: LyricProviderSource): Promise<SongResult | null> => {
        if (providerCandidate?.providerId === source) return providerCandidate.song;
        if (!isLyricMatchSourceOffered(source)) return null;
        const access = getLyricSourceAccess(source);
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

        const songs = (await withTimeout(
            access.search(searchQuery, AUTO_MATCH_SEARCH_LIMIT, targetSong),
            PROVIDER_SEARCH_TIMEOUT_MS,
            `${source} search`,
            []
        )) ?? [];
        if (picked) {
            const exactCandidate = songs.find(song => isSelectedMetadataCandidate(source, song, picked));
            if (exactCandidate || options.exactMatchOnly) {
                return exactCandidate ?? null;
            }
        }
        return selectBestCandidate(source, songs, targetSong);
    };

    // The source's lyrics for `song`: those already in hand when it is the active song, else fetched.
    const getProcessed = async (source: LyricProviderSource, song: SongResult): Promise<ProviderLyricsResult | null> => {
        const access = getLyricSourceAccess(source);
        if (providerCandidate?.providerId === source && access.songKey(providerCandidate.song) === access.songKey(song)) {
            return providerCandidate.lyricsResult;
        }

        return await withTimeout(
            access.fetch(song, {
                chorusRanges: activeProviderChorusRanges.length > 0
                    ? activeProviderChorusRanges
                    : sharedChorusRanges,
            }),
            PROVIDER_LYRIC_TIMEOUT_MS,
            `${source} lyric fetch for ${song.id}`,
            null,
        );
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
                    ? (sharedChorusRanges.length > 0
                        ? sharedChorusRanges
                        : await getAmllDbPlatformChorusRanges(platform, (song as SongResult).id))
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
            }
        }
        if (!hasRenderableLyrics(processed.lyrics)) return null;

        const match: AutoMatchBestLyricMatch = {
            lyrics: access.marksChorusOnFetch
                ? processed.lyrics
                : await resolveMatchedLyrics(processed.lyrics, processed, source, song),
            source,
            id: song.id,
            qqMid: song.qqMid,
            kgHash: song.kgHash,
            song,
        };
        const acceptsExactNonWordByWord = options.exactMatchOnly
            && isSelectedMetadataCandidate(source, song, options.metadataCandidate);
        if (!linesOnly && (processed.lyrics.isWordByWord || acceptsExactNonWordByWord)) {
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
        const songs = await withTimeout(
            searchAmllDbLyricCandidates(searchQuery, targetSong),
            PROVIDER_SEARCH_TIMEOUT_MS,
            'amll search',
            [],
        );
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

    // The first platform song found for the title and artist, in the source order. With `search`, a platform not
    // asked yet is searched for one (getBestCandidate: a source not on offer sends nothing), up to the first found,
    // the whole lookup within one search's timeout; else only the platforms already asked count.
    const findPlatformSong = async (search: boolean): Promise<AutoMatchBestLyricMatch['platformSong']> => {
        const lookup = async () => {
            for (const source of searchOrder) {
                const platform = getPlatformLyricSource(source);
                if (!platform) continue;
                let song: SongResult | null | undefined;
                try {
                    song = search ? await getBestCandidate(source) : bestCandidates.get(source);
                } catch (error) {
                    // One platform failing is passed over, as in the pick itself (trySource).
                    console.warn(`[autoMatchBestLyric] ${source} search for a platform song failed:`, error);
                    continue;
                }
                if (song) return { source: platform.id, song };
            }
            return undefined;
        };
        return search
            ? await withTimeout(lookup(), PROVIDER_SEARCH_TIMEOUT_MS, 'Platform song lookup', undefined)
            : await lookup();
    };

    // A match AMLL DB's own search found carries a platform song for the same song (platformSong).
    const withPlatformSong = async <T extends AutoMatchBestLyricResult>(result: T): Promise<T> => {
        if (!result || result.isPureMusic || result.source !== 'amll' || !result.song.amllDbPlatform) return result;
        const platformSong = await findPlatformSong(false) ?? (options.findPlatformSong ? await findPlatformSong(true) : undefined);
        return platformSong ? { ...result, platformSong } : result;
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
    if (providerCandidate && ownLyrics && keepsOwnWordTiming({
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
                return await withPlatformSong(preferred);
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
        if (settled) return await withPlatformSong(settled);
    }

    if (lineByLineFallback) {
        console.log(`[autoMatchBestLyric] No word-by-word lyric match found; using ${lineByLineFallback.source} line-by-line fallback.`);
        return await withPlatformSong(lineByLineFallback);
    }

    console.log(`[autoMatchBestLyric] No reliable lyric match found across any source.`);
    return null;
}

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
    participants('lyrics', { report: true });
    const run: AutoMatchRun = { amllDbSearched: false };
    const match = await matchUnderArtist(title, artist, durationMs, options, run);
    // The song's own word timing is not final while the source asked first may still list the
    // song under its original name (a title in Latin letters, say).
    const ownWordsAfterAsking = match !== null && !match.isPureMusic
        && match.source === options.providerCandidate?.providerId
        && getOnlineMusicProvider(match.source)?.lyrics?.prefersOwnWordByWord === true
        && asksBeforeOwnWordTiming(match.source, options.preferredSource);
    if (match && (match.isPureMusic || match.lyrics.isWordByWord) && !ownWordsAfterAsking) return match;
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
            if (result && (!match || (!result.isPureMusic && result.lyrics.isWordByWord))) return result;
        }
    }
    if (match || !options.alternateArtist) return match;
    const alternate = await withTimeout(
        options.alternateArtist().catch(() => null),
        PROVIDER_SEARCH_TIMEOUT_MS,
        'Alternate artist name',
        null
    );
    if (!alternate || alternate === artist) return null;
    console.log(`[autoMatchBestLyric] Searching again with the artist as "${alternate}"`);
    return matchUnderArtist(title, alternate, durationMs, options, run);
}
