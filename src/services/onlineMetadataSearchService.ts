import type { LocalSong, LyricProviderSource, SongResult } from '../types';
import type { LocalSongMetadataSource } from '../types/localLibrary';
import { getProviderSongMetadata } from './onlineMusic/songMetadata';
import { getLyricSourceAccess } from '../utils/lyrics/lyricMatchSources';
import type { LyricSourceFallbackPriority } from '../utils/lyrics/lyricSources';
import { participants } from './onlineMusic/crossSource';
import { AUTO_MATCH_MIN_SCORE, calculateMatchScoreDetails, type MatchAliases } from '../utils/lyrics/matchScore';
import { getMatchArtistAliases, isNearAliasCandidate } from '../utils/lyrics/matchAliases';
import { buildLyricSearchQuery } from '../utils/lyrics/searchQuery';
import { metadataIdentityOf } from '../utils/lyrics/metadataIdentity';
import { getLocalSongAutoMatchSettings } from '../stores/useLocalLibrarySettingsStore';
import { isAnyLocalSongFieldSwitchOn } from '../utils/localSongFieldPlan';
import type { LocalSongShownMetadata } from './localSongShownMetadata';
import {
    getMatchResultAlbumId,
    getMatchResultAlbumName,
    getMatchResultArtistEntities,
    getMatchResultCoverUrl,
} from '../utils/lyrics/matchResult';

// src/services/onlineMetadataSearchService.ts
// Searches song metadata without invoking any lyric provider or lyric download path.

export type OnlineMetadataSource = LocalSongMetadataSource;

export interface OnlineMetadataSearchTarget {
    title: string;
    artist: string;
    album?: string;
    durationMs: number;
}

export interface OnlineMetadataCandidate {
    source: OnlineMetadataSource;
    songId: number | string;
    title: string;
    artists: Array<{ id?: number | string; name: string }>;
    album?: { id?: number | string; name: string };
    coverUrl?: string;
    durationMs: number;
    score: number;
    titleMatched: boolean;
    artistMatched: boolean;
    /** Null when the file names no album or the candidate has none. */
    albumMatched: boolean | null;
    durationMatched: boolean | null;
    raw: SongResult;
}

const stripAudioExtension = (fileName: string) => fileName.replace(/\.(mp3|flac|m4a|wav|ogg|opus|aac)$/i, '');

/**
 * What a match dialog searches for and scores against: the song as it is shown. `shown` is what its assignment says
 * (localSongShownMetadata.ts); without it the file's artists and album stand in, never the stored online match.
 */
export const buildLocalSongMetadataSearchTarget = (
    song: LocalSong,
    shown?: Pick<LocalSongShownMetadata, 'artists' | 'album'>,
): OnlineMetadataSearchTarget => ({
    title: song.title || stripAudioExtension(song.fileName),
    artist: (shown?.artists ?? song.importedMetadata.artistNames).join(', '),
    album: shown?.album ?? song.importedMetadata.albumName ?? '',
    durationMs: song.duration || 0,
});

export const buildLocalSongMetadataSearchQuery = (
    song: LocalSong,
    shown?: Pick<LocalSongShownMetadata, 'artists' | 'album'>,
): string => {
    const target = buildLocalSongMetadataSearchTarget(song, shown);
    return buildLyricSearchQuery(target.title, target.artist, target.album);
};

export const normalizeOnlineMetadataCandidate = (
    source: OnlineMetadataSource,
    result: SongResult,
    target: OnlineMetadataSearchTarget,
    aliases?: MatchAliases,
): OnlineMetadataCandidate => {
    const details = calculateMatchScoreDetails(target, result, 'metadata', aliases);
    const albumName = getMatchResultAlbumName(result).trim();
    const albumId = getMatchResultAlbumId(result);
    return {
        source,
        songId: metadataIdentityOf(source, result),
        title: result.name || '',
        artists: getMatchResultArtistEntities(result),
        album: albumName ? { id: albumId, name: albumName } : undefined,
        coverUrl: getMatchResultCoverUrl(result, source) || undefined,
        durationMs: getProviderSongMetadata(result, source).durationMs,
        score: details.score,
        titleMatched: details.titleMatched,
        artistMatched: details.artistMatched,
        albumMatched: details.albumMatched,
        durationMatched: details.durationMatched,
        raw: result,
    };
};

export const normalizeLyricMatchMetadataCandidate = (
    lyricSource: LyricProviderSource,
    result: SongResult,
    target: OnlineMetadataSearchTarget,
): OnlineMetadataCandidate => {
    const source: OnlineMetadataSource = lyricSource === 'amll'
        ? result.amllDbPlatform === 'qq' ? 'qq' : 'netease'
        : lyricSource;
    return normalizeOnlineMetadataCandidate(source, result, target);
};

const throwIfAborted = (signal?: AbortSignal) => {
    if (!signal?.aborted) return;
    const error = new Error('Metadata matching was cancelled');
    error.name = 'AbortError';
    throw error;
};

// Stops waiting immediately when a provider client cannot receive AbortSignal directly.
const waitForProvider = async <T>(request: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal) return await request;
    throwIfAborted(signal);
    return await new Promise<T>((resolve, reject) => {
        const abort = () => {
            const error = new Error('Metadata matching was cancelled');
            error.name = 'AbortError';
            reject(error);
        };
        signal.addEventListener('abort', abort, { once: true });
        request.then(
            value => {
                signal.removeEventListener('abort', abort);
                resolve(value);
            },
            error => {
                signal.removeEventListener('abort', abort);
                reject(error);
            },
        );
    });
};

export async function searchOnlineMetadata(
    source: OnlineMetadataSource,
    query: string,
    target: OnlineMetadataSearchTarget,
    options: {
        limit?: number;
        signal?: AbortSignal;
        priority?: LyricSourceFallbackPriority;
        /**
         * True: no aliases are asked when a candidate taken as written (acceptsAutomaticMetadataCandidate) cannot be
         * beaten: it scores 100, or its artists are the song's as written. Otherwise a candidate by the artist under
         * another name may score higher than one taken as written (a duet with the artist, as against the original).
         * The automatic fill passes it, so a library filled in the background does not ask once more for nearly every
         * song; the match window does not, and ranks every candidate.
         */
        aliasesOnlyWhenNoneTaken?: boolean;
    } = {},
): Promise<OnlineMetadataCandidate[]> {
    const safeQuery = query.trim();
    if (!safeQuery) return [];
    throwIfAborted(options.signal);
    const limit = options.limit ?? 10;
    const access = getLyricSourceAccess(source, 'metadata', options.priority);
    const results = await waitForProvider(access.search(safeQuery, limit, target), options.signal);
    throwIfAborted(options.signal);
    const candidates = results.map(result => normalizeOnlineMetadataCandidate(source, result, target));
    // Candidates whose title and length match while the artist does not are scored again with the other names the
    // source lists for their artists (matchAliases.ts): for the automatic match and the match window alike.
    const takenBeyondAliases = Boolean(options.aliasesOnlyWhenNoneTaken) && candidates.some(candidate => (
        acceptsAutomaticMetadataCandidate(target, candidate)
        && (candidate.score >= 100 || calculateMatchScoreDetails(target, candidate.raw, 'metadata').artistSimilarity === 1)
    ));
    const near = target.artist.trim() && !takenBeyondAliases ? candidates.filter(isNearAliasCandidate).map(candidate => candidate.raw) : [];
    const aliases = near.length > 0
        ? await getMatchArtistAliases(source, access, near, { signal: options.signal })
        : undefined;
    throwIfAborted(options.signal);
    return (aliases ? results.map(result => normalizeOnlineMetadataCandidate(source, result, target, aliases)) : candidates)
        .sort((left, right) => right.score - left.score)
        .slice(0, limit);
}

/**
 * Whether an automatic metadata match may take this candidate. Stricter than the lyric match: the title has to match;
 * when the file names an artist, the artist has to match too (a similar album does not stand in for it); the lengths
 * may differ by three seconds at most when both are known; a file with neither artist nor album needs the length to
 * match as well; and the score has to reach the automatic minimum.
 */
export const acceptsAutomaticMetadataCandidate = (
    target: OnlineMetadataSearchTarget,
    candidate: Pick<OnlineMetadataCandidate, 'score' | 'titleMatched' | 'artistMatched' | 'durationMatched'>,
): boolean => {
    const hasArtist = Boolean(target.artist.trim());
    const hasAlbum = Boolean(target.album?.trim());
    if (!candidate.titleMatched) return false;
    if (hasArtist && !candidate.artistMatched) return false;
    if (candidate.durationMatched === false) return false;
    if (!hasArtist && !hasAlbum && candidate.durationMatched !== true) return false;
    return candidate.score >= AUTO_MATCH_MIN_SCORE;
};

/**
 * Whether the strict acceptance turned this candidate down for its artist alone, so that the folder batch may offer it
 * for the user to confirm: the file names an artist the candidate's is not, while the title, both lengths (known) and
 * the album the file names all match. Such a song is often credited to a label or a circle in its tags and to the
 * composer by the source. Never taken without the user: the same title, length and soundtrack album by another artist
 * may also be another song (#1395).
 */
export const isNearAutomaticMetadataCandidate = (
    target: OnlineMetadataSearchTarget,
    candidate: Pick<OnlineMetadataCandidate, 'titleMatched' | 'artistMatched' | 'albumMatched' | 'durationMatched'>,
): boolean => (
    Boolean(target.artist.trim())
    && !candidate.artistMatched
    && candidate.titleMatched
    && candidate.durationMatched === true
    && candidate.albumMatched === true
);

/** Whether any of the switches that let an online match fill a local song's metadata is on. */
export const isLocalMetadataAutoMatchEnabled = (): boolean => {
    return isAnyLocalSongFieldSwitchOn(getLocalSongAutoMatchSettings());
};

// Asks the sources that can match a local song (crossSource.ts) in their order and takes the best candidate of the
// first source that has one acceptsAutomaticMetadataCandidate takes. A source whose search with the album answers with
// none taken (no results included) is searched once more without the album before the next source is asked: a long
// soundtrack title in the query can make a source find nothing. The candidates are still scored against the
// album. A search that fails is not made again. A source that is not there is passed over, logged once. A source that
// fails (either search) hands on to the next, except the last, whose failure is the answer; none there at all, or every
// search answering with none taken, is no match. With every metadata switch off nothing is asked at all: that is the
// one place an automatic metadata search starts, so the switches cannot be forgotten by a caller.
// With no candidate taken, `onNear` is handed the best one only its artist kept out (isNearAutomaticMetadataCandidate)
// of the first source that has one, from the searches already made: no search is made for it.
export async function findAutomaticOnlineMetadataCandidate(
    song: LocalSong,
    signal?: AbortSignal,
    target: OnlineMetadataSearchTarget = buildLocalSongMetadataSearchTarget(song),
    options: { onNear?: (candidate: OnlineMetadataCandidate) => void } = {},
): Promise<OnlineMetadataCandidate | null> {
    if (!isLocalMetadataAutoMatchEnabled()) return null;
    const query = buildLyricSearchQuery(target.title, target.artist, target.album);
    const albumless = buildLyricSearchQuery(target.title, target.artist);
    const queryWithoutAlbum = albumless !== query ? albumless : null;
    const sources = participants('metadata', { report: true }).ready as OnlineMetadataSource[];
    // The sources searched again without the album, said in one line once the song's search has ended: a library
    // filled in the background would otherwise write a line per source for nearly every soundtrack song.
    const searchedAgain: OnlineMetadataSource[] = [];
    let near: OnlineMetadataCandidate | undefined;
    try {
        for (const [index, source] of sources.entries()) {
            const last = index === sources.length - 1;
            try {
                // At the background priority, the songs about to play too (they only come up earlier in the fill's own
                // queue). Where a source is answered by the anonymous fallback, its gate (lyricFallback/gate.ts) starts
                // such a call after playback's, and times it from its start; a foreground or prefetch call is timed from
                // when it is made, its wait included, so behind a fill that keeps the gate busy it would time out and
                // count as a failure.
                const takenFor = async (words: string) => {
                    const candidates = await searchOnlineMetadata(source, words, target, {
                        limit: 10, signal, priority: 'background', aliasesOnlyWhenNoneTaken: true,
                    });
                    const taken = candidates.find(candidate => acceptsAutomaticMetadataCandidate(target, candidate));
                    if (!taken) near ??= candidates.find(candidate => isNearAutomaticMetadataCandidate(target, candidate));
                    return taken;
                };
                let accepted = await takenFor(query);
                if (!accepted && queryWithoutAlbum) {
                    searchedAgain.push(source);
                    accepted = await takenFor(queryWithoutAlbum);
                }
                if (accepted) return accepted;
            } catch (error) {
                if (last || (error as Error).name === 'AbortError') throw error;
                console.warn(`[LocalMusic] ${source} metadata search failed, falling back to ${sources[index + 1]}:`, error);
            }
        }
        if (near) options.onNear?.(near);
        return null;
    } finally {
        if (searchedAgain.length > 0) {
            console.log(`[LocalMusic] Metadata searched again without the album as "${queryWithoutAlbum}": ${searchedAgain.join(', ')}`);
        }
    }
}
