import { SongResult } from '../../types';
import { normalizeLyricMatchDurationMs } from './duration';
import { createProviderSongMetadata } from '../songMetadata';

import * as wanakana from 'wanakana';
import * as OpenCC from 'opencc-js/t2cn';

// src/utils/lyrics/matchScore.ts

const t2sConverter = OpenCC.Converter({ from: 't', to: 'cn' });

const SCORE_WEIGHTS = {
    title: 45,
    artist: 25,
    album: 30
} as const;
const AUTO_MATCH_COMPONENT_MISS_SCORE_CAP = 74;
/** The lowest score an automatic match takes, lyric (autoMatchBestLyric.ts) or metadata (onlineMetadataSearchService.ts). */
export const AUTO_MATCH_MIN_SCORE = 75;

export type MatchScoreDetails = {
    score: number;
    titleScore: number;
    artistScore: number;
    albumScore: number;
    durationScore: number;
    durationMultiplier: number;
    titleSimilarity: number;
    artistSimilarity: number;
    albumSimilarity: number | null;
    titleMatched: boolean;
    artistMatched: boolean;
    albumMatched: boolean | null;
    durationMatched: boolean | null;
};

/**
 * Removes punctuation and symbols while preserving letters across languages.
 */
export function normalizeLyricMatchText(value: string): string {
    const romajiValue = wanakana.toRomaji(value);
    const simpValue = t2sConverter(romajiValue);

    return simpValue
        .toLowerCase()
        .replace(/[\p{P}\p{S}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeTitleForMatch(value: string): string {
    const versionMarkerPattern = /(instrumental|inst|off\s*vocal|karaoke|remix|mix|version|ver\.?|cover|live|edit|arrange|伴奏|カラオケ|インスト|リミックス|remaster|remastered)/iu;
    return normalizeLyricMatchText(
        value
            .replace(/[\(\[（【]\s*(feat|featuring|ft)\.?\s+[^\)\]）】]+[\)\]）】]/giu, '')
            .replace(/\b(feat|featuring|ft)\.?\s+.+$/iu, '')
            .replace(/[\(\[（【]([^\)\]）】]+)[\)\]）】]/gu, (match, content: string) => {
                return versionMarkerPattern.test(content) ? match : '';
            })
    );
}

// Words that mark a cut or take of a song (a TV size, a live take, a backing track), by kind: two titles that differ
// in them name recordings of other lengths, whose lyrics are timed otherwise. Wider than the markers the title score
// above keeps (`versionMarkerPattern`): widening those would change every source's score.
const TITLE_VERSION_MARKERS: ReadonlyArray<readonly [string, RegExp]> = [
    ['tv', /\btv\b|テレビサイズ/u],
    ['short', /\bshort\b|ショート/u],
    ['instrumental', /instrumental|\binst\b|off\s*vocal|karaoke|伴奏|カラオケ|インスト/u],
    ['acoustic', /acoustic|アコースティック|不插电/u],
    ['piano', /piano|ピアノ|钢琴/u],
    ['live', /\blive\b|ライブ|现场/u],
    ['remix', /remix|\bmix\b|リミックス/u],
    ['cover', /\bcover\b|カバー|翻唱/u],
    ['remaster', /remaster/u],
    ['edit', /\bedit\b/u],
    ['arrange', /arrange|アレンジ/u],
    ['tempo', /sped\s*up|speed\s*up|slowed|nightcore/u],
    ['demo', /\bdemo\b/u],
];
// "Ver." in brackets the kinds above do not name (an English version, an album version): told apart by their words.
const GENERIC_VERSION_WORDS = /\bver\b\.?|\bversion\b|バージョン|版/gu;

/** The cut or take `title` names (TITLE_VERSION_MARKERS), as keys: none for the plain song. */
function titleVersionMarkers(title: string): Set<string> {
    const text = title.normalize('NFKC').toLowerCase();
    const markers = new Set<string>();
    for (const [kind, pattern] of TITLE_VERSION_MARKERS) {
        if (pattern.test(text)) markers.add(kind);
    }
    for (const [, content] of text.matchAll(/[([（【]([^)\]）】]+)[)\]）】]/gu)) {
        if (!content.match(GENERIC_VERSION_WORDS) || TITLE_VERSION_MARKERS.some(([, pattern]) => pattern.test(content))) continue;
        markers.add(`ver:${normalizeLyricMatchText(content.replace(GENERIC_VERSION_WORDS, ''))}`);
    }
    return markers;
}

/** Whether two titles name the same cut or take of a song: the same version markers, or none on either. */
export function isSameTitleVersion(a: string, b: string): boolean {
    const markersA = titleVersionMarkers(a);
    const markersB = titleVersionMarkers(b);
    return markersA.size === markersB.size && [...markersA].every(marker => markersB.has(marker));
}

/**
 * Whether `result` is the cut or take of `song` its title names (isSameTitleVersion), the title read as readSongTitle
 * reads it: a song marked as a cover is the same take as its singer's own recording without the mark
 * (isCoverSingersRecording), never another singer's.
 */
export function isSameSongTitleVersion(song: { title: string; artist: string }, result: SongResult): boolean {
    const searchTitle = result.name || '';
    const readTitle = readSongTitle(song.title, song.artist);
    if (isSameTitleVersion(song.title, searchTitle) || isSameTitleVersion(readTitle.title, searchTitle)) return true;
    return readTitle.coverless !== null
        && isCoverSingersRecording(song.artist, readTitle, getArtistText(result))
        && isSameTitleVersion(readTitle.coverless, searchTitle);
}

// Between artists in one artist text. "feat" and "ft" only as words: inside a name (Daft Punk, Swift) they split nothing.
const ARTIST_SEPARATOR = /[,&、/]|\b(?:feat|ft)\b\.?|\bfeaturing\b|与/iu;
// A channel-style name, "Sakuna Ch. 結城さくな": the channel's name, then the singer's. "Ch." counts only after a space,
// so a name with dots in it (Mr.Children, B.B. King) stays whole.
const CHANNEL_NAME = /^(.*\S)\s+ch\.\s*(.*)$/iu;

/** The names one artist goes by, normalized: the name as written, and both halves of a channel-style name. */
function artistAliases(name: string): string[] {
    const channel = name.match(CHANNEL_NAME);
    const names = channel ? [name, channel[1], channel[2]] : [name];
    return [...new Set(names.map(normalizeLyricMatchText).filter(Boolean))];
}

/** A name as compared for identity: normalized, its spaces dropped. */
const nameIdentity = (name: string): string => normalizeLyricMatchText(name).replace(/\s+/gu, '');

// A bracket naming a cover: "(Cover)", "【翻唱】", "（カバー）", "(Covered by …)".
const BRACKETED_PART = /[([（【]([^)\]）】]*)[)\]）】]/gu;
const COVER_WORD = /\bcover(?:ed)?\b|カバー|翻唱/iu;
// The slash between a title and the singer it names: with a space on either side, or a full-width one. A bare "/"
// is part of the title ("AC/DC", "Fate/Zero").
const PERFORMER_SLASH = /\s+[/／]\s*|\s*[/／]\s+|／/gu;

const collapseSpaces = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const removeCoverMarks = (text: string): string => collapseSpaces(text.replace(BRACKETED_PART, part => (COVER_WORD.test(part) ? ' ' : part)));

/** Whether `text` names only the song's artists: the whole artist text, or names each of which one of them goes by. */
function namesOnlySongArtists(text: string, artist: string): boolean {
    const identity = nameIdentity(removeCoverMarks(text));
    if (!identity) return false;
    if (identity === nameIdentity(artist)) return true;
    const aliases = new Set(splitArtistsForMatch(artist).flat().map(nameIdentity));
    const names = removeCoverMarks(text).split(ARTIST_SEPARATOR).map(nameIdentity).filter(Boolean);
    return names.length > 0 && names.every(name => aliases.has(name));
}

export interface ReadSongTitle {
    title: string;
    coverless: string | null;
    singer: string | null;
}

/**
 * A song's title read against its own artists. `title` drops the singer it names, when that is one of `artist`'s
 * names: after a slash ("Henceforth / 結城さくな(Cover)", its cover mark kept) or before a dash ("Singer - Song");
 * `singer` is the name dropped, without its cover marks. `coverless` is that title without its cover marks, or null
 * when it has none.
 */
export function readSongTitle(title: string, artist: string): ReadSongTitle {
    let read = title.trim();
    let singer: string | null = null;
    if (artist.trim()) {
        const prefix = read.match(/^(.+?)\s+-\s+(.+)$/u);
        if (prefix && namesOnlySongArtists(prefix[1], artist)) {
            read = prefix[2].trim();
            singer = prefix[1].trim();
        }
        for (const slash of read.matchAll(PERFORMER_SLASH)) {
            const before = read.slice(0, slash.index).trim();
            const after = read.slice(slash.index + slash[0].length);
            if (!before || !namesOnlySongArtists(after, artist)) continue;
            const marks = after.match(BRACKETED_PART)?.filter(part => COVER_WORD.test(part)) ?? [];
            read = [before, ...marks].join(' ');
            singer = removeCoverMarks(after);
            break;
        }
    }
    const coverless = removeCoverMarks(read);
    return { title: read, coverless: coverless && coverless !== collapseSpaces(read) ? coverless : null, singer };
}

/**
 * Calculates Jaccard character similarity between two normalized strings.
 */
function stringSimilarity(s1: string, s2: string, normalizer: (value: string) => string = normalizeLyricMatchText): number {
    const n1 = normalizer(s1);
    const n2 = normalizer(s2);
    if (!n1 || !n2) return 0;
    if (n1 === n2) return 1.0;
    if (n1.includes(n2) || n2.includes(n1)) return Math.min(n1.length, n2.length) / Math.max(n1.length, n2.length);
    
    const set1 = new Set(n1);
    const set2 = new Set(n2);
    let intersection = 0;
    for (const char of set1) {
        if (set2.has(char)) {
            intersection++;
        }
    }
    const union = new Set([...set1, ...set2]).size;
    return union > 0 ? intersection / union : 0;
}

function getArtistText(result: SongResult): string {
    return createProviderSongMetadata(result).artists.map(a => a.name).join(', ');
}

function getAlbumText(result: SongResult): string {
    const album = createProviderSongMetadata(result).album?.name || '';
    return /^unknown album$/i.test(album.trim()) ? '' : album;
}

function calculateDurationScore(targetDurationMs: number, searchDurationMs: number): {
    multiplier: number;
    matched: boolean | null;
} {
    if (targetDurationMs <= 0 || searchDurationMs <= 0) {
        return { multiplier: 0.9, matched: null };
    }

    const diff = Math.abs(targetDurationMs - searchDurationMs);
    if (diff <= 1000) {
        return { multiplier: 1, matched: true };
    }
    if (diff <= 3000) {
        return { multiplier: 0.95, matched: true };
    }
    if (diff <= 5000) {
        return { multiplier: 0.75, matched: false };
    }
    if (diff <= 10000) {
        return { multiplier: 0.35, matched: false };
    }
    return { multiplier: 0.1, matched: false };
}

/**
 * Calculates component scores so automatic matching can distinguish title, artist, album, and duration misses.
 */
function splitArtistsForMatch(artistText: string): string[][] {
    return artistText
        .split(ARTIST_SEPARATOR)
        .map(artistAliases)
        .filter(aliases => aliases.length > 0);
}

const isSameArtistName = (a: string, b: string): boolean => (
    a === b || (a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b))
);
const isSameArtist = (a: string[], b: string[]): boolean => a.some(nameA => b.some(nameB => isSameArtistName(nameA, nameB)));

function calculateArtistSimilarity(target: string, search: string): number {
    const tArtists = splitArtistsForMatch(target);
    const sArtists = splitArtistsForMatch(search);
    
    if (tArtists.length === 0 || sArtists.length === 0) {
        return stringSimilarity(target, search);
    }
    
    let matchCount = 0;
    for (const a1 of tArtists) {
        if (sArtists.some(a2 => isSameArtist(a1, a2))) matchCount++;
    }
    
    const tokenSim = matchCount / Math.max(tArtists.length, sArtists.length);
    const isMainArtistMatched = isSameArtist(tArtists[0], sArtists[0]);
        
    const mainBonus = isMainArtistMatched ? Math.max(tokenSim, 0.7) : tokenSim;
    
    return Math.max(mainBonus, stringSimilarity(target, search));
}

// Whether `searchArtist` is the singer of a song marked as a cover: the artist (by any of its names) the title names,
// else its first artist (the others may well be the original's). Exact names only, where the artist score also counts
// names that contain one another: the cover mark is let go on this test alone, and another singer's recording keeps it.
function isCoverSingersRecording(artist: string, readTitle: ReadSongTitle, searchArtist: string): boolean {
    const artists = splitArtistsForMatch(artist);
    const named = new Set((readTitle.singer ?? '').split(ARTIST_SEPARATOR).map(nameIdentity).filter(Boolean));
    const namedArtists = artists.filter(aliases => aliases.some(alias => named.has(nameIdentity(alias))));
    // A title naming the whole artist text ("A, B - Song") names all of them.
    const singers = readTitle.singer === null ? artists.slice(0, 1) : namedArtists.length > 0 ? namedArtists : artists;
    const singerNames = new Set(singers.flat().map(nameIdentity));
    return splitArtistsForMatch(searchArtist).flat().some(name => singerNames.has(nameIdentity(name)));
}

export function calculateMatchScoreDetails(
    song: { title: string; artist: string; durationMs: number; album?: string },
    result: SongResult
): MatchScoreDetails {
    const searchTitle = result.name || '';
    const searchArtist = getArtistText(result);
    const searchAlbum = getAlbumText(result);
    const targetDurationMs = normalizeLyricMatchDurationMs(song.durationMs);
    const searchDurationMs = normalizeLyricMatchDurationMs(createProviderSongMetadata(result).durationMs);

    // The title as it is, without the singer it names, and (on the singer's own recording) without its cover mark:
    // the best of them counts, so dropping a part never scores a title lower than it did.
    const readTitle = readSongTitle(song.title, song.artist);
    const titleVariants = [song.title, readTitle.title];
    if (readTitle.coverless && isCoverSingersRecording(song.artist, readTitle, searchArtist)) titleVariants.push(readTitle.coverless);
    const titleSimilarity = Math.max(...titleVariants.map(title => stringSimilarity(title, searchTitle, normalizeTitleForMatch)));
    const titleScore = titleSimilarity * SCORE_WEIGHTS.title;

    const artistSimilarity = song.artist.trim()
        ? calculateArtistSimilarity(song.artist, searchArtist)
        : 1;
    const artistScore = artistSimilarity * SCORE_WEIGHTS.artist;

    const hasTargetAlbum = Boolean(song.album?.trim());
    const hasSearchAlbum = Boolean(searchAlbum.trim());
    const albumSimilarity = hasTargetAlbum && hasSearchAlbum
        ? stringSimilarity(song.album || '', searchAlbum, normalizeTitleForMatch)
        : null;
    const albumScore = albumSimilarity === null
        ? (hasTargetAlbum ? 0 : SCORE_WEIGHTS.album)
        : albumSimilarity * SCORE_WEIGHTS.album;

    const duration = calculateDurationScore(targetDurationMs, searchDurationMs);
    const identityScore = titleScore + artistScore + albumScore;
    const titleMatched = titleSimilarity >= 0.65;
    const artistMatched = !song.artist.trim() || artistSimilarity >= 0.5;
    const albumMatched = !hasTargetAlbum ? null : (hasSearchAlbum ? (albumSimilarity ?? 0) >= 0.65 : null);
    const hasReliableIdentityMatch = artistMatched || albumMatched === true;
    const cappedIdentityScore = (!titleMatched || !hasReliableIdentityMatch)
        ? Math.min(identityScore, AUTO_MATCH_COMPONENT_MISS_SCORE_CAP)
        : identityScore;
    const finalScore = cappedIdentityScore * duration.multiplier;

    return {
        score: Math.min(100, Math.max(0, Math.round(finalScore))),
        titleScore,
        artistScore,
        albumScore,
        durationScore: duration.multiplier * 100,
        durationMultiplier: duration.multiplier,
        titleSimilarity,
        artistSimilarity,
        albumSimilarity,
        titleMatched,
        artistMatched,
        albumMatched,
        durationMatched: duration.matched
    };
}

/**
 * Calculates a match score between 0% and 100% for a search result compared to the target song.
 */
export function calculateMatchScore(
    song: { title: string; artist: string; durationMs: number; album?: string },
    result: SongResult
): number {
    return calculateMatchScoreDetails(song, result).score;
}
